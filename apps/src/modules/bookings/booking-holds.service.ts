import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BookingsMailer } from './bookings.mailer';
import { BookingChangesService } from './booking-changes.service';
import { BookingProposalsService } from './booking-proposals.service';
import { HOLD_MS, REMIND_AFTER_MS, MONEY_IN } from './bookings.shared';

const UNPAID_HOLD = {
  status: 'pending',
  // A CGV V1 request waits for the batch cooker, not for a payment.
  paymentMethod: null,
  // A batch cooker's proposal waits for the client's answer, not for a payment.
  proposalAcceptBy: null,
  payments: { none: MONEY_IN },
} satisfies Prisma.BookingWhereInput;

/**
 * The 72 h hold of an unpaid booking: the reminder, then the slot given back.
 */
@Injectable()
export class BookingHoldsService {
  private readonly logger = new Logger(BookingHoldsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: BookingsMailer,
    private readonly changes: BookingChangesService,
    private readonly proposals: BookingProposalsService,
  ) {}

  /**
   * An unpaid `pending` booking holds the batch cooker's slot 72 h. At 48 h both
   * sides are reminded, once; at 72 h it is cancelled, the slot freed and both told. Safe on
   * several replicas: the reminder is claimed through `holdReminderSentAt`, the
   * cancellation only touches a booking still unpaid and `pending`.
   */
  @Cron(CronExpression.EVERY_HOUR, { name: 'bookings-unpaid-hold' })
  @MonitoredCron('bookings-unpaid-hold', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async expireUnpaid(
    now: Date = new Date(),
  ): Promise<{ reminded: number; expired: number }> {
    const started = Date.now();
    try {
      const expireBefore = new Date(now.getTime() - HOLD_MS);
      const due = await this.prisma.booking.findMany({
        where: {
          ...UNPAID_HOLD,
          holdReminderSentAt: null,
          createdAt: { lte: new Date(now.getTime() - REMIND_AFTER_MS), gt: expireBefore },
        },
        select: {
          id: true,
          reference: true,
          startsAt: true,
          createdAt: true,
          amountTtc: true,
          priceCents: true,
          client: { select: { email: true, fullName: true } },
          chefProfile: {
            select: {
              displayName: true,
              user: { select: { email: true, fullName: true } },
            },
          },
        },
      });
      let reminded = 0;
      for (const booking of due) {
        const claimed = await this.prisma.booking.updateMany({
          where: { id: booking.id, holdReminderSentAt: null },
          data: { holdReminderSentAt: now },
        });
        if (claimed.count !== 1) continue;
        reminded += 1;
        this.logger.log({ event: 'booking.hold_reminded', bookingId: booking.id });
        await this.mailer.holdReminder({
          reference: booking.reference,
          startsAt: booking.startsAt,
          freedAt: new Date(booking.createdAt.getTime() + HOLD_MS),
          amountTtcCents: booking.amountTtc ?? booking.priceCents,
          client: booking.client,
          chef: {
            ...booking.chefProfile.user,
            displayName: booking.chefProfile.displayName,
          },
        });
      }

      const stale = await this.prisma.booking.findMany({
        where: { ...UNPAID_HOLD, createdAt: { lte: expireBefore } },
        select: { id: true },
      });
      let expired = 0;
      for (const { id } of stale) {
        const done = await this.prisma.booking.updateMany({
          where: { id, ...UNPAID_HOLD },
          data: { status: 'cancelled' },
        });
        if (done.count !== 1) continue;
        expired += 1;
        this.logger.log({ event: 'booking.expired', bookingId: id });
        await this.audit.record({
          actorType: 'system',
          action: 'booking.expired',
          subjectType: 'booking',
          subjectId: id,
          metadata: { reason: 'unpaid 72 h after booking' },
        });
        await this.changes.alertCancelled('admin', id, { by: 'system', unpaid: true });
      }

      const proposals = await this.proposals.expireProposals(now);

      this.logger.log({
        event: 'job.unpaid_holds',
        reminded,
        expired,
        proposals,
        ms: Date.now() - started,
      });
      return { reminded, expired };
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.unpaid_holds_failed' }, stackOf(error));
      return { reminded: 0, expired: 0 };
    }
  }
}
