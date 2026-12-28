import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { AuditService } from '../../common/audit/audit.service';
import { jobFailed } from '../../common/jobs/monitored-cron';
import { stackOf } from '../../common/logging/app-logger';
import type {
  BookingStatus,
  CancellationChargeStatus,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TeamAlertsService } from '../notifications/team-alerts.service';
import { CancellationFeesService } from '../payments/cancellation-fees.service';
import { serviceVatRateBps } from '../payments/payouts/service-vat';
import { UsersService } from '../users/users.service';
import {
  CancellingSide,
  LATE_CANCEL_FULL_MS,
  LATE_CANCEL_LOCK_MS,
  LateCancellationTerms,
  lateCancellationTerms,
} from './domain/late-cancellation.rules';
import { withdrawalFor } from './domain/withdrawal.rules';

const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const DEADLINE = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'Europe/Paris',
});

/** What the terms need of a booking. */
export interface CancellableBooking {
  id: string;
  status: BookingStatus;
  startsAt: Date;
  amountTtc: number | null;
  priceCents: number;
  concludedAt: Date | null;
  withdrawnAt: Date | null;
  earlyExecutionRequestedAt: Date | null;
  cardBrand?: string | null;
  cardLast4?: string | null;
  stripePaymentMethodId?: string | null;
}

const BOOKING_SELECT = {
  id: true,
  status: true,
  startsAt: true,
  amountTtc: true,
  priceCents: true,
  concludedAt: true,
  withdrawnAt: true,
  earlyExecutionRequestedAt: true,
  cardBrand: true,
  cardLast4: true,
  stripePaymentMethodId: true,
} satisfies Prisma.BookingSelect;

export const CANCELLATION_CHARGE_VIEW = {
  id: true,
  status: true,
  shareBps: true,
  baseCents: true,
  amountTtcCents: true,
  vatRateBps: true,
  amountHtCents: true,
  amountVatCents: true,
  cancelledAt: true,
  waivedAt: true,
  waivedReason: true,
  claimedReason: true,
  holdUntil: true,
} satisfies Prisma.BookingCancellationChargeSelect;

type ChargeRow = Prisma.BookingCancellationChargeGetPayload<{
  select: typeof CANCELLATION_CHARGE_VIEW;
}>;

/** What a cancellation costs the client, as the screens show it before the click. */
export interface CancellationTermsView {
  /** Whether cancelling now costs a fee. */
  charge: boolean;
  /** Why nothing is owed, when nothing is. */
  reason: string | null;
  shareBps: number;
  amountTtcCents: number;
  vatRateBps: number | null;
  amountHtCents: number;
  amountVatCents: number;
  /** When the lock starts (half) and when the whole price is due. */
  halfFrom: string;
  fullFrom: string;
  /** The card the fee is charged on, when one was saved at booking. */
  card: { brand: string | null; last4: string | null } | null;
}

/** The fee as each side reads it; the waiver's reason is for the admins only. */
export const toCancellationChargeView = (
  row: ChargeRow,
  audience: 'client' | 'chef' | 'admin',
) => ({
  id: row.id,
  status: row.status,
  shareBps: row.shareBps,
  baseCents: row.baseCents,
  amountTtcCents: row.amountTtcCents,
  vatRateBps: row.vatRateBps,
  amountHtCents: row.amountHtCents,
  amountVatCents: row.amountVatCents,
  cancelledAt: row.cancelledAt.toISOString(),
  waivedAt: row.waivedAt?.toISOString() ?? null,
  /** Not charged before then: the client gave a serious reason (art. 16.5). */
  holdUntil: row.status === 'due' ? (row.holdUntil?.toISOString() ?? null) : null,
  ...(audience !== 'chef' && { claimedReason: row.claimedReason }),
  ...(audience === 'admin' && { waivedReason: row.waivedReason }),
});

/** CGV art. 16.5: five days to justify a serious reason. */
export const PROOF_DELAY_MS = 5 * 24 * 3_600_000;

const notFound = () =>
  new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });

const chargeNotFound = () =>
  new NotFoundException({
    code: 'CANCELLATION_CHARGE_NOT_FOUND',
    message: 'No such cancellation fee.',
  });

/**
 * Late cancellation fees (CGV art. 16, MajorD 16/12 and 17/12). The terms are read
 * before the click and checked again when the booking is cancelled
 * (`BookingsService.update`), which writes the fee in the same transaction. Then it
 * is charged on the saved card, best-effort; else the client pays it from their
 * screen. A batch cooker who cancels owes nothing.
 */
