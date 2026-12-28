import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CARD_ONLY_OUTSIDE_FRANCE } from '../../common/commune.rules';
import { cardOnlyForClient } from '../users/french-tax-resident';
import { AuditService } from '../../common/audit/audit.service';
import { withJobLease } from '../../common/jobs/job-lease';
import { MonitoredCron } from '../../common/jobs/monitored-cron';
import { parisToday, ymd } from '../../common/paris-time';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { TAX_CREDIT_BPS } from '../platform-settings/pricing.constants';
import { UsersService } from '../users/users.service';
import { CommissionDebitsService } from './commission-debits.service';
import { cesuCollector } from './cesu-collector';
import {
  advanceAccepted,
  cardAccepted,
  cesuAccepted,
  sasCollects,
  sasSapSet,
} from './chef-cesu-info';
import { discountShare } from '../codes/domain/codes.rules';
import { commissionForPayment } from './commission-policy';
import { commissionDueAutomatically } from './domain/urssaf-mode.rules';
import {
  assertPayable,
  paymentConsentGaps,
  CONTRACT_SELECT,
  paymentPhase,
} from './payment-rules';
import {
  assertNoPendingCesu,
  bookingCoverage,
  settlePayment,
} from './payment-settlement';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafPaymentRequestsService } from './urssaf-payment-requests.service';
import { UrssafRegistrationService } from './urssaf-registration.service';
import { invoicesUploaded } from './legacy-invoicing';
import { assertMethodCombinable } from './payment-mix';
import { PaymentIncidentsService } from './payment-incidents.service';
import { PaymentsService } from './payments.service';
import { htOf, withheldCommission } from './payouts/net-price';
import { serviceVatRateBps } from './payouts/service-vat';
import { sasIdentity } from './sas-identity';

const BPS = 10_000;

/** Under the 30 minutes between two runs, above the longest one. */
const URSSAF_LEASE_MS = 25 * 60_000;

const BOOKING_PAY_INCLUDE = {
  chefProfile: {
    include: { sapProfile: true, sepaMandate: { select: { status: true } } },
  },
  serviceOffer: CONTRACT_SELECT.serviceOffer,
} satisfies Prisma.BookingInclude;

type PayBooking = Prisma.BookingGetPayload<{ include: typeof BOOKING_PAY_INCLUDE }>;

/** What the payment screen shows for the prestation as a whole (FLOW-03 §2). */
export type BookingPaymentState = 'not-due' | 'due' | 'processing' | 'paid' | 'failed';

export type UrssafReasonCode =
  | 'URSSAF_LINK_NONE'
  | 'URSSAF_LINK_PENDING'
  | 'URSSAF_LINK_REFUSED'
  | 'URSSAF_DOSSIER_MISSING'
  | 'URSSAF_SESSION_BEFORE_LINK';

/** Why a method is blocked: the advance's own codes, or a CESU declaration under way. */
export type MethodReasonCode = UrssafReasonCode | 'CESU_PENDING' | 'PAYMENT_MIX';

const CESU_PENDING_REASON =
  'Vos titres CESU attendent la confirmation du batch cooker : le solde se règle ensuite.';

/** Shown as written by the site: addressed to the client, in French. */
const URSSAF_REASON: Record<UrssafReasonCode, string> = {
  URSSAF_LINK_NONE:
    'L’avance immédiate demande un rattachement à ce batch cooker, à faire une fois.',
  URSSAF_LINK_PENDING: 'Votre demande de rattachement est en cours d’instruction.',
  URSSAF_LINK_REFUSED: 'L’URSSAF a refusé le rattachement à ce batch cooker.',
  URSSAF_DOSSIER_MISSING:
    'L’avance immédiate demande d’abord votre dossier URSSAF (identité, coordonnées bancaires), à remplir une fois.',
  URSSAF_SESSION_BEFORE_LINK:
    'L’avance immédiate vaut pour les séances qui ont lieu après votre inscription. Celle-ci se règle par carte ou par CESU ; les prochaines pourront passer par l’avance.',
};

const REASONS: Record<MethodReasonCode, string> = {
  ...URSSAF_REASON,
  CESU_PENDING: CESU_PENDING_REASON,
  PAYMENT_MIX:
    'Une partie de cette prestation est déjà réglée par un autre moyen : l’avance immédiate ne couvre qu’une prestation entière. Réglez le solde par carte.',
};

export interface PaymentMethodOption {
  id: 'urssaf' | 'card' | 'cesu';
  available: boolean;
  reasonCode?: MethodReasonCode;
  reason?: string;
  /** What the client pays on the site, now, with this method. */
  dueNowCents: number;
  /** Immediate advance only: what URSSAF takes from their account afterwards. */
  debitedLaterCents?: number;
  /**
   * CESU only: the most that can be declared, and what to enter on the issuer's portal.
   * The NAN is the platform's (`cesu-collector.ts`), never the batch cooker's, and the
   * booking reference is what lets the platform match the CRCESU remittance.
   */
  maxCesuCents?: number;
  payeeNan?: string | null;
  payeeName?: string | null;
  paymentReference?: string | null;
}

