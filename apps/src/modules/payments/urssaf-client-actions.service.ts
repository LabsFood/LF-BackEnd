import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest } from '../../common/logging/request-context';
import { BrevoService } from '../../integrations/brevo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { correctedLabels, correctionOf } from './domain/urssaf-correction.rules';
import { normalizeDossier } from './domain/urssaf-dossier.rules';
import type { CorrectUrssafDossierDto } from './dto/urssaf-client-actions.dto';
import { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafRegistrationService } from './urssaf-registration.service';
import { UrssafGateway } from './urssaf.gateway';

/** A client is not asked the same thing twice within this delay. */
const ASK_AGAIN_MS = 60 * 60_000;
const CORRECTIONS_SHOWN = 5;

/** What the client is asked for, from where they stand. */
type Ask = 'form' | 'correction' | 'acceptance';

const ASKS: Record<Ask, { subject: string; title: string; message: string }> = {
  form: {
    subject: 'Votre formulaire pour l’avance immédiate',
    title: 'Votre formulaire est à remplir',
    message:
      'Pour ne payer que la moitié de vos sessions, remplissez votre formulaire. ' +
      'Nous nous occupons ensuite de votre inscription à l’URSSAF.',
  },
  correction: {
    subject: 'Votre formulaire est à corriger',
    title: 'Une information est à corriger',
    message:
      'L’URSSAF n’accepterait pas une information de votre formulaire en l’état. ' +
      'Ouvrez-le, corrigez-la et enregistrez.',
  },
  acceptance: {
    subject: 'L’URSSAF attend votre accord',
    title: 'Validez l’e-mail de l’URSSAF',
    message:
      'L’URSSAF vous a envoyé un e-mail pour activer votre compte. Ouvrez-le et ' +
      'validez votre inscription pour profiter de l’avance immédiate.',
  },
};

/**
 * The buttons of the console's URSSAF page, one client at a time (MajorD, 28/12): check
 * the form, register, read the status again, remind the client, correct their form.
 *
 * Every action is audited on the client with who did it. A correction keeps the names of
 * the fields and whether the client agreed, never what the fields hold.
 */
@Injectable()
export class UrssafClientActionsService {
  private readonly logger = new Logger(UrssafClientActionsService.name);
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly dossiers: UrssafDossiersService,
    private readonly registration: UrssafRegistrationService,
    private readonly urssaf: UrssafGateway,
    private readonly notifications: NotificationsService,
    private readonly brevo: BrevoService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /** Whether the form would pass, field by field, and who corrected it before. */
  async check(userId: string) {
    await this.client(userId);
    const row = await this.row(userId);
    const corrections = await this.corrections(userId);
    if (!row) {
      return {
        filled: false,
        filledAt: null,
        ibanLast4: null,
        registered: false,
        problems: [],
        corrections,
      };
    }
    return {
      filled: true,
      filledAt: row.filledAt,
      ibanLast4: row.ibanLast4,
      registered: !!row.urssafClientId,
      problems: row.urssafClientId ? [] : await this.problems(userId, row.storagePath),
      corrections,
    };
  }

  /** Method 010 now, then a first 020. URSSAF down: kept, and sent again by the job. */
  async register(adminClerkUserId: string, userId: string) {
    this.assertApi();
    await this.client(userId);
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    await this.prisma.urssafClientDossier.updateMany({
      where: { userId, urssafClientId: null },
      data: { registrationRequestedAt: new Date() },
    });
    const entry = {
      actorType: 'admin' as const,
      actorUserId: admin.id,
      action: 'urssaf.registration_requested',
      subjectType: 'user',
      subjectId: userId,
    };
    try {
      const idClient = await this.registration.register(userId);
      await this.audit.record({ ...entry, metadata: { mode: this.urssaf.mode } });
      // Registered either way: the job reads the status again within 30 minutes.
      const state = await this.registration
        .refreshClient(userId, idClient)
        .catch(() => null);
      return { state: state ?? 'pending' };
    } catch (error) {
      await this.audit.record({
        ...entry,
        outcome: 'failed',
        metadata: { mode: this.urssaf.mode, code: codeOf(error) },
      });
      throw error;
    }
  }

