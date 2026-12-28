import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import {
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { AuditService } from '../../common/audit/audit.service';
import { withJobLease } from '../../common/jobs/job-lease';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest, runInJobContext } from '../../common/logging/request-context';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  inscriptionProblems,
  linkStateFromTransmission,
  toInscriptionBody,
  transmissionSince,
  type LinkState,
} from './domain/urssaf-api.rules';
import {
  dossierProblems,
  type DossierProblem,
  type UrssafDossier,
} from './domain/urssaf-dossier.rules';
import { UrssafApiClient, UrssafApiError } from './urssaf-api.client';
import { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafGateway } from './urssaf.gateway';

const PROBLEM_MESSAGES: Record<string, string> = {
  INVALID_NAME: 'Letters A to Z, spaces, hyphens and apostrophes only.',
  INVALID_EMAIL: 'An email address URSSAF accepts (no apostrophe or accent).',
  REQUIRED: 'Required.',
  TOO_LONG: 'At most 38 characters.',
};

/** Clients read at a time: method 020 allows 300 calls a minute. */
const BATCH = 100;
/** Under the 30 minutes between two runs, above the longest one. */
const URSSAF_LEASE_MS = 25 * 60_000;

/**
 * Method 010 (register a client) and 020 (may we transmit for them?), in `sandbox`
 * and `live`. A client is registered once (`urssaf_client_dossiers.urssaf_client_id`);
 * URSSAF then emails them to accept, and their links open when 020 answers `OK`.
 *
 * Logs ids only: the dossier is read decrypted here and never leaves for the logs.
 */
@Injectable()
export class UrssafRegistrationService {
  private readonly logger = new Logger(UrssafRegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dossiers: UrssafDossiersService,
    private readonly geo: GeoService,
    private readonly client: UrssafApiClient,
    private readonly urssaf: UrssafGateway,
    private readonly audit: AuditService,
  ) {}

  /** The client's URSSAF id, registering them first if needed. */
  async register(userId: string): Promise<string> {
    try {
      return await this.registerOnce(userId);
    } catch (error) {
      // An answer (a refusal, a form to correct) ends what an admin asked for; an
      // outage leaves it to the next run.
      if (error instanceof HttpException && error.getStatus() < 500) {
        await this.prisma.urssafClientDossier.updateMany({
          where: { userId, registrationRequestedAt: { not: null } },
          data: { registrationRequestedAt: null },
        });
      }
      throw error;
    }
  }

  /**
   * What would stop this dossier: our rules, then what only the API refuses. One entry
   * per field. The town and postcode are checked against the official base.
   */
  async problemsOf(dossier: UrssafDossier): Promise<DossierProblem[]> {
    const problems = dossierProblems(dossier);
    let commune = { code: '', label: dossier.address.city };
    try {
      commune = await this.addressCommune(dossier);
    } catch (error) {
      if (!(error instanceof UnprocessableEntityException)) throw error;
      problems.push({ field: 'address.city', code: 'ADDRESS_CITY_MISMATCH' });
    }
    problems.push(...inscriptionProblems(dossier, commune));
    const seen = new Set<string>();
    return problems.filter((p) => {
      // The commune code is ours to find: the client only knows their town.
      const field = p.field === 'address.communeCode' ? 'address.city' : p.field;
      if (seen.has(field)) return false;
      seen.add(field);
      p.field = field;
      return true;
    });
  }

  private async addressCommune(dossier: UrssafDossier) {
    const commune = await this.geo.assertCommune(
      dossier.address.postalCode,
      dossier.address.city,
      'address.city',
    );
    return { code: commune?.code ?? '', label: commune?.nom ?? dossier.address.city };
  }