/** What the immediate-advance request keeps in `payment.metadata`. */
interface UrssafPaymentMetadata {
  urssafReference?: string | null;
  urssafGateway?: string;
  /** When the request reached URSSAF, or (manual mode) was entered on the intermediary's space. */
  transmittedAt?: string | null;
  debitedCents?: number;
  /** Manual mode: the reference the intermediary gave the request. */
  externalReference?: string;
  /** The client's debit failed (60, 120, 260), flagged once by the job. */
  unpaid?: { code: string; at: string };
  /** Recettes lot 6: URSSAF took it back (status 120), why and when. */
  urssafStatus?: number;
  repriseReason?: string;
  repriseAt?: string;
}

const urssafMetadata = (metadata: unknown): UrssafPaymentMetadata =>
  (metadata ?? {}) as UrssafPaymentMetadata;

const afterTaxCredit = (cents: number) =>
  Math.round((cents * (BPS - TAX_CREDIT_BPS)) / BPS);

/**
 * Paying a prestation, seen from the booking: which methods this client can use
 * with this batch cooker, and the immediate advance.
 *
 * Card and CESU keep their own services; this one answers the question the screen
 * asks first, and carries the method that moves no money on the site.
 */
@Injectable()
export class BookingPaymentsService {
  private readonly logger = new Logger(BookingPaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly urssaf: UrssafGateway,
    private readonly commissionDebits: CommissionDebitsService,
    private readonly audit: AuditService,
    private readonly registration: UrssafRegistrationService,
    private readonly requests: UrssafPaymentRequestsService,
    private readonly payments: PaymentsService,
    private readonly incidents: PaymentIncidentsService,
  ) {}

  /**
   * `GET /me/bookings/{id}/payment-options`.
   *
   * A method the batch cooker does not take is **left out**: the client has no
   * business knowing what their cook refuses. One they take but that is blocked for
   * this client comes back `available: false` with the reason.
   */
  async options(clerkUserId: string, bookingId: string) {
    const { booking, client } = await this.ownBooking(clerkUserId, bookingId);
    const chef = booking.chefProfile;
    const coverage = await bookingCoverage(this.prisma, booking);
    const remaining = coverage.remainingAmountCents;
    const methods: PaymentMethodOption[] = [];
    const cesuPending =
      (await this.prisma.payment.count({
        where: {
          bookingId: booking.id,
          method: 'cesu',
          status: 'pending',
          purpose: 'service',
        },
      })) > 0;

    // Monaco (98000): card only (MajorD, 2026-12-02). The advance and CESU are left
    // out, like a method the batch cooker does not take, and there is no tax credit.
    // Unless the client declared being fiscally attached to France (06/12).
    const cardOnly = await cardOnlyForClient(
      this.prisma,
      booking.addressPostalCode,
      client.id,
    );

    if (
      !cardOnly &&
      this.urssaf.enabled &&
      advanceAccepted(chef.sapProfile, chef.sepaMandate, chef)
    ) {
      const link = await this.prisma.urssafLink.findUnique({
        where: {
          clientId_chefProfileId: { clientId: client.id, chefProfileId: chef.id },
        },
      });
      // The dossier comes first: the admin enrols the client with it (manual), or it
      // is sent to URSSAF's method 010 (sandbox, live).
      const dossierMissing =
        this.needsDossier &&
        link?.status !== 'active' &&
        !(await this.dossierFilled(client.id));
      // `payment-mix.ts`: the advance never shares a booking with another method. A
      // card page left open is not a payment: it is closed when the advance is sent.
      const otherPaid =
        (await this.prisma.payment.count({
          where: {
            bookingId: booking.id,
            purpose: 'service',
            method: { notIn: ['avance_immediate', 'carte_cadeau'] },
            status: { not: 'failed' },
            NOT: { method: 'cb', status: 'pending' },
          },
        })) > 0;
      // URSSAF refuses a session that started before the client accepted the
      // registration (`ERR_LIEN_PARTICULIER_PRESTATAIRE`): not offered, then.
      const beforeLink =
        link?.status === 'active' &&
        (await this.sessionBeforeLink(client.id, booking.startsAt));
      const reasonCode: MethodReasonCode | null = cesuPending
        ? 'CESU_PENDING'
        : otherPaid
          ? 'PAYMENT_MIX'
          : beforeLink
            ? 'URSSAF_SESSION_BEFORE_LINK'
            : link?.status === 'active'
              ? null
              : dossierMissing
                ? 'URSSAF_DOSSIER_MISSING'
                : link?.status === 'pending'
                  ? 'URSSAF_LINK_PENDING'
                  : link?.status === 'refused'
                    ? 'URSSAF_LINK_REFUSED'
                    : 'URSSAF_LINK_NONE';
      methods.push({
        id: 'urssaf',
        available: reasonCode === null,
        ...(reasonCode ? { reasonCode, reason: REASONS[reasonCode] } : {}),
        // Nothing is paid on the site: URSSAF debits the client's share afterwards.
        dueNowCents: 0,
        debitedLaterCents: afterTaxCredit(remaining),
      });
    }
    if (cardAccepted(chef)) {
      methods.push({
        id: 'card',
        available: !cesuPending,
        ...(cesuPending
          ? { reasonCode: 'CESU_PENDING' as const, reason: CESU_PENDING_REASON }
          : {}),
        dueNowCents: remaining,
      });
    }
    if (!cardOnly && cesuAccepted(chef.sapProfile, chef.sepaMandate, chef)) {
      methods.push({
        id: 'cesu',
        available: true,
        dueNowCents: remaining,
        maxCesuCents: remaining,
        payeeNan: cesuCollector()?.nan ?? null,
        payeeName: cesuCollector()?.name ?? null,
        paymentReference: booking.reference,
      });
    }

    const vatRateBps = serviceVatRateBps();
    const htCents = htOf(coverage.amountTtcCents, vatRateBps);
    return {
      bookingId: booking.id,
      reference: booking.reference,
      // Who is paid, and the id an enrolment is asked with (`POST /me/urssaf-links`).
      chef: { chefProfileId: chef.id, displayName: chef.displayName },
      startsAt: booking.startsAt,
      status: await this.state(booking, coverage.fullyCovered),
      // The day the prestation ends is the day its payment falls due.
      dueAt: ymd(parisToday(booking.endsAt)),
      amounts: {
        totalCents: coverage.amountTtcCents,
        paidCents: coverage.coveredAmountCents,
        remainingCents: remaining,
        taxCreditCents: cardOnly
          ? 0
          : coverage.amountTtcCents - afterTaxCredit(coverage.amountTtcCents),
        // The HT / VAT split of the total, made as the invoice will make it (`htOf`,
        // rate in force): the screen shows it before payment and never computes it.
        htCents,
        vatCents: Math.max(0, coverage.amountTtcCents) - htCents,
        vatRateBps,
        currency: booking.currency.toLowerCase(),
      },
      methods,
      /**
       * The booking boxes still to tick before paying (`CGV`, `DEBOURS_MANDATE`,
       * `EARLY_EXECUTION`), shown beside the pay button. Ticked through
       * `POST /me/bookings/{id}/consents`, or the payment answers 409
       * `CONTRACT_CONSENT_REQUIRED`.
       */
      consentGaps: paymentConsentGaps(booking),
      /** CGV V1 (decision of 2026-11-19): the method chosen at booking, preselected. */
      chosenMethod:
        booking.paymentMethod === 'cb'
          ? 'card'
          : booking.paymentMethod === 'avance_immediate'
            ? 'urssaf'
            : (booking.paymentMethod ?? null),
      /** The card saved at booking (7.2), charged after the session without the client. */
      savedCards: booking.cardLast4
        ? [{ brand: booking.cardBrand, last4: booking.cardLast4 }]
        : [],
      /**
       * Recettes lot 6: the groceries, a second amount paid apart, by card only (e-CESU
       * and the immediate advance cover the service, never the ingredients). Null when
       * the batch cooker does not shop.
       */
      groceries: await this.groceriesAmount(booking.id),
    };
  }

