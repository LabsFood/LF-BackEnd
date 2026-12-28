import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  ChefApplicationStatus,
  ChefDocumentStatus,
  Prisma,
} from '../../../generated/prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { containsWord, searchWords } from '../../../common/search-words';
import { ClerkService } from '../../../integrations/clerk.service';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  buildPaginationMeta,
  resolvePageBounds,
} from '../../../common/dto/pagination.dto';
import {
  countAwaitingDecision,
  DOCUMENT_LABEL,
  fromWire,
  requiredDocuments,
  toWire,
  UNDECIDED,
} from '../domain/chef-onboarding.rules';
import {
  ApproveApplicationDto,
  ListChefApplicationsQueryDto,
  RejectApplicationDto,
  RequestChangesDto,
} from '../dto/admin-chef-application.dto';
import { DecideDocumentDto } from '../dto/chef-document.dto';
import { toAnswersView } from './chef-applications.service';
import { ChefDocumentsService } from './chef-documents.service';
import { ChefDossierCron } from './chef-dossier.cron';
import { ChefOnboardingMailer } from './chef-onboarding.mailer';
import { PushService } from '../../push/push.service';

const AWAITING_DECISION: ChefDocumentStatus[] = [
  ChefDocumentStatus.submitted,
  ChefDocumentStatus.reviewing,
];

const APPLICATION_DECIDED = {
  code: 'APPLICATION_DECIDED',
  message: 'This candidature has already been decided.',
};

/**
 * Decided in favour: the person is a batch cooker now, and is followed in the batch
 * cooker list (`GET /admin/chefs`), not in the review queue (MajorD, 12/12).
 */
const IN_QUEUE: Prisma.ChefApplicationWhereInput = {
  status: { not: ChefApplicationStatus.approved },
};

const HAS_PENDING_DOCUMENTS: Prisma.ChefApplicationWhereInput = {
  chefProfile: { documents: { some: { status: { in: AWAITING_DECISION } } } },
};

/** Clerk's `getUserList` takes at most this many ids in one call. */
const CLERK_PAGE = 100;

@Injectable()
export class ChefApplicationsAdminService {
  private readonly logger = new Logger(ChefApplicationsAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: ChefDocumentsService,
    private readonly audit: AuditService,
    private readonly mailer: ChefOnboardingMailer,
    private readonly dossier: ChefDossierCron,
    private readonly clerk: ClerkService,
    private readonly push: PushService,
  ) {}

  /**
   * A candidature with its account. One whose account was deleted survives only as
   * the 5-year consent proof (FLOW-01 §8) and is no longer an admin's to review.
   */
  private async load(id: string) {
    const application = await this.prisma.chefApplication.findUnique({ where: { id } });
    if (!application?.chefProfileId)
      throw new NotFoundException('Candidature not found.');
    return { ...application, chefProfileId: application.chefProfileId };
  }

