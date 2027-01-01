import { stackOf } from '../../../common/logging/app-logger';
import { jobFailed, MonitoredCron } from '../../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import {
  ChefApplicationStatus,
  type ChefDocument,
  ChefDocumentStatus,
} from '../../../generated/prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { withJobLease } from '../../../common/jobs/job-lease';
import { parisToday } from '../../../common/paris-time';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  DOCUMENT_FAMILY,
  DOCUMENT_LABEL,
  EXPIRING_DOCUMENT_TYPES,
  EXPIRY_NOTICE_DAYS,
  expiryNoticeThreshold,
} from '../domain/chef-onboarding.rules';
import { ChefDocumentsService } from './chef-documents.service';
import { ChefOnboardingMailer } from './chef-onboarding.mailer';
import { KycStorageService } from './kyc-storage.service';
import { PushService } from '../../push/push.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * DAY_MS;

/** « 31/12 », of a date stored without an hour. */
const dayMonth = (day: Date) =>
  day.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/** A daily job: one hour is above its longest run. */
const LEASE_MS = 60 * 60_000;

/**
 * The daily dossier job (FLOW-01 §7 and §8).
 *
 * In-process cron, no queue. Every replica fires it and a lease lets one run it at a
 * time; every step is idempotent, so a second run the same day sends nothing extra and
 * changes nothing twice.
 */