@Injectable()
export class BookingCancellationsService {
  private readonly logger = new Logger(BookingCancellationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly fees: CancellationFeesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly team: TeamAlertsService,
  ) {}

  /** The pure terms for a booking already read. */
  termsOf(
    booking: CancellableBooking,
    by: CancellingSide,
    now: Date,
  ): LateCancellationTerms {
    const withdrawal = withdrawalFor(
      {
        status: booking.status,
        concludedAt: booking.concludedAt,
        withdrawnAt: booking.withdrawnAt,
        earlyExecutionRequestedAt: booking.earlyExecutionRequestedAt,
        amountTtc: booking.amountTtc,
        priceCents: booking.priceCents,
      },
      0,
      now,
    );
    return lateCancellationTerms(
      {
        status: booking.status,
        startsAt: booking.startsAt,
        priceTtcCents: booking.amountTtc ?? booking.priceCents,
        vatRateBps: serviceVatRateBps(),
        withdrawalOpen: withdrawal.refusal === null,
      },
      by,
      now,
    );
  }

  /** `GET /me/bookings/:id/cancellation-terms`. */
  async terms(clerkUserId: string, bookingId: string): Promise<CancellationTermsView> {
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    return this.termsWhere({ id: bookingId, clientId: client.id });
  }

  /** `GET /admin/bookings/:id/cancellation-terms`: before cancelling for the client. */
  termsForAdmin(bookingId: string): Promise<CancellationTermsView> {
    return this.termsWhere({ id: bookingId });
  }

  /**
   * Refuses a late cancellation the client has not seen the cost of: the screen sends
   * back the amount it showed. Free cancellations need nothing.
   */
  assertAcknowledged(
    booking: CancellableBooking,
    terms: LateCancellationTerms,
    acknowledgedCents: number | undefined,
  ): void {
    if (!terms.charge || acknowledgedCents === terms.amountTtcCents) return;
    throw new ConflictException({
      code: 'CANCELLATION_FEE_NOT_ACKNOWLEDGED',
      message: 'Cancelling now costs a late cancellation fee: confirm its amount.',
      terms: this.view(booking, terms),
    });
  }

  /** Written in the transaction that cancels the booking. */
  async record(
    tx: Prisma.TransactionClient,
    bookingId: string,
    terms: LateCancellationTerms,
    userId: string,
    now: Date,
    reasons: { waivedReason?: string; claimedReason?: string } = {},
  ): Promise<string | null> {
    if (!terms.charge) return null;
    const waivedReason = reasons.waivedReason;
    const claimed = waivedReason ? undefined : reasons.claimedReason?.trim();
    // A serious and legitimate reason the team accepted at once (art. 16.5): the fee
    // is kept as waived, for the record, and never charged.
    const reason = waivedReason?.trim();
    const row = await tx.bookingCancellationCharge.create({
      data: {
        ...(reason && {
          status: 'waived' as const,
          waivedAt: now,
          waivedByUserId: userId,
          waivedReason: reason.slice(0, 500),
        }),
        // The client says they have a serious reason (art. 16.5, MajorD 17/12):
        // nothing is charged for 5 days, while they send their proof.
        ...(claimed && {
          claimedReason: claimed.slice(0, 500),
          holdUntil: new Date(now.getTime() + PROOF_DELAY_MS),
        }),
        bookingId,
        shareBps: terms.shareBps,
        baseCents: terms.baseCents,
        amountTtcCents: terms.amountTtcCents,
        vatRateBps: terms.vatRateBps,
        amountHtCents: terms.amountHtCents,
        amountVatCents: terms.amountVatCents,
        cancelledAt: now,
        cancelledByUserId: userId,
      },
      select: { id: true },
    });
    if (reason) {
      await this.audit.record({
        actorType: 'admin',
        actorUserId: userId,
        action: 'cancellation_charge.waived',
        subjectType: 'booking',
        subjectId: bookingId,
        metadata: { chargeId: row.id, refunded: false, atCancellation: true },
      });
      return null;
    }
    return row.id;
  }