  /**
   * FLOW-01 §5.1 — the review queue, oldest wait first. An approved candidature
   * leaves it unless asked for by `status=approved`.
   */
  async list(query: ListChefApplicationsQueryDto) {
    const bounds = resolvePageBounds(query);
    const and: Prisma.ChefApplicationWhereInput[] = [{ chefProfileId: { not: null } }];

    and.push(
      query.status
        ? { status: fromWire(query.status) as ChefApplicationStatus }
        : IN_QUEUE,
    );
    if (query.hasPendingDocuments) and.push(HAS_PENDING_DOCUMENTS);
    for (const word of searchWords(query.q)) {
      and.push({
        OR: [
          { firstName: containsWord(word) },
          { lastName: containsWord(word) },
          { email: containsWord(word) },
          { addressCity: containsWord(word) },
          { reference: containsWord(word) },
        ],
      });
    }
    const where: Prisma.ChefApplicationWhereInput = { AND: and };

    const [rows, total] = await Promise.all([
      this.prisma.chefApplication.findMany({
        where,
        orderBy: [
          // Open suspension episodes first, oldest first. `asc` puts NULLs last
          // in Postgres, so dossiers with no episode fall to the back — which is
          // the wanted order using only the plain, unambiguous form rather than
          // an explicit `{ sort, nulls }` object on a relation field.
          { chefProfile: { autoSuspendedAt: 'asc' } },
          { submittedAt: 'asc' },
        ],
        skip: bounds.skip,
        take: bounds.take,
        include: {
          // `autoSuspendedAt` still set while the chef is live means they were
          // reactivated on the strength of an unreviewed replacement.
          chefProfile: {
            select: {
              userId: true,
              isActive: true,
              autoSuspendedAt: true,
              user: { select: { clerkUserId: true } },
              documents: { select: { type: true, status: true, version: true } },
            },
          },
        },
      }),
      this.prisma.chefApplication.count({ where }),
    ]);

    const seen = await this.lastSeen(
      rows.flatMap((r) => (r.chefProfile?.user ? [r.chefProfile.user.clerkUserId] : [])),
    );

    const now = Date.now();
    return {
      data: rows.map((row) => {
        const documents = row.chefProfile?.documents ?? [];
        const latest = new Set(documents.map((d) => d.type));
        // Live right now on a document nobody has looked at yet. These jump the
        // queue: the storefront is already back up, so the review is the only
        // thing standing between a bad document and a booked client.
        const reactivatedPendingReview = Boolean(
          row.chefProfile?.autoSuspendedAt && row.chefProfile.isActive,
        );
        const clerkUserId = row.chefProfile?.user?.clerkUserId;

        return {
          id: row.id,
          // The account, for `POST /admin/chef-users/:id/resend-invitation`.
          userId: row.chefProfile?.userId ?? null,
          reference: row.reference,
          name: `${row.firstName} ${row.lastName}`,
          city: row.addressCity,
          status: toWire(row.status),
          // Bookable right now, as `PATCH /admin/chefs/{id}/verification` last left it.
          isActive: row.chefProfile?.isActive ?? false,
          reactivatedPendingReview,
          // Waiting for an admin's decision: uploaded, not yet looked at.
          pendingDocuments: countAwaitingDecision(documents),
          // Blocking documents the candidate has not uploaded at all — the dossiers
          // to chase. Disjoint from `pendingDocuments`: nothing to decide on yet.
          missingDocuments: requiredDocuments(this.documents.answersOf(row)).filter(
            (r) => r.required && !latest.has(r.type),
          ).length,
          submittedAt: row.submittedAt,
          // When the person last used their account, from Clerk. `null`: never
          // signed in (the emailed link was not opened). Left out when Clerk could
          // not be asked, so that « unknown » is never shown as « never ».
          ...(seen && clerkUserId !== undefined
            ? { lastSeenAt: seen.get(clerkUserId) ?? null }
            : {}),
          /** @deprecated Counts from submission whatever the status: read `lastSeenAt`. */
          waitingSinceHours: Math.floor((now - row.submittedAt.getTime()) / 3_600_000),
        };
      }),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /**
   * The filter of the queue, with a count per choice. `pendingDocuments` counts the
   * queue only; `approvedWithPendingDocuments` the batch cookers already approved
   * who sent a document since (a renewal), reviewed from their batch cooker page.
   */
  async counts() {
    // One read of the table: the console asks for these numbers all day long.
    const pending = Prisma.sql`EXISTS (
      SELECT 1 FROM chef_documents d
      WHERE d.chef_profile_id = a.chef_profile_id
        AND d.status::text IN (${Prisma.join(AWAITING_DECISION)}))`;
    const [row] = await this.prisma.$queryRaw<
      {
        all: number;
        submitted: number;
        changesRequested: number;
        rejected: number;
        pendingDocuments: number;
        approvedWithPendingDocuments: number;
      }[]
    >`
      SELECT
        count(*) FILTER (WHERE a.status <> 'approved')::int AS "all",
        count(*) FILTER (WHERE a.status = 'submitted')::int AS "submitted",
        count(*) FILTER (WHERE a.status = 'changes_requested')::int AS "changesRequested",
        count(*) FILTER (WHERE a.status = 'rejected')::int AS "rejected",
        count(*) FILTER (WHERE a.status <> 'approved' AND ${pending})::int AS "pendingDocuments",
        count(*) FILTER (WHERE a.status = 'approved' AND ${pending})::int
          AS "approvedWithPendingDocuments"
      FROM chef_applications a
      WHERE a.chef_profile_id IS NOT NULL`;
    return row;
  }

  /**
   * Last use of each account, read from Clerk in one call per hundred: the later of
   * `lastActiveAt` (a visit with a session) and `lastSignInAt`. The `users` table keeps no such
   * date. `null` when Clerk is not configured or does not answer.
   */
  private async lastSeen(clerkUserIds: string[]): Promise<Map<string, Date> | null> {
    if (!this.clerk.configured) return null;
    const ids = [...new Set(clerkUserIds)];
    const out = new Map<string, Date>();
    if (ids.length === 0) return out;
    try {
      for (let i = 0; i < ids.length; i += CLERK_PAGE) {
        const chunk = ids.slice(i, i + CLERK_PAGE);
        const { data } = await this.clerk
          .getClient()
          .users.getUserList({ userId: chunk, limit: chunk.length });
        for (const user of data) {
          // Clerk moves `lastActiveAt` about once a day: a sign-in since is fresher.
          const at = Math.max(user.lastActiveAt ?? 0, user.lastSignInAt ?? 0);
          if (at > 0) out.set(user.id, new Date(at));
        }
      }
      return out;
    } catch (err) {
      this.logger.warn(`Clerk last-seen lookup failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Full dossier for one candidature, including everything the candidate cannot see. */
  async detail(id: string) {
    const application = await this.load(id);

    const [dossier, { userId, isActive }] = await Promise.all([
      this.documents.dossier(
        application.chefProfileId,
        this.documents.answersOf(application),
      ),
      this.prisma.chefProfile.findUniqueOrThrow({
        where: { id: application.chefProfileId },
        select: { userId: true, isActive: true },
      }),
    ]);

    return {
      id: application.id,
      reference: application.reference,
      status: toWire(application.status),
      ...toAnswersView(application),
      submittedAt: application.submittedAt,
      decidedAt: application.decidedAt,
      chefProfileId: application.chefProfileId,
      // The account, for `POST /admin/chef-users/:id/resend-invitation`.
      userId,
      // Bookable right now, as `PATCH /admin/chefs/{id}/verification` last left it.
      isActive,
      ...dossier,
    };
  }

  /** FLOW-01 §3.4 — a signed read link, and a trace of who opened what. */
  async documentDownloadUrl(
    applicationId: string,
    wireType: string,
    adminUserId: string,
    requestId?: string,
  ) {
    const { chefProfileId } = await this.load(applicationId);
    const { url, expiresAt, type, version } = await this.documents.readLink(
      chefProfileId,
      wireType,
      { actorType: 'admin', actorUserId: adminUserId, metadata: { applicationId } },
      requestId,
    );
    // The shape admin-labsfood already reads; the owner's link adds the file details.
    return { url, expiresAt, type, version };
  }

  /** FLOW-01 §5.2 — accept or refuse one document, and recompute the dossier. */
  async decideDocument(
    applicationId: string,
    wireType: string,
    body: DecideDocumentDto,
    adminUserId: string,
    requestId?: string,
  ) {
    const type = this.documents.parseManualType(wireType);

    if (body.decision === 'rejected' && !body.reason?.trim()) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'A refusal reason of 15 to 500 characters is required.',
      });
    }

    const application = await this.load(applicationId);

    const current = await this.prisma.chefDocument.findFirst({
      where: { chefProfileId: application.chefProfileId, type },
      orderBy: { version: 'desc' },
    });
    if (!current) throw new NotFoundException('No document deposited for this type.');

    const updated = await this.prisma.chefDocument.update({
      where: { id: current.id },
      data: {
        status:
          body.decision === 'valid'
            ? ChefDocumentStatus.valid
            : ChefDocumentStatus.rejected,
        reason: body.decision === 'rejected' ? body.reason!.trim() : null,
        reasonCode: body.decision === 'rejected' ? (body.reasonCode ?? 'other') : null,
        decidedAt: new Date(),
        decidedByUserId: adminUserId,
      },
    });

    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'document.decided',
      subjectType: 'chef_document',
      subjectId: updated.id,
      requestId,
      metadata: {
        applicationId,
        type: toWire(type),
        decision: body.decision,
        reasonCode: updated.reasonCode,
      },
    });

    // Both outcomes matter: accepting closes the suspension episode, refusing
    // takes a chef who was reactivated on trust back offline.
    await this.dossier.refreshActivation(application.chefProfileId);

    if (body.decision === 'rejected') {
      this.push.tellChef(application.chefProfileId, 'money', {
        title: 'Documents',
        body: 'Un de vos documents est à remplacer.',
        url: '/espace-chef/dossier',
        tag: 'documents',
      });
      await this.mailer.documentRejected({
        email: application.email,
        firstName: application.firstName,
        documentLabel: DOCUMENT_LABEL[type],
        reason: updated.reason!,
      });
    }

    const dossier = await this.documents.dossier(
      application.chefProfileId,
      this.documents.answersOf(application),
    );

    const decidedBy = await this.prisma.user.findUnique({
      where: { id: adminUserId },
      select: { id: true, fullName: true },
    });

    return {
      document: {
        ...this.documents.toView(updated),
        decidedBy: decidedBy && { id: decidedBy.id, name: decidedBy.fullName },
      },
      dossierStatus: dossier.dossierStatus,
      canApprove: dossier.canApprove,
    };
  }

  /** FLOW-01 §5.4 — ask for more without refusing. */
  async requestChanges(
    applicationId: string,
    body: RequestChangesDto,
    adminUserId: string,
    requestId?: string,
  ) {
    const application = await this.load(applicationId);
    const types = body.documentTypes.map((t) => this.documents.parseType(t));
    await this.transition(applicationId, {
      status: ChefApplicationStatus.changes_requested,
    });

    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'application.changes_requested',
      subjectType: 'chef_application',
      subjectId: applicationId,
      requestId,
      metadata: { documentTypes: types.map(toWire) },
    });

    await this.mailer.changesRequested({
      email: application.email,
      firstName: application.firstName,
      message: body.message,
      documentLabels: types.map((t) => DOCUMENT_LABEL[t]),
    });

    return {
      status: toWire(ChefApplicationStatus.changes_requested),
      documentTypes: types.map(toWire),
    };
  }

  /**
   * Moves an undecided candidature on, atomically: the status check and the write
   * are one statement, so an approval and a refusal racing each other cannot both
   * land. Runs inside the caller's transaction when given one.
   */
  private async transition(
    applicationId: string,
    data: Prisma.ChefApplicationUncheckedUpdateManyInput,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const { count } = await tx.chefApplication.updateMany({
      where: { id: applicationId, status: { in: UNDECIDED } },
      data,
    });
    if (count === 0) throw new ConflictException(APPLICATION_DECIDED);
  }

  /**
   * FLOW-01 §6 — approval: the candidate's account becomes a verified chef.
   *
   * The account and its chef profile already exist from submission, so this is a
   * state change in one transaction — no Clerk call, nothing to compensate. The
   * answers are copied onto the profile here rather than at submission, so a
   * reapplication can change them without touching a live profile.
   *
   * Idempotent by state: approving an approved candidature returns the same result.
   */
  async approve(
    applicationId: string,
    body: ApproveApplicationDto,
    adminUserId: string,
    requestId?: string,
  ) {
    const application = await this.load(applicationId);

    if (application.status === ChefApplicationStatus.approved) {
      return this.approvedResult(applicationId);
    }
    if (application.status === ChefApplicationStatus.rejected) {
      throw new ConflictException({
        code: 'APPLICATION_DECIDED',
        message: 'This candidature was rejected and cannot be approved.',
      });
    }

    // The guardrail: no verified chef without a validated blocking document set.
    const dossier = await this.documents.dossier(
      application.chefProfileId,
      this.documents.answersOf(application),
    );
    if (!dossier.canApprove) {
      const blocking = dossier.documents
        .filter((d) => d.required && d.status !== 'valid' && d.status !== 'expiring')
        .map((d) => d.type);
      await this.audit.failed(
        {
          actorType: 'admin',
          actorUserId: adminUserId,
          action: 'application.approve',
          subjectType: 'chef_application',
          subjectId: applicationId,
          requestId,
          metadata: { dossierStatus: dossier.dossierStatus, blocking },
        },
        new Error('blocking documents not validated'),
      );
      throw new ConflictException({
        code: 'DOCUMENT_REQUIRED',
        message: `These documents must be validated first: ${blocking.join(', ')}.`,
        documents: blocking,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await this.transition(
        applicationId,
        {
          status: ChefApplicationStatus.approved,
          decidedAt: new Date(),
          decidedByUserId: adminUserId,
        },
        tx,
      );
      await tx.chefProfile.update({
        where: { id: application.chefProfileId },
        data: {
          isVerified: true,
          isActive: body.isActive ?? false,
          // From the approved answers: a reapplication may have changed them since
          // the profile was created at the first submission.
          displayName: `${application.firstName} ${application.lastName}`,
          city: application.addressCity,
          interventionZones: application.interventionZones as Prisma.InputJsonValue,
          sapPath: application.sapPath,
          sapDeclarationNumber: application.sapDeclarationNumber,
          // CGV art. 3.2 identity, prefilled from what the dossier proves. The
          // address is the chef's to enter: the candidature's is often their home.
          ...(application.companySiret && {
            siren: application.companySiret.slice(0, 9),
          }),
          ...(application.companyLegalForm === 'micro' && {
            legalStatus: 'micro_entreprise',
          }),
        },
      });
      // The dossier's SAP route is the chef's declaration: without this row the admin
      // statuses read `null` and `PATCH /admin/chefs/:id/sap-external-status` is a 404.
      // Both statuses stay `not_started`; `update: {}` keeps a declaration the chef or
      // an admin already made through `/me/chef-profile/sap`.
      await tx.sapProfile.upsert({
        where: { chefProfileId: application.chefProfileId },
        update: {},
        create: {
          chefProfileId: application.chefProfileId,
          declarationType:
            application.sapPath === 'type_a' ? 'type_a_nova' : 'type_b_cooperative',
          ...(application.sapPath === 'type_a'
            ? { novaCode: application.sapDeclarationNumber }
            : { cooperativeName: application.sapCooperativeName }),
        },
      });
    });

    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'application.approved',
      subjectType: 'chef_application',
      subjectId: applicationId,
      requestId,
      metadata: {
        chefProfileId: application.chefProfileId,
        isActive: body.isActive ?? false,
        note: body.note ?? null,
      },
    });

    await this.mailer.applicationApproved({
      email: application.email,
      firstName: application.firstName,
    });

    return this.approvedResult(applicationId);
  }

  /** Shape returned by a first approval and by every idempotent repeat of it. */
  private async approvedResult(applicationId: string) {
    const application = await this.prisma.chefApplication.findUniqueOrThrow({
      where: { id: applicationId },
      include: {
        chefProfile: {
          select: {
            id: true,
            displayName: true,
            isVerified: true,
            isActive: true,
            user: { select: { id: true, clerkUserId: true, email: true, role: true } },
          },
        },
      },
    });
    const { user, ...chefProfile } = application.chefProfile!;

    return {
      application: {
        id: application.id,
        status: toWire(application.status),
        approvedAt: application.decidedAt,
      },
      user,
      chefProfile,
    };
  }

  /**
   * FLOW-01 §6 — refusal. The account stays, unverified and browse-only, showing the
   * reason and the reapply date (`GET /me/chef-application`).
   */
  async reject(
    applicationId: string,
    body: RejectApplicationDto,
    adminUserId: string,
    requestId?: string,
  ) {
    const application = await this.load(applicationId);

    await this.transition(applicationId, {
      status: ChefApplicationStatus.rejected,
      decidedAt: new Date(),
      decidedByUserId: adminUserId,
      decisionReason: body.reason.trim(),
      decisionReasonCode: body.reasonCode ?? 'other',
      allowReapplyAfter: body.allowReapplyAfter ? new Date(body.allowReapplyAfter) : null,
    });

    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'application.rejected',
      subjectType: 'chef_application',
      subjectId: applicationId,
      requestId,
      // The full decision: a reapplication clears it from the candidature row, so
      // this is where it stays on record.
      metadata: {
        reasonCode: body.reasonCode ?? 'other',
        reason: body.reason.trim(),
        allowReapplyAfter: body.allowReapplyAfter ?? null,
      },
    });

    await this.mailer.applicationRejected({
      email: application.email,
      firstName: application.firstName,
      reason: body.reason.trim(),
      allowReapplyAfter: body.allowReapplyAfter ?? null,
    });

    return {
      id: applicationId,
      status: toWire(ChefApplicationStatus.rejected),
      allowReapplyAfter: body.allowReapplyAfter ?? null,
    };
  }
}
