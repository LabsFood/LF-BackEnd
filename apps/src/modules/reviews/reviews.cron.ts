import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import { DAY_MS, parisToday } from '../../common/paris-time';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  REVIEW_WINDOW_DAYS,
  REVIEWABLE,
  dueReviewMail,
  reviewLastDay,
  type ReviewMail,
} from './domain/review.rules';
import { ReviewsMailer } from './reviews.mailer';
import { REVIEW_NOTICE } from './reviews.service';

/** One run reads at most this many prestations; the next hour takes the rest. */
const BATCH = 500;

const COLUMN: Record<ReviewMail, 'reviewInviteSentAt' | 'reviewReminderSentAt'> = {
  invite: 'reviewInviteSentAt',
  reminder: 'reviewReminderSentAt',
};

/**
 * Avis clients: every hour, asks the clients of prestations that took place to
 * review them, by e-mail and in their space. The day after (from 10:00, Paris), then
 * on the 30th and last day (from 9:00), as long as there is no review.
 *
 * Safe on several replicas and across restarts: a mail is claimed by an `UPDATE`
 * matching its still-empty timestamp, so it is never sent twice. A send that fails
 * after the claim is logged and not retried: a reminder twice is worse than one missed.
 */
@Injectable()
export class ReviewsCron {
  private readonly logger = new Logger(ReviewsCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly mailer: ReviewsMailer,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'review-requests' })
  @MonitoredCron('review-requests', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async run(now: Date = new Date()): Promise<Record<ReviewMail, number>> {
    const sent: Record<ReviewMail, number> = { invite: 0, reminder: 0 };
    const started = Date.now();
    try {
      // Ended within the window (one day of slack for the Paris calendar).
      const since = new Date(
        parisToday(now).getTime() - (REVIEW_WINDOW_DAYS + 1) * DAY_MS,
      );
      const bookings = await this.prisma.booking.findMany({
        where: {
          status: { in: REVIEWABLE },
          endsAt: { gte: since, lte: now },
          review: null,
          OR: [{ reviewInviteSentAt: null }, { reviewReminderSentAt: null }],
        },
        select: {
          id: true,
          status: true,
          endsAt: true,
          clientId: true,
          reviewInviteSentAt: true,
          reviewReminderSentAt: true,
          client: { select: { email: true, fullName: true } },
          chefProfile: { select: { displayName: true } },
        },
        orderBy: { endsAt: 'asc' },
        take: BATCH,
      });

      for (const booking of bookings) {
        const kind = dueReviewMail(
          {
            status: booking.status,
            endsAt: booking.endsAt,
            hasReview: false,
            inviteSentAt: booking.reviewInviteSentAt,
            reminderSentAt: booking.reviewReminderSentAt,
          },
          now,
        );
        if (!kind) continue;
        const column = COLUMN[kind];
        const claimed = await this.prisma.booking.updateMany({
          where: { id: booking.id, [column]: null, review: null },
          data: { [column]: now },
        });
        if (claimed.count !== 1) continue;
        try {
          await this.notifications.notify(
            booking.clientId,
            kind === 'invite' ? REVIEW_NOTICE.invite : REVIEW_NOTICE.lastDay,
            { type: 'booking', id: booking.id },
          );
          await this.mailer.ask(kind, {
            bookingId: booking.id,
            client: booking.client,
            chefName: booking.chefProfile.displayName,
            prestationDay: booking.endsAt,
            lastDay: reviewLastDay(booking.endsAt),
          });
          sent[kind] += 1;
          this.logger.log({ event: 'review.requested', kind, bookingId: booking.id });
        } catch (error) {
          jobFailed(error);
          this.logger.error(
            { event: 'review.request_failed', kind, bookingId: booking.id },
            stackOf(error),
          );
        }
      }
      this.logger.log({
        event: 'job.review_requests',
        read: bookings.length,
        ...sent,
        ms: Date.now() - started,
      });
      return sent;
    } catch (error) {
      this.logger.error({ event: 'job.review_requests_failed' }, stackOf(error));
      throw error;
    }
  }
}
