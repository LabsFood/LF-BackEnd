import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { GroceryRun } from '../../generated/prisma/client';
import { BrevoService } from '../../integrations/brevo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { BookingAlertsService } from '../bookings/booking-alerts.service';
import { BookingCodesService } from '../codes/booking-codes.service';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { COVERING_PAYMENT } from '../payments/payment-settlement';
import { groceriesInForce } from '../platform-settings/groceries';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { groceryNoticeSent } from './domain/groceries.errors';
import {
  cancelIsLate,
  cancelRefusal,
  deadlineOutcome,
  noticeRefusal,
  RunStatus,
} from './domain/groceries.rules';
import { GroceriesAccessService } from './groceries-access.service';
import { GroceryHoldsService } from './grocery-holds.service';
import { BOOKING_SELECT, BookingRow } from './groceries.shared';

const euros = (cents: number) =>
  `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const parisDayTime = (date: Date) =>
  date.toLocaleString('fr-FR', {
    timeZone: 'Europe/Paris',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
/**
 * The batch cooker's message before shopping, the client's answer or silence, and the
 * groceries that are called off.
 */
@Injectable()
export class GroceryNoticeService {
  private readonly logger = new Logger(GroceryNoticeService.name);
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly brevo: BrevoService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly alerts: BookingAlertsService,
    private readonly codes: BookingCodesService,
    private readonly groceries: GroceriesAccessService,
    private readonly holds: GroceryHoldsService,
  ) {
    this.siteUrl = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://labsfood.fr')
      .replace(/\/$/, '');
  }

  /** `POST /chef-missions/{id}/groceries/notice`: the message before the groceries. */
  async sendNotice(
    clerkUserId: string,
    bookingId: string,
    input: { shoppingAt: Date; cancelDeadline: Date },
  ) {
    const { booking, role } = await this.groceries.as('chef', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const settings = await groceriesInForce(this.prisma);
    const now = new Date();
    const refusal = noticeRefusal({
      status: run.status as RunStatus,
      now,
      startsAt: booking.startsAt,
      rules: this.groceries.rulesOf(run),
      shoppingAt: input.shoppingAt,
      cancelDeadline: input.cancelDeadline,
      minNoticeMinutes: settings.minCancelNoticeMinutes,
    });
    if (refusal) throw refusal;
    const claimed = await this.prisma.groceryRun.updateMany({
      where: { id: run.id, status: 'hold_placed' },
      data: {
        status: 'notice_sent',
        noticeSentAt: now,
        shoppingAt: input.shoppingAt,
        cancelDeadline: input.cancelDeadline,
      },
    });
    if (claimed.count !== 1) throw groceryNoticeSent();

    // Two channels: the bell, and the e-mail whose delivery Brevo confirms by webhook.
    const notification = await this.groceries.tell(
      booking.clientId,
      'groceries.notice',
      booking.id,
    );
    const sent = await this.brevo.sendTemplate({
      templateId: this.brevo.templates.groceriesNotice,
      to: { email: booking.client.email, name: booking.client.fullName ?? undefined },
      label: 'groceries-notice',
      params: {
        firstName: booking.client.fullName?.split(' ')[0] ?? '',
        chefName: booking.chefProfile.displayName,
        shoppingDay: parisDayTime(input.shoppingAt),
        deadline: parisDayTime(input.cancelDeadline),
        budget: euros(run.budgetCents),
        bookingUrl: `${this.siteUrl}/espace-client/commandes/${booking.id}`,
      },
    });
    await this.prisma.groceryRun.update({
      where: { id: run.id },
      data: {
        noticeNotificationId: notification?.id ?? null,
        emailMessageId: sent.messageId ?? null,
        emailLastEvent: sent.sent ? 'sent' : 'not_sent',
      },
    });
    await this.audit.record({
      actorType: 'chef',
      actorUserId: booking.chefProfile.userId,
      action: 'groceries.notice_sent',
      subjectType: 'grocery_run',
      subjectId: run.id,
      metadata: {
        shoppingAt: input.shoppingAt.toISOString(),
        cancelDeadline: input.cancelDeadline.toISOString(),
        emailSent: sent.sent,
        messageId: sent.messageId ?? null,
        notificationId: notification?.id ?? null,
      },
    });
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /** `POST /me/bookings/{id}/groceries/confirm`: the client's click. */
  async confirm(clerkUserId: string, bookingId: string) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const confirmed = await this.prisma.groceryRun.updateMany({
      where: { id: run.id, status: { in: ['notice_sent', 'awaiting_client'] } },
      data: { status: 'confirmed', confirmedAt: new Date(), confirmedBy: 'client' },
    });
    if (confirmed.count !== 1) {
      throw new ConflictException({
        code: 'GROCERY_NOTHING_TO_CONFIRM',
        message: 'There is no message before the groceries to confirm.',
      });
    }
    await this.groceries.tell(
      booking.chefProfile.userId,
      'groceries.confirmed',
      booking.id,
    );
    await this.audit.record({
      actorType: 'client',
      actorUserId: booking.clientId,
      action: 'groceries.confirmed',
      subjectType: 'grocery_run',
      subjectId: run.id,
    });
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /**
   * `POST /me/bookings/{id}/groceries/cancel`: until the groceries are done. Before
   * the lock the mandate is revoked for free; after it the prestation is kept and the
   * client buys the final list themselves: nothing to refund (art. 8). Either way the
   * hold is released and the list becomes the client's.
   */
  async cancel(clerkUserId: string, bookingId: string, reason?: string) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const refusal = cancelRefusal(run.status as RunStatus);
    if (refusal) throw refusal;
    await this.cancelRun(run, booking, 'client', reason?.trim() || null, new Date());
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  private async cancelRun(
    run: GroceryRun,
    booking: BookingRow,
    by: 'client' | 'system' | 'admin',
    reason: string | null,
    now: Date,
  ) {
    const late = cancelIsLate(now, booking.startsAt, this.groceries.rulesOf(run));
    const claimed = await this.prisma.groceryRun.updateMany({
      where: {
        id: run.id,
        status: { notIn: ['cancelled', 'receipts_submitted', 'captured', 'settled'] },
      },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: by,
        cancelReason: reason,
      },
    });
    if (claimed.count !== 1) return;
    await this.holds.releaseHold(run);
    const waived = await this.waiveForfaitIfUnpaid(booking);
    await this.prisma.$transaction([
      this.prisma.booking.update({
        where: { id: booking.id },
        // The list is the client's from now on: the chef's shopping reminders stop.
        data: { shoppingByClient: true },
      }),
      this.prisma.groceryRun.update({
        where: { id: run.id },
        data: { forfaitWaivedCents: waived },
      }),
    ]);
    // Bell, email and a line in their thread: the bell alone was missed (MajorD 06/12).
    await this.alerts
      .alert('chef', 'groceries.cancelled', booking.id, { by })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'groceries.cancel_alert_failed', bookingId: booking.id },
          stackOf(error),
        ),
      );
    if (by !== 'client')
      await this.alerts
        .alert('client', 'groceries.cancelled', booking.id, { by })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'groceries.cancel_alert_failed', bookingId: booking.id },
            stackOf(error),
          ),
        );
    await this.audit.record({
      actorType: by === 'system' ? 'system' : by,
      actorUserId: by === 'client' ? booking.clientId : null,
      action: 'groceries.cancelled',
      subjectType: 'grocery_run',
      subjectId: run.id,
      metadata: { late, by, forfaitWaivedCents: waived },
    });
  }

  /**
   * The groceries will not be done: the forfait courses leaves a prestation not yet
   * paid (it is never on the URSSAF request then). Already paid, it stays: nothing is
   * refunded (art. 8).
   */
  private async waiveForfaitIfUnpaid(booking: BookingRow): Promise<number> {
    if (booking.shoppingFeeCents <= 0) return 0;
    const paid = await this.prisma.payment.count({
      where: {
        bookingId: booking.id,
        purpose: 'service',
        OR: [
          ...COVERING_PAYMENT.OR,
          { status: 'pending', method: { in: ['cesu', 'avance_immediate'] } },
        ],
      },
    });
    if (paid > 0) return 0;
    const fee = booking.shoppingFeeCents;
    const amountTtc = Math.max(0, (booking.amountTtc ?? booking.priceCents) - fee);
    await this.prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: booking.id },
        data: {
          shoppingFeeCents: 0,
          amountTtc,
          amountAfterTax: afterTaxCredit(amountTtc),
          priceCents: Math.max(0, booking.priceCents - fee),
        },
      });
      // The reduction and the gift card follow the new total.
      await this.codes.onRepriced(tx, booking.id);
    });
    return fee;
  }

  /**
   * Brevo's transactional webhook (`delivered`, bounces): the proof of delivery of the
   * message before the groceries, the condition for the silence to confirm.
   */
  async handleBrevoEvent(payload: {
    event?: string;
    'message-id'?: string;
    date?: string;
    ts_event?: number;
  }) {
    const messageId = payload['message-id'];
    if (!messageId || !payload.event) return { matched: false };
    const at = payload.ts_event
      ? new Date(payload.ts_event * 1000)
      : payload.date
        ? new Date(payload.date)
        : new Date();
    const when = Number.isNaN(at.getTime()) ? new Date() : at;
    const event = payload.event.toLowerCase();
    const bounced = [
      'hard_bounce',
      'soft_bounce',
      'blocked',
      'invalid_email',
      'error',
      'spam',
    ].includes(event);
    const { count } = await this.prisma.groceryRun.updateMany({
      where: { emailMessageId: messageId },
      data: {
        emailLastEvent: event.slice(0, 32),
        ...(event === 'delivered' ? { emailDeliveredAt: when } : {}),
        ...(bounced ? { emailBouncedAt: when } : {}),
      },
    });
    if (count) this.logger.log({ event: 'groceries.email_event', kind: event });
    return { matched: count > 0 };
  }

  /** The cancel deadline passed: the click, or the silence, or « en attente du client ». */
  async handleDeadlines(now: Date) {
    const settings = await groceriesInForce(this.prisma);
    return eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: 'notice_sent',
            cancelDeadline: { lte: now },
            deadlineHandledAt: null,
          },
          include: { booking: { select: BOOKING_SELECT } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        const outcome = deadlineOutcome({
          status: run.status as RunStatus,
          cancelDeadline: run.cancelDeadline,
          emailDeliveredAt: run.emailDeliveredAt,
          emailBouncedAt: run.emailBouncedAt,
          silenceConfirms: settings.silenceConfirms,
          now,
        });
        if (!outcome) return false;
        const claimed = await this.prisma.groceryRun.updateMany({
          where: { id: run.id, status: 'notice_sent', deadlineHandledAt: null },
          data: {
            deadlineHandledAt: now,
            status: outcome,
            ...(outcome === 'confirmed'
              ? { confirmedAt: now, confirmedBy: 'silence' }
              : {}),
          },
        });
        if (claimed.count !== 1) return false;
        if (outcome === 'confirmed') {
          await this.groceries.tell(
            run.booking.chefProfile.userId,
            'groceries.confirmed',
            run.bookingId,
          );
        } else {
          await this.groceries.tell(
            run.booking.chefProfile.userId,
            'groceries.awaiting_client',
            run.bookingId,
          );
          await this.groceries.tell(
            run.booking.clientId,
            'groceries.confirm_needed',
            run.bookingId,
          );
        }
        return true;
      },
      this.groceries.failed('deadline'),
    );
  }

  /**
   * A refused hold never fixed by the shopping deadline (noon the day before): a late
   * refusal, the client shops. And a cancelled prestation releases its hold.
   */
  async closeStaleRuns(now: Date) {
    const late = await eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: { in: ['hold_failed', 'card_saved', 'awaiting_card'] },
          },
          include: { booking: { select: BOOKING_SELECT } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        if (now < shoppingDeadline(run.booking)) return false;
        await this.cancelRun(
          run,
          run.booking,
          'system',
          'No hold on the card by the shopping deadline.',
          now,
        );
        return true;
      },
      this.groceries.failed('close'),
    );
    const orphans = await eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            receiptsSubmittedAt: null,
            status: { notIn: ['cancelled', 'captured', 'settled'] },
            booking: { status: 'cancelled' },
          },
          include: { booking: { select: BOOKING_SELECT } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        await this.cancelRun(
          run,
          run.booking,
          'system',
          'The prestation was cancelled.',
          now,
        );
        return true;
      },
      this.groceries.failed('close'),
    );
    return late + orphans;
  }
}