  /**
   * After the cancellation is committed: the fee goes on the saved card, and the
   * client is told in the bell when it could not. Never throws: the booking is
   * cancelled whatever happens to the money, which stays visible as owed.
   */
  async afterCancel(chargeId: string): Promise<void> {
    try {
      const charge = await this.prisma.bookingCancellationCharge.findUniqueOrThrow({
        where: { id: chargeId },
        select: {
          amountTtcCents: true,
          shareBps: true,
          holdUntil: true,
          booking: { select: { id: true, clientId: true, reference: true } },
        },
      });
      this.logger.log({
        event: 'booking.late_cancellation',
        bookingId: charge.booking.id,
        shareBps: charge.shareBps,
        amountTtcCents: charge.amountTtcCents,
        held: Boolean(charge.holdUntil),
      });
      if (charge.holdUntil) {
        // A serious reason given: the client sends the proof, the team decides.
        await this.audit.record({
          actorType: 'client',
          actorUserId: charge.booking.clientId,
          action: 'cancellation_charge.reason_claimed',
          subjectType: 'booking',
          subjectId: charge.booking.id,
          metadata: { chargeId, holdUntil: charge.holdUntil.toISOString() },
        });
        await this.notifications.notify(
          charge.booking.clientId,
          'booking.cancellation_fee_on_hold',
          { type: 'booking', id: charge.booking.id },
        );
        await this.team.send({
          label: 'cancellation-fee-held',
          title: 'Annulation pour motif grave à examiner',
          message:
            `Le client a annulé à moins de 48 h en invoquant un motif grave. ` +
            `Sans décision de votre part avant le ${DEADLINE.format(charge.holdUntil)}, ` +
            `les frais de ${EUR.format(charge.amountTtcCents / 100)} TTC seront prélevés sur sa carte.`,
          note: 'Le motif est affiché sur la fiche de la réservation.',
          reference: charge.booking.reference,
          path: `/reservations/${charge.booking.id}`,
        });
        return;
      }
      await this.charge(chargeId, charge.booking);
    } catch (error) {
      this.logger.error(
        { event: 'booking.late_cancellation_failed', chargeId },
        stackOf(error),
      );
    }
  }

  /**
   * Hourly: a fee held for a proof that never came is charged once the 5 days are
   * over (art. 16.5). `chargeSavedCard` claims the fee, so two runs never charge it
   * twice; `hold_until` is cleared after, so a run that stops half-way is taken again.
   * A waived fee is no longer `due` and is left alone. Charges Stripe never answered
   * are looked up first.
   */
  @Cron(CronExpression.EVERY_HOUR, { name: 'cancellation-fees-hold' })
  async chargeHeld(now: Date = new Date()): Promise<number> {
    const started = Date.now();
    let charged = 0;
    try {
      for (const chargeId of await this.fees.recover(now)) {
        const { booking } = await this.prisma.bookingCancellationCharge.findUniqueOrThrow(
          {
            where: { id: chargeId },
            select: { booking: { select: { id: true, clientId: true } } },
          },
        );
        await this.tellFeeDue(booking);
      }
      const due = await this.prisma.bookingCancellationCharge.findMany({
        where: { status: 'due', holdUntil: { lte: now } },
        select: { id: true, booking: { select: { id: true, clientId: true } } },
        take: 100,
      });
      for (const row of due) {
        await this.charge(row.id, row.booking, true);
        charged += 1;
      }
      this.logger.log({
        event: 'job.cancellation_fees_released',
        charged,
        ms: Date.now() - started,
      });
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.cancellation_fees_failed' }, stackOf(error));
    }
    return charged;
  }

  /** The saved card; the client is told in the bell when it could not be charged. */
  private async charge(
    chargeId: string,
    booking: { id: string; clientId: string },
    held = false,
  ): Promise<void> {
    try {
      const outcome = await this.fees.chargeSavedCard(chargeId);
      // Another run has it, or Stripe has not answered: nothing to tell yet.
      const toPay = outcome === 'no_card' || outcome === 'refused';
      if (held && outcome !== 'busy') {
        const { count } = await this.prisma.bookingCancellationCharge.updateMany({
          where: { id: chargeId, holdUntil: { not: null } },
          data: { holdUntil: null },
        });
        if (count === 0) return;
      }
      if (toPay) await this.tellFeeDue(booking);
    } catch (error) {
      this.logger.error(
        { event: 'booking.late_cancellation_failed', chargeId },
        stackOf(error),
      );
    }
  }

  private async tellFeeDue(booking: { id: string; clientId: string }) {
    await this.notifications.notify(booking.clientId, 'booking.cancellation_fee_due', {
      type: 'booking',
      id: booking.id,
    });
  }

