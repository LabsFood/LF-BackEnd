import { jobFailed } from '../../common/jobs/monitored-cron';
import { Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest, runInJobContext } from '../../common/logging/request-context';
import { parisToday, ymd } from '../../common/paris-time';
import { PrismaService } from '../../prisma/prisma.service';
import {
  closesLink,
  paymentRequestProblems,
  requestOutcome,
  toPaymentRequestBody,
  transmissionResult,
  type PaymentRequestInput,
} from './domain/urssaf-api.rules';
import { invoicesUploaded } from './legacy-invoicing';
import { PaymentInvoicesService } from './payment-invoices.service';
import { htOf } from './payouts/net-price';
import { serviceVatRateBps } from './payouts/service-vat';
import { sasIdentity } from './sas-identity';
import {
  UrssafApiClient,
  UrssafApiError,
  type UrssafApiConfig,
} from './urssaf-api.client';
import { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafRegistrationService } from './urssaf-registration.service';

/** What method 050 checks the client against. */
export interface UrssafClientIds {
  idClient: string;
  /** `YYYY-MM-DD`. */
  birthDate: string;
}

export interface UrssafRequestToSend {
  /** Our user: their links close on a refusal about their URSSAF account. */
  clientId: string;
  serviceDate: Date;
  /** The session's end; the start is `serviceDate`. */
  serviceEndsAt?: Date;
  amountTtcCents: number;
  ids: UrssafClientIds;
}

export type SettleUrssafRequest = (
  paymentId: string,
  outcome: 'paid' | 'refused',
  reason?: string,
) => Promise<unknown>;

/** Requests read at a time. Method 070 takes 10 ids a call. */
const BATCH = 100;
const SEARCH_CHUNK = 10;
/** Status changes kept on a payment. */
const STATUS_HISTORY = 20;

/** Attempts at sending a request the job made so far (the first one included). */
const attemptsOf = (metadata: Record<string, unknown>): number =>
  typeof metadata.transmitAttempts === 'number' ? metadata.transmitAttempts : 1;

/**
 * Method 050 (send a payment request) and 070 (its status), in `sandbox` and `live`.
 *
 * The request carries the SAS invoice, so the invoice is issued when the request is
 * sent, under the SAS SAP declaration (`complement2`, MajorD 26/11/2026). A request
 * URSSAF could not be reached for stays `pending` without a reference: the job finds
 * it by invoice number (the answer may have been lost) or sends it again, with the
 * same invoice. Logs and audits ids only.
 */