  private async groceriesAmount(bookingId: string) {
    const run = await this.prisma.groceryRun.findUnique({
      where: { bookingId },
      select: { status: true, budgetCents: true, capturedCents: true, cardLast4: true },
    });
    if (!run || run.status === 'cancelled') return null;
    return {
      status: run.status,
      budgetCents: run.budgetCents,
      capturedCents: run.capturedCents,
      cardSaved: run.cardLast4 !== null,
      methods: ['cb'] as const,
    };
  }

  private async state(
    booking: Parameters<typeof paymentPhase>[0] & { id: string; endsAt: Date },
    fullyCovered: boolean,
  ): Promise<BookingPaymentState> {
    if (fullyCovered) return 'paid';
    if (paymentPhase(booking) !== 'due') return 'not-due';

    // The prestation's payments only: a courses hold or capture says nothing of it.
    const last = await this.prisma.payment.findFirst({
      where: { bookingId: booking.id, purpose: 'service' },
      orderBy: { createdAt: 'desc' },
      select: { method: true, status: true },
    });
    // A card page left open is not a payment under way: only what waits on someone
    // else (the cook confirming CESU, URSSAF answering) is `processing`.
    if (last?.status === 'pending' && last.method !== 'cb') return 'processing';
    if (last?.status === 'failed') return 'failed';
    return 'due';
  }

  /**
   * `POST /bookings/{id}/settle` with `method: urssaf` (FLOW-03 §2 bis).
   *
   * The client confirms the prestation took place and nothing is charged here: the
   * request goes to URSSAF, which debits the client's share and pays the batch cooker.
   * The answer is never "paid": the prestation is `processing` until URSSAF says so.
   * The commission cannot be withheld from money that never crosses the platform, so
   * it is invoiced and debited afterwards, like CESU.
   */
  async settleWithUrssaf(clerkUserId: string, bookingId: string) {
    this.assertEnabled();
    const { booking, client } = await this.ownBooking(clerkUserId, bookingId);
    return this.sendToUrssaf(booking, client.id);
  }