  /** `POST /me/bookings/:id/cancellation-fee/checkout`. */
  async checkout(
    clerkUserId: string,
    bookingId: string,
    urls: { successUrl: string; cancelUrl: string },
  ) {
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    return this.fees.checkout(client.id, bookingId, urls);
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  /** `GET /admin/cancellation-charges`: the open ones first, oldest first. */
  async list(filter: { status?: CancellationChargeStatus }) {
    const rows = await this.prisma.bookingCancellationCharge.findMany({
      where: { status: filter.status },
      orderBy: [{ status: 'asc' }, { cancelledAt: 'asc' }],
      select: {
        ...CANCELLATION_CHARGE_VIEW,
        booking: {
          select: {
            id: true,
            reference: true,
            startsAt: true,
            client: { select: { id: true, fullName: true, email: true } },
            chefProfile: { select: { id: true, displayName: true } },
          },
        },
      },
    });
    return rows.map(({ booking, ...row }) => ({
      ...toCancellationChargeView(row, 'admin'),
      booking: {
        id: booking.id,
        reference: booking.reference,
        startsAt: booking.startsAt.toISOString(),
        client: booking.client,
        chef: booking.chefProfile,
      },
    }));
  }

  /**
   * Not due after all: force majeure or a serious event justified within 5 days
   * (art. 16.5, 20). A fee already paid is refunded in full.
   */
  async waive(adminClerkId: string, chargeId: string, reason: string) {
    const admin = await this.users.ensurePersistedFromClerk(adminClerkId);
    const charge = await this.prisma.bookingCancellationCharge.findUnique({
      where: { id: chargeId },
      select: { id: true, status: true, paymentId: true, bookingId: true },
    });
    if (!charge) throw chargeNotFound();
    if (charge.status === 'waived') return this.adminView(chargeId);
    // A page the client left open must not take a fee nobody owes any more.
    const underWay =
      charge.status === 'processing' ||
      (charge.status !== 'paid' &&
        (await this.fees.closeOpenPages(charge.bookingId)) === 'paid');
    if (underWay) {
      throw new ConflictException({
        code: 'CANCELLATION_CHARGE_PROCESSING',
        message: 'A card payment of this fee is under way: wait for its answer.',
      });
    }
    if (charge.status === 'paid' && charge.paymentId) {
      await this.fees.refund(charge.paymentId, reason);
    }
    await this.prisma.bookingCancellationCharge.update({
      where: { id: chargeId },
      data: {
        status: 'waived',
        waivedAt: new Date(),
        waivedByUserId: admin.id,
        waivedReason: reason.trim().slice(0, 500),
      },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'cancellation_charge.waived',
      subjectType: 'booking',
      subjectId: charge.bookingId,
      metadata: { chargeId, refunded: charge.status === 'paid' },
    });
    return this.adminView(chargeId);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async termsWhere(where: Prisma.BookingWhereInput) {
    const booking = await this.prisma.booking.findFirst({
      where,
      select: BOOKING_SELECT,
    });
    if (!booking) throw notFound();
    return this.view(booking, this.termsOf(booking, 'client', new Date()));
  }

  private async adminView(chargeId: string) {
    const row = await this.prisma.bookingCancellationCharge.findUniqueOrThrow({
      where: { id: chargeId },
      select: CANCELLATION_CHARGE_VIEW,
    });
    return toCancellationChargeView(row, 'admin');
  }

  private view(
    booking: CancellableBooking,
    terms: LateCancellationTerms,
  ): CancellationTermsView {
    const start = booking.startsAt.getTime();
    const card = booking.stripePaymentMethodId
      ? { brand: booking.cardBrand ?? null, last4: booking.cardLast4 ?? null }
      : null;
    const window = {
      halfFrom: new Date(start - LATE_CANCEL_LOCK_MS).toISOString(),
      fullFrom: new Date(start - LATE_CANCEL_FULL_MS).toISOString(),
    };
    if (!terms.charge) {
      return {
        charge: false,
        reason: terms.reason,
        shareBps: 0,
        amountTtcCents: 0,
        vatRateBps: null,
        amountHtCents: 0,
        amountVatCents: 0,
        ...window,
        card,
      };
    }
    return {
      charge: true,
      reason: null,
      shareBps: terms.shareBps,
      amountTtcCents: terms.amountTtcCents,
      vatRateBps: terms.vatRateBps,
      amountHtCents: terms.amountHtCents,
      amountVatCents: terms.amountVatCents,
      ...window,
      card,
    };
  }
}