  /** Method 020 for this client, now. */
  async refresh(adminClerkUserId: string, userId: string) {
    this.assertApi();
    await this.client(userId);
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    let state: Awaited<ReturnType<UrssafRegistrationService['refreshClient']>>;
    try {
      state = await this.registration.refreshClient(userId);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn({ event: 'urssaf.client_refresh_failed', userId });
      throw new ServiceUnavailableException({
        code: 'URSSAF_UNAVAILABLE',
        message: 'URSSAF could not be reached.',
      });
    }
    if (!state) {
      throw new ConflictException({
        code: 'URSSAF_NOT_REGISTERED',
        message: 'This client is not registered with URSSAF yet.',
      });
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'urssaf.client_refresh_requested',
      subjectType: 'user',
      subjectId: userId,
      metadata: { mode: this.urssaf.mode, state },
    });
    return { state };
  }

  /** Reminds the client of what waits for them: the form, a correction, URSSAF's e-mail. */
  async ask(adminClerkUserId: string, userId: string) {
    const client = await this.client(userId);
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const what = await this.whatToAsk(userId);
    const last = await this.prisma.auditLog.findFirst({
      where: {
        action: 'urssaf.client_asked',
        subjectId: userId,
        createdAt: { gte: new Date(Date.now() - ASK_AGAIN_MS) },
        metadata: { path: ['what'], equals: what },
      },
      select: { id: true },
    });
    if (last) {
      throw new ConflictException({
        code: 'URSSAF_ALREADY_ASKED',
        message: 'This client was asked the same thing less than an hour ago.',
      });
    }
    await this.notifications.notify(userId, `urssaf_dossier.${what}`, {
      type: 'user',
      id: userId,
    });
    const emailed = await this.mail(client, `urssaf-${what}`, ASKS[what]);
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'urssaf.client_asked',
      subjectType: 'user',
      subjectId: userId,
      metadata: { what, emailed },
    });
    return { what, emailed };
  }

  /** An admin corrects the form for the client, everything but the bank account. */
  async correct(
    adminClerkUserId: string,
    userId: string,
    input: CorrectUrssafDossierDto,
    requestId?: string,
  ) {
    const client = await this.client(userId);
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const row = await this.row(userId);
    if (!row) {
      throw new NotFoundException({
        code: 'URSSAF_DOSSIER_MISSING',
        message: 'This client has not filled the URSSAF dossier yet.',
      });
    }
    if (row.urssafClientId) {
      throw new ConflictException({
        code: 'URSSAF_ALREADY_REGISTERED',
        message: 'URSSAF already has this form: a change is made with URSSAF directly.',
      });
    }
    if (row.updatedAt.getTime() !== new Date(input.basedOn).getTime()) {
      throw new ConflictException({
        code: 'URSSAF_DOSSIER_CHANGED',
        message: 'The dossier changed since it was read.',
      });
    }
    const { clientAgreed = false, basedOn: _basedOn, ...form } = input;
    const before = await this.dossiers.readForRegistration(userId, row.storagePath);
    const after = normalizeDossier({
      ...form,
      iban: before.iban,
      bic: before.bic,
      accountHolder: before.accountHolder,
    });
    const emailRefused = (await this.registration.problemsOf(before)).some(
      (p) => p.field === 'email',
    );
    const { fields, formOnly } = correctionOf(before, after, emailRefused);
    if (fields.length === 0) return { fields, formOnly };
    if (!formOnly && !clientAgreed) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_AGREEMENT_REQUIRED',
        message: 'This changes what the client wrote: their agreement is needed.',
        fields,
      });
    }
    const problems = await this.registration.problemsOf(after);
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_DOSSIER_INVALID',
        message: 'Some answers cannot be sent to URSSAF as they are.',
        errors: problems.map((p) => ({ ...p, message: p.code })),
      });
    }
    await this.dossiers.store(userId, after, {
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'urssaf.dossier_corrected',
      subjectType: 'user',
      subjectId: userId,
      requestId: requestId ?? currentRequest()?.requestId ?? null,
      metadata: { fields, formOnly, clientAgreed },
    });
    this.logger.log({
      event: 'urssaf.dossier_corrected',
      userId,
      adminId: admin.id,
      fields,
      formOnly,
      clientAgreed,
    });
    await this.tellCorrected(client, fields);
    return { fields, formOnly };
  }

  /** The correction stands even if the client cannot be told right now. */
  private async tellCorrected(client: Client, fields: string[]) {
    await this.notifications
      .notify(client.id, 'urssaf_dossier.corrected', { type: 'user', id: client.id })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'urssaf.bell_failed', userId: client.id },
          stackOf(error),
        ),
      );
    await this.mail(client, 'urssaf-corrected', {
      subject: 'Votre formulaire a été corrigé',
      title: 'Votre formulaire a été corrigé',
      message:
        `Notre équipe a corrigé votre formulaire pour l’avance immédiate : ` +
        `${correctedLabels(fields)}. Votre compte bancaire n’a pas été modifié.`,
      note: 'Si une information ne vous convient pas, écrivez-nous.',
    });
  }

  private async whatToAsk(userId: string): Promise<Ask> {
    const row = await this.row(userId);
    if (!row) return 'form';
    if (row.urssafClientId) {
      if (row.transmissionState !== 'active' && row.transmissionState !== 'blocked') {
        return 'acceptance';
      }
    } else if ((await this.problems(userId, row.storagePath)).length > 0) {
      return 'correction';
    }
    throw new ConflictException({
      code: 'URSSAF_NOTHING_TO_ASK',
      message: 'Nothing waits for this client.',
    });
  }

  private async problems(userId: string, storagePath: string) {
    return this.registration.problemsOf(
      await this.dossiers.readForRegistration(userId, storagePath),
    );
  }

  private async corrections(userId: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: 'urssaf.dossier_corrected', subjectId: userId },
      orderBy: { createdAt: 'desc' },
      take: CORRECTIONS_SHOWN,
      select: {
        createdAt: true,
        metadata: true,
        actor: { select: { fullName: true } },
      },
    });
    return rows.map((r) => {
      const m = r.metadata as { fields?: string[]; clientAgreed?: boolean };
      return {
        at: r.createdAt,
        by: r.actor?.fullName ?? null,
        fields: m.fields ?? [],
        clientAgreed: m.clientAgreed ?? false,
      };
    });
  }

  private row(userId: string) {
    return this.prisma.urssafClientDossier.findUnique({ where: { userId } });
  }

  private async client(userId: string): Promise<Client> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, fullName: true },
    });
    if (!user) {
      throw new NotFoundException({
        code: 'CLIENT_NOT_FOUND',
        message: 'No client with this id.',
      });
    }
    return user;
  }

  private assertApi() {
    if (this.urssaf.callsApi) return;
    throw new ConflictException({
      code: 'URSSAF_API_OFF',
      message: 'This server does not call the URSSAF API (manual or simulated mode).',
    });
  }

  private async mail(
    to: Client,
    label: string,
    text: { subject: string; title: string; message: string; note?: string },
  ): Promise<boolean> {
    try {
      const { sent } = await this.brevo.sendTemplate({
        templateId: this.brevo.templates.criticalAlert,
        to: { email: to.email, name: to.fullName ?? undefined },
        label,
        params: {
          firstName: to.fullName?.trim().split(/\s+/)[0] ?? '',
          subject: text.subject,
          title: text.title,
          message: text.message,
          note: text.note ?? '',
          reference: '',
          when: '',
          ctaUrl: `${this.site}/espace-client/compte/avance-immediate`,
          ctaLabel: 'Ouvrir mon formulaire',
        },
      });
      return sent;
    } catch (error) {
      this.logger.error({ event: 'urssaf.mail_failed', label }, stackOf(error));
      return false;
    }
  }
}

interface Client {
  id: string;
  email: string;
  fullName: string | null;
}

const codeOf = (error: unknown) =>
  (error as { response?: { code?: string } }).response?.code ?? (error as Error).name;