  /**
   * CGV V1 7.3 (decision of 2026-11-19): the end-of-session job sends a booking whose
   * client chose the advance, without them. Same checks as the client's own request.
   */
  async settleWithUrssafFor(bookingId: string) {
    this.assertEnabled();
    const booking = await this.prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: BOOKING_PAY_INCLUDE,
    });
    return this.sendToUrssaf(booking, booking.clientId);
  }

  private async sendToUrssaf(booking: PayBooking, clientId: string) {
    const client = { id: clientId };
    assertPayable(booking);
    if (await cardOnlyForClient(this.prisma, booking.addressPostalCode, clientId)) {
      throw new UnprocessableEntityException(CARD_ONLY_OUTSIDE_FRANCE);
    }

    const chef = booking.chefProfile;
    if (!advanceAccepted(chef.sapProfile, chef.sepaMandate, chef)) {
      throw new ConflictException({
        code: 'URSSAF_NOT_ACCEPTED',
        message: 'This batch cooker does not take the immediate advance.',
      });
    }
    const link = await this.prisma.urssafLink.findUnique({
      where: { clientId_chefProfileId: { clientId: client.id, chefProfileId: chef.id } },
    });
    if (link?.status !== 'active') {
      throw new ConflictException({
        code: !link
          ? 'URSSAF_LINK_NONE'
          : link.status === 'pending'
            ? 'URSSAF_LINK_PENDING'
            : 'URSSAF_LINK_REFUSED',
        message: 'The client is not enrolled with this batch cooker at URSSAF.',
      });
    }
    if (await this.sessionBeforeLink(client.id, booking.startsAt)) {
      throw new ConflictException({
        code: 'URSSAF_SESSION_BEFORE_LINK',
        message: REASONS.URSSAF_SESSION_BEFORE_LINK,
      });
    }

    await assertNoPendingCesu(this.prisma, booking.id);
    // Last, once every other check passed: a card page opened then left (07/12/2026)
    // must not block the advance, nor stay payable once URSSAF has the request.
    await this.payments.closeOpenCardAttempts(booking.id);
    await assertMethodCombinable(this.prisma, booking.id, 'avance_immediate');
    const coverage = await bookingCoverage(this.prisma, booking);
    const amountTtc = coverage.remainingAmountCents;
    if (amountTtc <= 0) {
      throw new ConflictException('This booking is already fully paid.');
    }
    const debitedCents = afterTaxCredit(amountTtc);
    const commission = await commissionForPayment(this.prisma, booking, amountTtc, {
      rateBps: this.config.get<number>('payments.commissionRateBps', 1500),
      vatRateBps: this.config.get<number>('payments.commissionVatRateBps', 2000),
    });
    // With the API, who the client is at URSSAF: read before anything is created.
    const urssafIds = this.urssaf.callsApi
      ? await this.requests.clientIds(client.id)
      : null;

    let paymentId: string;
    try {
      const payment = await this.prisma.payment.create({
        data: {
          bookingId: booking.id,
          method: 'avance_immediate',
          status: 'pending',
          amountTtc,
          currency: booking.currency,
          // Read by the URSSAF job to find its requests, even one cut off mid-way.
          metadata: { urssafGateway: this.urssaf.mode, debitedCents },
          commission: {
            create: {
              chefProfileId: chef.id,
              // « Prix net »: the SAS receives this money and keeps its part when it
              // pays the batch cooker, so nothing is invoiced to them or debited.
              ...withheldCommission(
                amountTtc,
                commission.rateBps,
                discountShare(booking, amountTtc),
              ),
              status: 'pending',
            },
          },
        },
      });
      paymentId = payment.id;
    } catch (error) {
      // `uq_payments_live_avance_booking_id`: a second click while the first waits.
      if ((error as { code?: string }).code === 'P2002') {
        throw new ConflictException({
          code: 'URSSAF_REQUEST_PENDING',
          message: 'This prestation is already with URSSAF.',
        });
      }
      throw error;
    }

    let transmission: Awaited<ReturnType<UrssafGateway['submitPaymentRequest']>>;
    try {
      if (urssafIds) {
        // `null`: URSSAF was out of reach; the request stays `processing` and the
        // job (`urssaf-payments-refresh`) sends it again with the same invoice.
        const reference = await this.requests.transmit(paymentId, {
          clientId: client.id,
          serviceDate: booking.startsAt,
          serviceEndsAt: booking.endsAt,
          amountTtcCents: amountTtc,
          ids: urssafIds,
        });
        transmission = { reference, transmittedAt: reference ? new Date() : null };
      } else {
        transmission = await this.urssaf.submitPaymentRequest({
          bookingId: booking.id,
          bookingReference: booking.reference,
          amountCents: amountTtc,
          clientShareCents: debitedCents,
        });
      }
    } catch (error) {
      if (error instanceof UnprocessableEntityException) {
        // URSSAF refused it: the prestation is due again, the other methods on offer.
        await this.fail(paymentId, (error.getResponse() as { message: string }).message);
        throw error;
      }
      // Nothing left URSSAF's way: the request must not keep the booking `processing`.
      await this.fail(paymentId, 'The request could not be sent to URSSAF.');
      this.logger.error(
        `URSSAF request for booking ${booking.id} failed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      throw new ServiceUnavailableException({
        code: 'URSSAF_UNAVAILABLE',
        message: 'URSSAF could not be reached. Try again, or pay another way.',
      });
    }

    await this.prisma.payment.update({
      where: { id: paymentId },
      data: {
        metadata: {
          urssafReference: transmission.reference,
          urssafGateway: this.urssaf.mode,
          transmittedAt: transmission.transmittedAt?.toISOString() ?? null,
          debitedCents,
        },
      },
    });
    this.logger.log(`Booking ${booking.id} sent to URSSAF (payment ${paymentId}).`);

    return {
      paymentId,
      status: 'processing' as const,
      debitedCents,
      transmittedAt: transmission.transmittedAt,
    };
  }

  /**
   * URSSAF's answer to a payment request.
   *
   * `paid`: the payment settles like any other and the commission falls due.
   * `refused`: the payment fails and the prestation is due again, with the other
   * methods still on offer. The client is never left in a dead end.
   *
   * Called by an admin (any mode but disabled) and, with the API, by the
   * `urssaf-payments-refresh` job. In manual mode the commission stays `pending`: the
   * admin starts its debit by hand.
   */
  async recordUrssafOutcome(
    paymentId: string,
    outcome: 'paid' | 'refused',
    reason?: string,
  ) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, method: 'avance_immediate' },
      select: { id: true, bookingId: true, amountTtc: true, status: true },
    });
    if (!payment) {
      throw new NotFoundException('No immediate-advance request with this id.');
    }
    if (payment.status !== 'pending') {
      throw new ConflictException({
        code: 'URSSAF_REQUEST_SETTLED',
        message: `This request is already ${payment.status}.`,
      });
    }

    if (outcome === 'refused') {
      await this.fail(payment.id, reason?.trim() || 'URSSAF refused the debit.');
      return { paymentId: payment.id, status: 'failed' as const };
    }

    const paidAt = new Date();
    const commissionId = await this.prisma.$transaction(async (tx) => {
      // Conditional on `pending`: two answers for one request settle it once.
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { updatedAt: paidAt },
      });
      if (claimed.count === 0) {
        throw new ConflictException('This request has already been settled.');
      }
      await settlePayment(tx, payment, { paidAt });
      const commission = await tx.commission.findUnique({
        where: { paymentId: payment.id },
        select: { id: true },
      });
      return commission?.id ?? null;
    });
    // After the commit, and never fatal: the batch cooker is paid whatever happens
    // to the platform's own commission (see `CesuPaymentsService.settleDeclaration`).
    if (commissionId && commissionDueAutomatically(this.urssaf.mode)) {
      await this.commissionDebits.onCommissionDue(commissionId);
    } else if (commissionId) {
      // Manual mode: the admin collects it from the chef's transactions summary.
      this.logger.log({
        event: 'urssaf.commission_awaiting_admin',
        paymentId: payment.id,
        commissionId,
      });
    }

    return { paymentId: payment.id, status: 'succeeded' as const };
  }

  /** Every 30 min, with the API: sends the deferred requests and settles the answers. */
  @Cron(CronExpression.EVERY_30_MINUTES, { name: 'urssaf-payments-refresh' })
  @MonitoredCron('urssaf-payments-refresh', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async refreshUrssafPayments(): Promise<Record<string, number>> {
    // One replica at a time: a request goes to URSSAF before its reference is written.
    const counts = await withJobLease(
      this.prisma,
      'urssaf-payments-refresh',
      URSSAF_LEASE_MS,
      () =>
        this.requests.refreshPending((paymentId, outcome, reason) =>
          this.recordUrssafOutcome(paymentId, outcome, reason),
        ),
    );
    return counts ?? { skipped: 1 };
  }

  /**
   * After a session invoice is uploaded: its immediate-advance request, held for it,
   * goes to URSSAF now rather than at the next run of the job. Never throws.
   */
  async sendAwaitingUrssaf(bookingId: string): Promise<void> {
    if (!this.urssaf.callsApi) return;
    await this.requests.refreshPending(
      (paymentId, outcome, reason) =>
        this.recordUrssafOutcome(paymentId, outcome, reason),
      bookingId,
    );
  }

  private async fail(paymentId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.updateMany({
        where: { id: paymentId, status: 'pending' },
        data: { status: 'failed', failureReason: reason },
      });
      await tx.commission.updateMany({
        where: { paymentId },
        data: { status: 'failed' },
      });
    });
  }

  // ── Enrolment of a client with a batch cooker ──

  /** `GET /me/urssaf-links`: where the client stands with each batch cooker. */
  async myLinks(clerkUserId: string) {
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    const links = await this.prisma.urssafLink.findMany({
      where: { clientId: client.id },
      include: { chefProfile: { select: { id: true, displayName: true } } },
      orderBy: { requestedAt: 'desc' },
    });
    return links.map((link) => this.linkView(link));
  }

  /**
   * `POST /me/urssaf-links`: the client asks to be enrolled with a batch cooker.
   * Asking again after a refusal reopens the request; asking twice changes nothing.
   */
  async requestLink(clerkUserId: string, chefProfileId: string) {
    this.assertEnabled();
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    const chef = await this.prisma.chefProfile.findFirst({
      where: { id: chefProfileId, isVerified: true },
      select: {
        id: true,
        userId: true,
        immediateAdvanceEnabled: true,
        sapProfile: { select: { urssafTiersPrestationStatus: true } },
      },
    });
    // « Prix net »: the request is made under the SAS, whatever the batch cooker's own
    // habilitation (MajorD, 06/12/2026). Only the former invoicing still needs it.
    if (
      !chef ||
      !sasSapSet() ||
      (sasCollects()
        ? !chef.immediateAdvanceEnabled
        : chef.sapProfile?.urssafTiersPrestationStatus !== 'active')
    ) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_NOT_ACCEPTED',
        message: 'This batch cooker does not take the immediate advance.',
      });
    }
    if (chef.userId === client.id) {
      throw new UnprocessableEntityException({
        code: 'SAME_PERSON',
        message: 'A batch cooker cannot enrol with themselves.',
      });
    }
    if (this.needsDossier && !(await this.dossierFilled(client.id))) {
      throw new UnprocessableEntityException({
        code: 'URSSAF_DOSSIER_MISSING',
        message: URSSAF_REASON.URSSAF_DOSSIER_MISSING,
      });
    }

    const key = { clientId: client.id, chefProfileId: chef.id };
    const existing = await this.prisma.urssafLink.findUnique({
      where: { clientId_chefProfileId: key },
    });
    const link =
      existing && existing.status !== 'refused'
        ? existing
        : await this.prisma.urssafLink.upsert({
            where: { clientId_chefProfileId: key },
            create: key,
            update: {
              status: 'pending',
              refusalReason: null,
              decidedAt: null,
              requestedAt: new Date(),
            },
          });
    if (this.urssaf.callsApi && link.status === 'pending') {
      await this.registerWithUrssaf(client.id);
    }
    return this.linkView(
      await this.prisma.urssafLink.findUniqueOrThrow({
        where: { id: link.id },
        include: { chefProfile: { select: { id: true, displayName: true } } },
      }),
    );
  }

  /**
   * Method 010 then 020 for a waiting link. URSSAF out of reach leaves the link
   * waiting for the `urssaf-links-refresh` job; a refusal goes back to the client.
   */
  private async registerWithUrssaf(clientId: string): Promise<void> {
    try {
      const idClient = await this.registration.register(clientId);
      await this.registration.refreshClient(clientId, idClient);
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      this.logger.warn({ event: 'urssaf.link_registration_deferred', userId: clientId });
    }
  }

  /** The dossier is collected: entered by an admin (manual) or sent to URSSAF (API). */
  private get needsDossier(): boolean {
    return this.urssaf.manual || this.urssaf.callsApi;
  }

  /** `GET /admin/urssaf-links`: the enrolments, the ones waiting first. */
  async adminLinks(status?: 'pending' | 'active' | 'refused') {
    const links = await this.prisma.urssafLink.findMany({
      where: status ? { status } : {},
      include: {
        chefProfile: { select: { id: true, displayName: true } },
        client: { select: { id: true, fullName: true, email: true } },
      },
      orderBy: [{ status: 'asc' }, { requestedAt: 'desc' }],
    });
    return links.map((link) => ({
      ...this.linkView(link),
      client: {
        id: link.client.id,
        name: link.client.fullName,
        email: link.client.email,
      },
    }));
  }

  /**
   * An admin records URSSAF's answer to an enrolment: in its place (simulated), as the
   * intermediary's space shows it (manual), or over what the API decided (sandbox,
   * live), for example to reopen a link a refusal closed.
   */
  async decideLink(
    adminClerkUserId: string,
    linkId: string,
    decision: 'active' | 'refused',
    reason: string | undefined,
    requestId?: string,
  ) {
    this.assertAdminAnswers();
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const link = await this.prisma.urssafLink.findUnique({ where: { id: linkId } });
    if (!link) throw new NotFoundException('No enrolment with this id.');

    const updated = await this.prisma.urssafLink.update({
      where: { id: linkId },
      data: {
        status: decision,
        refusalReason: decision === 'refused' ? reason?.trim() || null : null,
        decidedAt: new Date(),
      },
      include: { chefProfile: { select: { id: true, displayName: true } } },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: this.urssaf.simulated ? 'urssaf.link_simulated' : 'urssaf.link_recorded',
      subjectType: 'urssaf_link',
      subjectId: linkId,
      metadata: { from: link.status, to: decision, mode: this.urssaf.mode },
      requestId,
    });
    return this.linkView(updated);
  }

  /**
   * `POST /admin/urssaf-payments/{id}/reprise` (Recettes lot 6): URSSAF took a settled
   * prestation back (status 120). The payment is refunded on our side, the prestation is
   * due again, and the commission goes back to the batch cooker (a credit note once
   * invoiced).
   */
  async recordReprise(
    adminClerkUserId: string,
    paymentId: string,
    reason: string,
    requestId?: string,
  ) {
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, method: 'avance_immediate' },
      include: { commission: true },
    });
    if (!payment)
      throw new NotFoundException('No immediate-advance request with this id.');
    const now = new Date();
    const { count } = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'succeeded' },
      data: {
        status: 'refunded',
        refundedAmount: payment.amountTtc,
        refundedAt: now,
        metadata: {
          ...urssafMetadata(payment.metadata),
          urssafStatus: 120,
          repriseReason: reason.trim(),
          repriseAt: now.toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    if (count !== 1) {
      throw new ConflictException({
        code: 'URSSAF_NOT_SETTLED',
        message: 'Only a request URSSAF paid can be taken back.',
      });
    }
    // The prestation is due again and will be paid out again: this net goes back.
    await this.incidents.recordReprise(payment, reason.trim());
    const credit = payment.commission
      ? await this.commissionDebits.creditCommission(payment.commission.id, reason.trim())
      : null;
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'commission.credited',
      subjectType: 'payment',
      subjectId: payment.id,
      requestId,
      metadata: {
        bookingId: payment.bookingId,
        commissionId: payment.commission?.id ?? null,
        creditNote: credit?.creditNote?.invoiceNumber ?? null,
        dropped: credit?.dropped ?? false,
        amountCents: payment.commission?.amountTtcCents ?? 0,
      },
    });
    return {
      paymentId: payment.id,
      status: 'refunded' as const,
      creditNote: credit?.creditNote
        ? {
            id: credit.creditNote.id,
            invoiceNumber: credit.creditNote.invoiceNumber,
            amountTtcCents: credit.creditNote.amountTtcCents,
          }
        : null,
      commissionDropped: credit?.dropped ?? false,
    };
  }

  /** `POST /admin/commission-credit-notes/{id}/refunded`. */
  creditNoteRefunded(creditNoteId: string) {
    return this.commissionDebits.markCreditRefunded(creditNoteId);
  }

  /** `GET /admin/urssaf-payments`: the requests waiting for URSSAF. */
  async adminPayments() {
    const payments = await this.prisma.payment.findMany({
      where: { method: 'avance_immediate' },
      include: {
        booking: {
          select: {
            id: true,
            reference: true,
            shoppingFeeCents: true,
            client: { select: { fullName: true, email: true } },
            chefProfile: {
              select: {
                id: true,
                displayName: true,
                sapProfile: { select: { novaCode: true } },
              },
            },
            sessionInvoice: { select: { invoiceNumber: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const uploaded = invoicesUploaded(this.config);
    return payments.map((payment) => {
      const meta = urssafMetadata(payment.metadata);
      const gateway = meta.urssafGateway ?? null;
      return {
        paymentId: payment.id,
        status: payment.status,
        amountCents: payment.amountTtc,
        debitedCents: meta.debitedCents ?? null,
        urssafReference: meta.urssafReference ?? null,
        // Manual mode: left to enter on the intermediary's space while both are null.
        externalReference: meta.externalReference ?? null,
        transmittedAt: meta.transmittedAt ?? null,
        failureReason: payment.failureReason,
        /** The client's debit failed: URSSAF pays anyway; the admin may settle it. */
        unpaid: meta.unpaid ?? null,
        /** The mode the request was made under: `sandbox`/`live` ones go by the API. */
        gateway,
        /** Held until an admin uploads the session invoice (`INVOICING_MODE=upload`). */
        awaitingInvoice:
          uploaded &&
          payment.status === 'pending' &&
          (gateway === 'sandbox' || gateway === 'live') &&
          !meta.urssafReference &&
          !payment.booking.sessionInvoice,
        createdAt: payment.createdAt,
        paidAt: payment.paidAt,
        /**
         * Recettes lot 6: the request on two lines, the prestation and the forfait
         * courses; never the débours. The forfait line is gone when the groceries were
         * not done (the forfait was taken off the prestation).
         */
        lines: urssafLines(payment.amountTtc, payment.booking.shoppingFeeCents),
        reprise:
          meta.urssafStatus === 120
            ? { reason: meta.repriseReason ?? null, at: meta.repriseAt ?? null }
            : null,
        booking: {
          id: payment.booking.id,
          reference: payment.booking.reference,
          clientName: payment.booking.client.fullName ?? payment.booking.client.email,
          chefProfileId: payment.booking.chefProfile.id,
          chefName: payment.booking.chefProfile.displayName,
          // Dossier check only: the request is entered under `sapDeclarationNumber`.
          chefNovaCode: payment.booking.chefProfile.sapProfile?.novaCode ?? null,
        },
        /** The SAS SAP declaration every request is entered under (MajorD 26/11). */
        sapDeclarationNumber: sasIdentity().sapDeclarationNumber,
      };
    });
  }

  /**
   * `POST /admin/urssaf-payments/{id}/transmitted`: the admin entered the request on
   * the intermediary's space. Recorded once, so nobody enters it a second time.
   */
  async markTransmitted(
    adminClerkUserId: string,
    paymentId: string,
    externalReference: string,
    requestId?: string,
  ) {
    this.assertAdminAnswers();
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const payment = await this.pendingRequest(paymentId);
    const meta = urssafMetadata(payment.metadata);
    if (meta.transmittedAt) throw this.alreadyTransmitted();

    const reference = externalReference.trim();
    const transmittedAt = new Date().toISOString();
    // Conditional on the row as read: two admins entering it at once record it once.
    const written = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'pending', updatedAt: payment.updatedAt },
      data: { metadata: { ...meta, externalReference: reference, transmittedAt } },
    });
    if (written.count === 0) throw this.alreadyTransmitted();

    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'urssaf.payment_transmitted',
      subjectType: 'payment',
      subjectId: payment.id,
      requestId,
    });
    this.logger.log({ event: 'urssaf.payment_transmitted', paymentId: payment.id });
    return { paymentId: payment.id, externalReference: reference, transmittedAt };
  }

  /**
   * An admin records URSSAF's answer to a payment request: in its place (simulated), as
   * the intermediary's space shows it (manual), or over the API (sandbox, live: a
   * request left from the manual mode, an unpaid one, one the job cannot settle).
   * A `paid` answer for a request entered by hand, or never acknowledged by the API,
   * needs a reference, given now or at transmission; a refusal does not, since the
   * intermediary may refuse before giving one.
   */
  async recordAdminOutcome(
    adminClerkUserId: string,
    paymentId: string,
    outcome: 'paid' | 'refused',
    reason: string | undefined,
    externalReference: string | undefined,
    requestId?: string,
  ) {
    this.assertAdminAnswers();
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);

    if (!this.urssaf.simulated) {
      const payment = await this.pendingRequest(paymentId);
      const meta = urssafMetadata(payment.metadata);
      // The API gave it an id: nothing to give by hand.
      if (meta.urssafReference)
        return this.answerAsAdmin(admin.id, paymentId, outcome, reason, requestId);
      const given = externalReference?.trim();
      if (outcome === 'paid' && !meta.externalReference && !given) {
        throw new UnprocessableEntityException({
          code: 'URSSAF_REFERENCE_REQUIRED',
          message: 'Give the reference the intermediary gave this request.',
        });
      }
      if (given && !meta.externalReference) {
        await this.prisma.payment.updateMany({
          where: { id: payment.id, status: 'pending' },
          data: {
            metadata: {
              ...meta,
              externalReference: given,
              transmittedAt: meta.transmittedAt ?? new Date().toISOString(),
            },
          },
        });
      }
    }

    return this.answerAsAdmin(admin.id, paymentId, outcome, reason, requestId);
  }

  private async answerAsAdmin(
    adminId: string,
    paymentId: string,
    outcome: 'paid' | 'refused',
    reason: string | undefined,
    requestId?: string,
  ) {
    const result = await this.recordUrssafOutcome(paymentId, outcome, reason);
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminId,
      action: this.urssaf.simulated
        ? 'urssaf.payment_simulated'
        : 'urssaf.payment_recorded',
      subjectType: 'payment',
      subjectId: paymentId,
      metadata: { outcome, mode: this.urssaf.mode },
      requestId,
    });
    this.logger.log({ event: 'urssaf.payment_recorded', paymentId, outcome });
    return result;
  }

  private async pendingRequest(paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, method: 'avance_immediate' },
      select: { id: true, status: true, metadata: true, updatedAt: true },
    });
    if (!payment) {
      throw new NotFoundException('No immediate-advance request with this id.');
    }
    if (payment.status !== 'pending') {
      throw new ConflictException({
        code: 'URSSAF_REQUEST_SETTLED',
        message: `This request is already ${payment.status}.`,
      });
    }
    return payment;
  }

  private alreadyTransmitted() {
    return new ConflictException({
      code: 'URSSAF_ALREADY_TRANSMITTED',
      message: 'This request was already entered on the intermediary’s space.',
    });
  }

  // ── Shared ──

  /**
   * The session started before the client accepted the URSSAF registration (date
   * read from method 020): URSSAF would refuse it. Unknown date: not blocked.
   */
  private async sessionBeforeLink(clientId: string, startsAt: Date): Promise<boolean> {
    const dossier = await this.prisma.urssafClientDossier.findUnique({
      where: { userId: clientId },
      select: { transmissionSince: true },
    });
    const since = dossier?.transmissionSince;
    return !!since && startsAt.getTime() < since.getTime();
  }

  private async ownBooking(clerkUserId: string, bookingId: string) {
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, clientId: client.id },
      include: BOOKING_PAY_INCLUDE,
    });
    if (!booking) throw new NotFoundException('Booking not found.');
    return { booking, client };
  }

  private linkView(link: {
    id: string;
    status: string;
    refusalReason: string | null;
    requestedAt: Date;
    decidedAt: Date | null;
    chefProfile: { id: string; displayName: string };
  }) {
    return {
      id: link.id,
      chefProfileId: link.chefProfile.id,
      chefName: link.chefProfile.displayName,
      status: link.status,
      refusalReason: link.refusalReason,
      requestedAt: link.requestedAt,
      decidedAt: link.decidedAt,
    };
  }

  private async dossierFilled(clientId: string): Promise<boolean> {
    return (
      (await this.prisma.urssafClientDossier.count({ where: { userId: clientId } })) > 0
    );
  }

  private assertEnabled(): void {
    if (!this.urssaf.enabled) {
      throw new ServiceUnavailableException({
        code: 'URSSAF_UNAVAILABLE',
        message: 'The immediate advance is not open yet.',
      });
    }
  }

  private assertAdminAnswers(): void {
    if (!this.urssaf.adminAnswers) {
      throw new ForbiddenException({
        // The code stays for the admin console, which reads it: the advance is off.
        code: 'URSSAF_NOT_MANUAL_OR_SIMULATED',
        message: 'The immediate advance is off on this server: nothing to answer.',
      });
    }
  }
}

/** The URSSAF request's lines: the prestation, then the forfait courses if any. */
export function urssafLines(amountCents: number, shoppingFeeCents: number) {
  const forfait = Math.min(Math.max(0, shoppingFeeCents), amountCents);
  return [
    { label: 'Prestation de batch cooking', amountCents: amountCents - forfait },
    ...(forfait > 0 ? [{ label: 'Forfait courses', amountCents: forfait }] : []),
  ];
}