@Injectable()
export class UrssafPaymentRequestsService {
  private readonly logger = new Logger(UrssafPaymentRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registration: UrssafRegistrationService,
    private readonly dossiers: UrssafDossiersService,
    private readonly invoices: PaymentInvoicesService,
    private readonly client: UrssafApiClient,
    private readonly urssaf: UrssafGateway,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  /** Read before the payment exists: a failure here leaves nothing behind. */
  async clientIds(clientId: string): Promise<UrssafClientIds> {
    const idClient = await this.registration.register(clientId);
    const { storagePath } = await this.prisma.urssafClientDossier.findUniqueOrThrow({
      where: { userId: clientId },
      select: { storagePath: true },
    });
    const { birthDate } = await this.dossiers.readForRegistration(clientId, storagePath);
    return { idClient, birthDate };
  }

  /**
   * Issues the invoice (or reads the one an admin uploaded) and sends the request.
   * URSSAF's id, or `null` when the request is deferred: to the job, or until the
   * session invoice is uploaded. A refusal answers 422 with URSSAF's reason.
   */
  async transmit(
    paymentId: string,
    request: UrssafRequestToSend,
  ): Promise<string | null> {
    const now = new Date();
    const uploaded = invoicesUploaded(this.config);
    const invoice = uploaded
      ? await this.uploadedInvoice(paymentId)
      : await this.invoices.issueNow(paymentId, now);
    if (!invoice) {
      // The environment refuses the former invoicing beside the API.
      if (!uploaded) throw new Error('No SAS invoice for an URSSAF API request.');
      this.logger.log({ event: 'urssaf.payment_awaiting_invoice', paymentId });
      return null;
    }

    const input: PaymentRequestInput = {
      idClient: request.ids.idClient,
      clientBirthDate: request.ids.birthDate,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: ymd(parisToday(invoice.issuedAt)),
      serviceDate: ymd(parisToday(request.serviceDate)),
      serviceStartsAt: request.serviceDate.toISOString(),
      serviceEndsAt: request.serviceEndsAt?.toISOString(),
      chefNovaCode: sasIdentity().sapDeclarationNumber ?? '',
      totalTtcCents: request.amountTtcCents,
      totalHtCents: htOf(request.amountTtcCents, serviceVatRateBps()),
      today: ymd(parisToday(now)),
    };
    const problems = paymentRequestProblems(input);
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_PAYMENT_REQUEST_INVALID',
        message: 'This request cannot be sent to URSSAF as it is.',
        errors: problems,
      });
    }

    const idTiersFacturation =
      this.config.get<UrssafApiConfig>('urssaf.api')?.idTiersFacturation ?? '';
    let answer;
    try {
      [answer] = await this.client.transmitPaymentRequests(
        [toPaymentRequestBody(input, idTiersFacturation)],
        { userId: request.clientId, paymentIds: [paymentId] },
      );
    } catch (error) {
      if (!(error instanceof UrssafApiError)) throw error;
      if (error.retryable) {
        this.logger.warn({
          event: 'urssaf.payment_deferred',
          paymentId,
          code: error.code,
        });
        return null;
      }
      throw await this.refused(
        paymentId,
        request.clientId,
        [error.code],
        `URSSAF ${error.code}: ${error.message}`,
      );
    }

    const result = transmissionResult(answer);
    if (result.kind === 'duplicate') {
      this.logger.warn({ event: 'urssaf.payment_duplicate', paymentId });
      return null;
    }
    if (result.kind === 'rejected') {
      throw await this.refused(paymentId, request.clientId, result.codes, result.reason);
    }
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.payment_transmitted',
      subjectType: 'payment',
      subjectId: paymentId,
      metadata: { mode: this.urssaf.mode, idDemandePaiement: result.id },
    });
    this.logger.log({ event: 'urssaf.payment_transmitted', paymentId, id: result.id });
    return result.id;
  }

  /**
   * One run of the job: sends again what was deferred, then reads the status of what
   * URSSAF holds and settles it through `settle` (`recordUrssafOutcome`).
   */
  refreshPending(
    settle: SettleUrssafRequest,
    bookingId?: string,
  ): Promise<Record<string, number>> {
    if (!this.urssaf.callsApi) return Promise.resolve({ skipped: 1 });
    // Inside an HTTP request (an invoice upload) the request's id already ties it together.
    return currentRequest()
      ? this.refreshRun(settle, bookingId)
      : runInJobContext('urssaf-payments-refresh', () =>
          this.refreshRun(settle, bookingId),
        );
  }

  private async refreshRun(
    settle: SettleUrssafRequest,
    bookingId?: string,
  ): Promise<Record<string, number>> {
    const started = Date.now();
    const counts: Record<string, number> = {};
    const count = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
    try {
      // Every request, page by page: a dossier that waits never hides the next ones.
      for (let after: { gt: string } | undefined; ;) {
        const rows = await this.pendingRequests(after, bookingId);
        await this.refreshPage(rows, settle, count);
        if (rows.length < BATCH) break;
        after = { gt: rows[rows.length - 1].id };
      }
      this.logger.log({
        event: 'job.urssaf_payments_refresh',
        ...counts,
        ms: Date.now() - started,
      });
      return counts;
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.urssaf_payments_refresh_failed' }, stackOf(error));
      return counts;
    }
  }

  private pendingRequests(after?: { gt: string }, bookingId?: string) {
    return this.prisma.payment.findMany({
      where: {
        id: after,
        method: 'avance_immediate',
        status: 'pending',
        metadata: { path: ['urssafGateway'], equals: this.urssaf.mode },
        ...(bookingId ? { bookingId } : {}),
      },
      select: {
        id: true,
        amountTtc: true,
        metadata: true,
        invoice: { select: { invoiceNumber: true } },
        booking: {
          select: {
            clientId: true,
            startsAt: true,
            endsAt: true,
            sessionInvoice: { select: { invoiceNumber: true } },
          },
        },
      },
      orderBy: { id: 'asc' },
      take: BATCH,
    });
  }

  private async refreshPage(
    pending: Awaited<ReturnType<UrssafPaymentRequestsService['pendingRequests']>>,
    settle: SettleUrssafRequest,
    count: (key: string) => void,
  ): Promise<void> {
    const sent = new Map<string, { id: string; metadata: Record<string, unknown> }>();
    for (const p of pending) {
      const metadata = (p.metadata ?? {}) as Record<string, unknown>;
      const reference = metadata.urssafReference;
      if (typeof reference === 'string') {
        sent.set(reference, { id: p.id, metadata });
        continue;
      }
      const invoiceNumber =
        p.invoice?.invoiceNumber ?? p.booking.sessionInvoice?.invoiceNumber;
      if (!invoiceNumber && invoicesUploaded(this.config)) {
        count('awaiting_invoice');
        continue;
      }
      try {
        const id = await this.resume(p.id, invoiceNumber, {
          serviceDate: p.booking.startsAt,
          serviceEndsAt: p.booking.endsAt,
          amountTtcCents: p.amountTtc,
          clientId: p.booking.clientId,
        });
        if (!id) {
          await this.noteDeferral(p.id, metadata);
          count('deferred');
          continue;
        }
        await this.prisma.payment.updateMany({
          where: { id: p.id, status: 'pending' },
          data: {
            metadata: {
              ...metadata,
              urssafReference: id,
              transmittedAt: new Date().toISOString(),
              transmitAttempts: attemptsOf(metadata) + 1,
            },
          },
        });
        count('transmitted');
      } catch (error) {
        const refusal = error instanceof UnprocessableEntityException;
        if (refusal) {
          await settle(
            p.id,
            'refused',
            (error.getResponse() as { message: string }).message,
          );
        }
        count(refusal ? 'refused' : 'failed');
        this.logger.warn({
          event: 'urssaf.payment_resume_failed',
          paymentId: p.id,
          refusal,
        });
      }
    }

    const ids = [...sent.keys()];
    for (let i = 0; i < ids.length; i += SEARCH_CHUNK) {
      const chunk = ids.slice(i, i + SEARCH_CHUNK);
      let found: Awaited<ReturnType<UrssafApiClient['searchPaymentRequests']>>;
      try {
        found = await this.client.searchPaymentRequests(
          { idDemandePaiements: chunk },
          { paymentIds: chunk.map((id) => sent.get(id)!.id) },
        );
      } catch (error) {
        // Read again in 30 minutes; the other requests are still read now.
        count('unread');
        this.logger.warn({
          event: 'urssaf.payment_status_unread',
          requests: chunk.length,
          code: error instanceof UrssafApiError ? error.code : (error as Error).name,
        });
        continue;
      }
      for (const info of found.infoDemandePaiements ?? []) {
        const held = sent.get(info.idDemandePaiement);
        if (!held) continue;
        const paymentId = held.id;
        try {
          held.metadata = await this.noteStatus(paymentId, held.metadata, info.statut);
          const outcome = requestOutcome(info);
          if (outcome.unpaid && !held.metadata.unpaid) {
            await this.flagUnpaid(paymentId, held.metadata, info.statut?.code ?? '');
          }
          if (outcome.settle) {
            await settle(paymentId, outcome.settle, outcome.reason);
            count(outcome.settle);
          } else {
            count('in_progress');
          }
        } catch (error) {
          count('failed');
          jobFailed(error);
          this.logger.error(
            { event: 'urssaf.payment_settle_failed', paymentId },
            stackOf(error),
          );
        }
      }
    }
  }

  /**
   * Keeps URSSAF's status of the request on the payment (`urssafLastStatus`; `urssafStatus` is the admin's reprise, 120) and its
   * changes (`urssafStatusHistory`, the last 20), audited as `urssaf.payment_status`.
   * Returns the metadata as written, for the next write of this run.
   */
  private async noteStatus(
    paymentId: string,
    metadata: Record<string, unknown>,
    statut: { code: string; libelle?: string } | undefined,
  ): Promise<Record<string, unknown>> {
    if (!statut?.code) return metadata;
    const previous = metadata.urssafLastStatus as { code?: string } | undefined;
    if (previous?.code === statut.code) return metadata;
    const at = new Date().toISOString();
    const entry = { code: statut.code, label: statut.libelle ?? null, at };
    const history = Array.isArray(metadata.urssafStatusHistory)
      ? (metadata.urssafStatusHistory as Array<typeof entry>)
      : [];
    const next = {
      ...metadata,
      urssafLastStatus: entry,
      urssafStatusHistory: [...history, entry].slice(-STATUS_HISTORY),
    };
    await this.prisma.payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: { metadata: next },
    });
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.payment_status',
      subjectType: 'payment',
      subjectId: paymentId,
      metadata: { mode: this.urssaf.mode, from: previous?.code ?? null, to: statut.code },
    });
    this.logger.log({
      event: 'urssaf.payment_status',
      paymentId,
      from: previous?.code ?? null,
      to: statut.code,
    });
    return next;
  }

  /** A deferred attempt: counted on the payment, so the console shows the retries. */
  private async noteDeferral(
    paymentId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const attempts = attemptsOf(metadata) + 1;
    await this.prisma.payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: {
        metadata: {
          ...metadata,
          transmitAttempts: attempts,
          lastDeferredAt: new Date().toISOString(),
        },
      },
    });
    this.logger.warn({ event: 'urssaf.payment_retry_later', paymentId, attempts });
  }

  /**
   * The client's debit failed (60, 120, 260): URSSAF pays us anyway, so nothing is
   * reversed. Flagged once on the payment and in the audit for the admin, who may
   * settle it by hand (`POST /admin/urssaf-payments/{id}/outcome`).
   */
  private async flagUnpaid(
    paymentId: string,
    metadata: Record<string, unknown>,
    code: string,
  ): Promise<void> {
    await this.prisma.payment.updateMany({
      where: { id: paymentId, status: 'pending' },
      data: {
        metadata: { ...metadata, unpaid: { code, at: new Date().toISOString() } },
      },
    });
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.payment_unpaid',
      subjectType: 'payment',
      subjectId: paymentId,
      outcome: 'failed',
      metadata: { mode: this.urssaf.mode, urssafStatus: code },
    });
    this.logger.warn({ event: 'urssaf.payment_unpaid', paymentId, code });
  }

  /** The session invoice an admin uploaded, as the request carries it. */
  private async uploadedInvoice(
    paymentId: string,
  ): Promise<{ invoiceNumber: string; issuedAt: Date } | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        booking: {
          select: {
            sessionInvoice: { select: { invoiceNumber: true, invoiceDate: true } },
          },
        },
      },
    });
    const invoice = payment?.booking.sessionInvoice;
    return invoice
      ? { invoiceNumber: invoice.invoiceNumber, issuedAt: invoice.invoiceDate }
      : null;
  }

  /** A deferred request: found by its invoice number, or sent again. */
  private async resume(
    paymentId: string,
    invoiceNumber: string | undefined,
    p: {
      serviceDate: Date;
      serviceEndsAt?: Date;
      amountTtcCents: number;
      clientId: string;
    },
  ): Promise<string | null> {
    if (invoiceNumber) {
      const found = await this.client.searchPaymentRequests(
        { numFactureTiers: [invoiceNumber] },
        { userId: p.clientId, paymentIds: [paymentId] },
      );
      const id = found.infoDemandePaiements?.[0]?.idDemandePaiement;
      if (id) return id;
    }
    return this.transmit(paymentId, {
      clientId: p.clientId,
      serviceDate: p.serviceDate,
      serviceEndsAt: p.serviceEndsAt,
      amountTtcCents: p.amountTtcCents,
      ids: await this.clientIds(p.clientId),
    });
  }

  private async refused(
    paymentId: string,
    clientId: string,
    urssafCodes: string[],
    reason: string,
  ): Promise<UnprocessableEntityException> {
    if (closesLink(urssafCodes)) {
      // Their URSSAF account, not the request: no advance until they register again.
      const { count } = await this.prisma.urssafLink.updateMany({
        where: { clientId, status: { in: ['pending', 'active'] } },
        data: { status: 'refused', refusalReason: reason, decidedAt: new Date() },
      });
      this.logger.warn({
        event: 'urssaf.links_closed',
        userId: clientId,
        count,
        urssafCodes,
      });
    }
    await this.audit.record({
      actorType: 'system',
      action: 'urssaf.payment_transmitted',
      subjectType: 'payment',
      subjectId: paymentId,
      outcome: 'failed',
      metadata: { mode: this.urssaf.mode, urssafCodes },
    });
    this.logger.warn({ event: 'urssaf.payment_refused', paymentId, urssafCodes });
    return new UnprocessableEntityException({
      code: 'URSSAF_PAYMENT_REQUEST_REFUSED',
      message: reason,
      urssafCodes,
    });
  }
}