@Injectable()
export class ChefDossierCron {
  private readonly logger = new Logger(ChefDossierCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: ChefDocumentsService,
    private readonly storage: KycStorageService,
    private readonly mailer: ChefOnboardingMailer,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  /**
   * The Sentry monitor (schedule taken from `@Cron`, container clock: UTC) raises an
   * alert when a day passes without a run, or when a dossier or a step failed.
   */
  @Cron(CronExpression.EVERY_DAY_AT_6AM, { name: 'chef-dossier-daily' })
  @MonitoredCron('chef-dossier-daily', { checkinMargin: 30, maxRuntime: 30 })
  async runDaily(): Promise<void> {
    const startedAt = Date.now();
    try {
      await withJobLease(this.prisma, 'chef-dossier-daily', LEASE_MS, async () => {
        const warned = await this.warnExpiring();
        const expired = await this.expireLapsed();
        const purged = await this.purgeRetention();
        this.logger.log(
          `Dossier job done in ${Date.now() - startedAt}ms ` +
            `(warned=${warned} expired=${expired} purgedApplications=${purged})`,
        );
      });
    } catch (error) {
      jobFailed(error);
      this.logger.error(
        'Dossier job failed',
        error instanceof Error ? error.stack : String(error),
      );
      await this.audit.failed(
        { actorType: 'system', action: 'dossier.daily_job', subjectType: 'job' },
        error,
      );
    }
  }

  /**
   * J-60, J-30, J-7, J-3 and J-1 warnings. `expiryNoticeDays` records the last threshold sent,
   * so re-running the job never mails the same warning twice.
   */
  private async warnExpiring(): Promise<number> {
    const today = parisToday();
    const horizon = new Date(today.getTime() + EXPIRY_NOTICE_DAYS[0] * DAY_MS);
    const candidates = await this.prisma.chefDocument.findMany({
      where: {
        // A candidate's piece expiring mid-review is the review's business, not a
        // renewal reminder: the dossier already reads it once it lapses.
        chefProfile: { isVerified: true },
        // A date kept from before on a document that no longer lapses (SAP, HACCP).
        type: { in: [...EXPIRING_DOCUMENT_TYPES] },
        expiresOn: { not: null, lte: horizon, gt: today },
        status: { in: [ChefDocumentStatus.valid, ChefDocumentStatus.expiring] },
      },
      include: { chefProfile: { include: { user: true } } },
    });

    return this.each('warn', await this.notReplaced(candidates), async (doc) => {
      const daysLeft = Math.ceil((doc.expiresOn!.getTime() - today.getTime()) / DAY_MS);
      const threshold = expiryNoticeThreshold(daysLeft);
      if (!threshold) return false;
      if (doc.expiryNoticeDays !== null && doc.expiryNoticeDays <= threshold)
        return false;

      await this.prisma.chefDocument.update({
        where: { id: doc.id },
        data: { status: ChefDocumentStatus.expiring, expiryNoticeDays: threshold },
      });

      const user = doc.chefProfile.user;
      const label = DOCUMENT_LABEL[doc.type];
      // Only a blocking document takes the storefront down, and only if it is up.
      const offlineOn =
        DOCUMENT_FAMILY[doc.type] === 'blocking' && doc.chefProfile.isActive
          ? new Date(doc.expiresOn!.getTime() + DAY_MS)
          : null;
      await this.push.send(user.id, 'money', {
        title: 'Documents',
        body: offlineOn
          ? `« ${label} » expire le ${dayMonth(doc.expiresOn!)}. Sans nouvelle pièce, votre profil sera hors ligne le ${dayMonth(offlineOn)}.`
          : `« ${label} » expire le ${dayMonth(doc.expiresOn!)} : pensez à le renouveler.`,
        url: '/espace-chef/dossier',
        tag: 'documents',
      });
      await this.mailer.documentExpiring({
        email: user.email,
        firstName: user.fullName?.split(' ')[0] ?? '',
        documentLabel: label,
        expiresOn: doc.expiresOn!.toISOString().slice(0, 10),
        offlineOn: offlineOn?.toISOString().slice(0, 10) ?? '',
        daysLeft: threshold,
      });

      await this.audit.record({
        actorType: 'system',
        action: 'document.expiring',
        subjectType: 'chef_document',
        subjectId: doc.id,
        metadata: { type: doc.type, daysLeft: threshold },
      });
      return true;
    });
  }

  /**
   * Leaves out a document the batch cooker has already replaced: each deposit is a new
   * row, and the former one keeps its status and its date. Waiting for a review counts
   * as replaced; a refused deposit does not, so the former one still runs out.
   */
  private async notReplaced<
    T extends Pick<ChefDocument, 'chefProfileId' | 'type' | 'version'>,
  >(docs: T[]): Promise<T[]> {
    if (docs.length === 0) return [];
    const newest = await this.prisma.chefDocument.groupBy({
      by: ['chefProfileId', 'type'],
      where: {
        chefProfileId: { in: [...new Set(docs.map((doc) => doc.chefProfileId))] },
        status: { not: ChefDocumentStatus.rejected },
      },
      _max: { version: true },
    });
    const versions = new Map(
      newest.map((row) => [`${row.chefProfileId}:${row.type}`, row._max.version ?? 0]),
    );
    return docs.filter(
      (doc) => doc.version >= (versions.get(`${doc.chefProfileId}:${doc.type}`) ?? 0),
    );
  }

  /** One dossier in error is told and tried again the next day; the others go on. */
  private async each<T extends { id: string }>(
    step: string,
    rows: T[],
    work: (row: T) => Promise<boolean>,
  ): Promise<number> {
    let done = 0;
    for (const row of rows) {
      try {
        if (await work(row)) done += 1;
      } catch (error) {
        jobFailed(error);
        this.logger.error(
          { event: 'dossier.step_failed', step, id: row.id },
          stackOf(error),
        );
      }
    }
    return done;
  }

  /**
   * The day after `expiresOn`, which is the last valid day: the document expires, and if it was blocking the storefront
   * comes down.
   *
   * `autoSuspendedAt` marks this as the platform's doing, so a chef an admin
   * deliberately deactivated is never silently reactivated later.
   */
  private async expireLapsed(): Promise<number> {
    const lapsed = await this.prisma.chefDocument.findMany({
      where: {
        type: { in: [...EXPIRING_DOCUMENT_TYPES] },
        expiresOn: { not: null, lt: parisToday() },
        status: { in: [ChefDocumentStatus.valid, ChefDocumentStatus.expiring] },
      },
      include: { chefProfile: { include: { user: true } } },
    });

    return this.each('expire', await this.notReplaced(lapsed), async (doc) => {
      const profile = doc.chefProfile;
      // An inactive profile has no storefront to take down — a candidate awaiting
      // approval, or a chef already offline.
      const suspends = DOCUMENT_FAMILY[doc.type] === 'blocking' && profile.isActive;
      // Together: an expired document is not read again tomorrow, so a storefront left
      // online here would stay so.
      await this.prisma.$transaction(async (tx) => {
        await tx.chefDocument.update({
          where: { id: doc.id },
          data: { status: ChefDocumentStatus.expired },
        });
        if (suspends) {
          await tx.chefProfile.updateMany({
            where: { id: profile.id, isActive: true },
            data: { isActive: false, autoSuspendedAt: new Date() },
          });
        }
      });

      await this.audit.record({
        actorType: 'system',
        action: 'document.expired',
        subjectType: 'chef_document',
        subjectId: doc.id,
        metadata: { type: doc.type, family: DOCUMENT_FAMILY[doc.type] },
      });

      if (!suspends) return true;

      await this.audit.record({
        actorType: 'system',
        action: 'chef.suspended',
        subjectType: 'chef_profile',
        subjectId: profile.id,
        metadata: { reason: 'blocking_document_expired', type: doc.type },
      });

      await this.push.send(profile.userId, 'money', {
        title: 'Documents',
        body: `« ${DOCUMENT_LABEL[doc.type]} » a expiré : votre profil est hors ligne. Déposez la nouvelle pièce pour revenir en ligne aussitôt.`,
        url: '/espace-chef/dossier',
        tag: 'documents',
      });
      await this.mailer.chefSuspended({
        email: profile.user.email,
        firstName: profile.user.fullName?.split(' ')[0] ?? '',
        documentLabel: DOCUMENT_LABEL[doc.type],
      });
      return true;
    });
  }

  /**
   * FLOW-01 §8 — purges the **files and document rows** of candidatures that were
   * refused 3 months ago or abandoned 6 months ago.
   *
   * The account stays (a refused candidate keeps it, browse-only) and so does the
   * candidature row: §8 also requires the consent proof to be retained for 5 years.
   * A verified chef's documents are never touched — that clock runs from the end of
   * the contract, which this system does not model.
   */
  private async purgeRetention(): Promise<number> {
    const now = Date.now();
    const stale = await this.prisma.chefApplication.findMany({
      where: {
        chefProfile: { isVerified: false, documents: { some: {} } },
        OR: [
          {
            status: ChefApplicationStatus.rejected,
            decidedAt: { lte: new Date(now - 3 * MONTH_MS) },
          },
          {
            status: {
              in: [
                ChefApplicationStatus.submitted,
                ChefApplicationStatus.changes_requested,
              ],
            },
            lastActivityAt: { lte: new Date(now - 6 * MONTH_MS) },
          },
        ],
      },
      select: {
        id: true,
        status: true,
        chefProfile: {
          select: { documents: { select: { id: true, storagePath: true } } },
        },
      },
    });

    return this.each('purge', stale, async (application) => {
      const documents = application.chefProfile?.documents ?? [];
      if (documents.length === 0) return false;

      await this.storage.removeObjects(documents.map((doc) => doc.storagePath));
      await this.prisma.chefDocument.deleteMany({
        where: { id: { in: documents.map((doc) => doc.id) } },
      });

      await this.audit.record({
        actorType: 'system',
        action: 'application.documents_purged',
        subjectType: 'chef_application',
        subjectId: application.id,
        metadata: {
          status: application.status,
          purgedDocuments: documents.length,
          consentRowRetained: true,
        },
      });
      return true;
    });
  }

  /**
   * Re-evaluates a chef's storefront after anything touches their dossier.
   *
   * `autoSuspendedAt` marks an **open automatic-suspension episode**, not merely
   * "currently offline". It stays set while the replacement is unreviewed, which
   * is what lets the admin queue show the chef as reactivated-but-unverified, and
   * is cleared only once an admin validates the replacement. An admin
   * deactivation leaves it null, so a chef taken down by a human is never brought
   * back by this method.
   *
   * | Dossier derives to | Storefront | Episode |
   * |---|---|---|
   * | `validated` (admin accepted the replacement) | online | closed |
   * | `reviewing` (replacement deposited, unreviewed) | online, on trust | stays open |
   * | anything else (missing or refused blocking piece) | offline | stays open |
   *
   * The middle row is FLOW-01 §7's "réversible immédiatement": the chef is live
   * again the moment they deposit, rather than waiting on a review queue. The
   * third row is what re-suspends them if that replacement is then refused.
   */
  async refreshActivation(chefProfileId: string): Promise<boolean> {
    const profile = await this.prisma.chefProfile.findUnique({
      where: { id: chefProfileId },
      include: { application: true },
    });
    // No open episode: never auto-suspended, or an admin turned them off. And never
    // for an unverified profile — nothing but approval may bring a candidate online.
    if (
      !profile?.application ||
      !profile.isVerified ||
      // Paused by the batch cooker: only their « reprendre » brings the storefront back.
      profile.pausedAt ||
      profile.autoSuspendedAt === null
    ) {
      return false;
    }

    const latest = await this.documents.latestPerType(chefProfileId);
    const status = this.documents.deriveStatus(
      latest,
      this.documents.answersOf(profile.application),
    );

    if (status === 'validated') {
      await this.prisma.chefProfile.update({
        where: { id: chefProfileId },
        data: { isActive: true, autoSuspendedAt: null },
      });
      await this.audit.record({
        actorType: 'system',
        action: 'chef.reactivated',
        subjectType: 'chef_profile',
        subjectId: chefProfileId,
        metadata: { reviewed: true },
      });
      return true;
    }

    if (status === 'reviewing') {
      if (profile.isActive) return true;
      await this.prisma.chefProfile.update({
        where: { id: chefProfileId },
        data: { isActive: true },
      });
      await this.audit.record({
        actorType: 'system',
        action: 'chef.reactivated_pending_review',
        subjectType: 'chef_profile',
        subjectId: chefProfileId,
        metadata: { reviewed: false },
      });
      return true;
    }

    // A blocking piece is missing or was refused — back offline, episode open.
    if (profile.isActive) {
      await this.prisma.chefProfile.update({
        where: { id: chefProfileId },
        data: { isActive: false },
      });
      await this.audit.record({
        actorType: 'system',
        action: 'chef.suspended',
        subjectType: 'chef_profile',
        subjectId: chefProfileId,
        metadata: { reason: 'replacement_not_acceptable', dossierStatus: status },
      });
    }
    return false;
  }
}