  private async registerOnce(userId: string): Promise<string> {
    const row = await this.prisma.urssafClientDossier.findUnique({ where: { userId } });
    if (!row) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_DOSSIER_MISSING',
        message: 'The URSSAF dossier comes first.',
      });
    }
    if (row.urssafClientId) return row.urssafClientId;

    const dossier = await this.dossiers.readForRegistration(userId, row.storagePath);
    const addressCommune = await this.addressCommune(dossier);
    const problems = inscriptionProblems(dossier, addressCommune);
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_DOSSIER_INVALID',
        message: 'Some answers cannot be sent to URSSAF as they are.',
        errors: problems.map((p) => ({
          ...p,
          message: PROBLEM_MESSAGES[p.code] ?? p.code,
        })),
      });
    }

    const { body, warnings } = toInscriptionBody(dossier, addressCommune);
    let idClient: string;
    try {
      ({ idClient } = await this.client.registerClient(body, { userId }));
    } catch (error) {
      throw await this.registrationFailed(userId, error);
    }

    // Conditional: two concurrent registrations keep the first id.
    await this.prisma.urssafClientDossier.updateMany({
      where: { userId, urssafClientId: null },
      data: {
        urssafClientId: idClient,
        registeredAt: new Date(),
        registrationRequestedAt: null,
      },
    });
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.client_registered',
      subjectType: 'user',
      subjectId: userId,
      metadata: { mode: this.urssaf.mode, warnings },
    });
    this.logger.log({ event: 'urssaf.client_registered', userId, warnings });
    return idClient;
  }

  /**
   * Method 020 for one client: opens or refuses their waiting links. `null` when the
   * client is not registered yet.
   */
  async refreshClient(userId: string, knownId?: string): Promise<LinkState | null> {
    const idClient =
      knownId ??
      (await this.prisma.urssafClientDossier.findUnique({ where: { userId } }))
        ?.urssafClientId;
    if (!idClient) return null;

    const { statut } = await this.client.transmissionStatus({ idClient }, { userId });
    const state = linkStateFromTransmission(statut);
    await this.rememberTransmission(
      userId,
      state,
      statut.code,
      state === 'active' ? transmissionSince(statut.description) : null,
    );
    if (state === 'active') {
      await this.prisma.urssafLink.updateMany({
        where: { clientId: userId, status: 'pending' },
        data: { status: 'active', refusalReason: null, decidedAt: new Date() },
      });
    } else if (state === 'blocked') {
      await this.prisma.urssafLink.updateMany({
        where: { clientId: userId, status: 'pending' },
        data: {
          status: 'refused',
          refusalReason: `URSSAF ${statut.code}: ${statut.description ?? ''}`.trim(),
          decidedAt: new Date(),
        },
      });
    }
    this.logger.log({
      event: 'urssaf.transmission_status',
      userId,
      state,
      code: statut.code,
    });
    return state;
  }

  /**
   * Every 30 min: registers and checks the clients whose links wait on URSSAF, and
   * those registered from the console, who may have no link.
   */
  @Cron(CronExpression.EVERY_30_MINUTES, { name: 'urssaf-links-refresh' })
  @MonitoredCron('urssaf-links-refresh', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async refreshPending(): Promise<Record<string, number>> {
    if (!this.urssaf.callsApi) return { skipped: 1 };
    // One replica at a time: a client is registered before their URSSAF id is written.
    const run = () =>
      withJobLease(this.prisma, 'urssaf-links-refresh', URSSAF_LEASE_MS, () =>
        this.refreshRun(),
      );
    // Run from the console, the admin's request id already ties the run together.
    const counts = await (currentRequest()
      ? run()
      : runInJobContext('urssaf-links-refresh', run));
    return counts ?? { skipped: 1 };
  }

  private async refreshRun(): Promise<Record<string, number>> {
    const started = Date.now();
    const counts: Record<string, number> = {};
    try {
      const waiting = (after?: { gt: string }) => this.waitingClients(after);
      // Every client, page by page: one who never accepts does not hide the next ones.
      let page = await waiting();
      for (let i = 0; i < page.length; i += 1) {
        const clientId = page[i];
        let outcome: string;
        try {
          const idClient = await this.register(clientId);
          outcome = (await this.refreshClient(clientId, idClient)) ?? 'unregistered';
        } catch (error) {
          outcome = 'failed';
          this.logger.warn({
            event: 'urssaf.link_refresh_failed',
            userId: clientId,
            code:
              (error as { response?: { code?: string } }).response?.code ??
              (error as Error).name,
          });
        }
        counts[outcome] = (counts[outcome] ?? 0) + 1;
        if (i === BATCH - 1) {
          page = await waiting({ gt: clientId });
          i = -1;
        }
      }
      this.logger.log({
        event: 'job.urssaf_links_refresh',
        ...counts,
        ms: Date.now() - started,
      });
      return counts;
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.urssaf_links_refresh_failed' }, stackOf(error));
      return counts;
    }
  }

  /** The next clients to check, by id: a waiting link, or a registration to follow. */
  private async waitingClients(after?: { gt: string }): Promise<string[]> {
    const [links, dossiers] = await Promise.all([
      this.prisma.urssafLink.findMany({
        where: { status: 'pending', clientId: after },
        distinct: ['clientId'],
        select: { clientId: true },
        orderBy: { clientId: 'asc' },
        take: BATCH,
      }),
      this.prisma.urssafClientDossier.findMany({
        where: {
          userId: after,
          user: { deletedAt: null },
          OR: [
            { urssafClientId: null, registrationRequestedAt: { not: null } },
            {
              urssafClientId: { not: null },
              OR: [{ transmissionState: null }, { transmissionState: 'pending' }],
            },
          ],
        },
        select: { userId: true },
        orderBy: { userId: 'asc' },
        take: BATCH,
      }),
    ]);
    const ids = new Set([
      ...links.map((l) => l.clientId),
      ...dossiers.map((d) => d.userId),
    ]);
    return [...ids].sort().slice(0, BATCH);
  }

  /**
   * Keeps the last 020 answer on the dossier, and audits a change of state: the
   * history of a client with URSSAF, without reading the journal call by call.
   */
  private async rememberTransmission(
    userId: string,
    state: LinkState,
    code: string,
    since: Date | null = null,
  ): Promise<void> {
    const before = await this.prisma.urssafClientDossier.findUnique({
      where: { userId },
      select: { transmissionState: true, transmissionCode: true },
    });
    await this.prisma.urssafClientDossier.updateMany({
      where: { userId },
      data: {
        transmissionState: state,
        transmissionCode: code.slice(0, 64),
        transmissionCheckedAt: new Date(),
        // Kept once read: a later answer without the date does not erase it.
        ...(since ? { transmissionSince: since } : {}),
      },
    });
    if (before?.transmissionState === state && before.transmissionCode === code) return;
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.transmission_status',
      subjectType: 'user',
      subjectId: userId,
      outcome: state === 'blocked' ? 'failed' : 'ok',
      metadata: {
        mode: this.urssaf.mode,
        from: before?.transmissionState ?? null,
        fromCode: before?.transmissionCode ?? null,
        to: state,
        code,
      },
    });
  }

  /** Maps a failed 010 call; a refusal closes the waiting links with URSSAF's reason. */
  private async registrationFailed(userId: string, error: unknown): Promise<Error> {
    const api = error instanceof UrssafApiError ? error : null;
    if (!api || api.retryable) {
      this.logger.warn({
        event: 'urssaf.registration_unavailable',
        userId,
        code: api?.code,
      });
      return new ServiceUnavailableException({
        code: 'URSSAF_UNAVAILABLE',
        message: 'URSSAF could not be reached. The request is kept and retried.',
      });
    }
    await this.prisma.urssafLink.updateMany({
      where: { clientId: userId, status: 'pending' },
      data: {
        status: 'refused',
        refusalReason: `URSSAF ${api.code}: ${api.message}`,
        decidedAt: new Date(),
      },
    });
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.client_registered',
      subjectType: 'user',
      subjectId: userId,
      outcome: 'failed',
      metadata: { mode: this.urssaf.mode, urssafCode: api.code, status: api.status },
    });
    return new UnprocessableEntityException({
      code: 'URSSAF_REGISTRATION_REFUSED',
      message: 'URSSAF refused the registration.',
      urssafCode: api.code,
      urssafMessage: api.message,
    });
  }
}
