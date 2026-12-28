import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { shortName } from '../messaging/domain/messaging.rules';
import { bookingNotice, eveWindow } from './domain/push.rules';
import { PushService } from './push.service';

const CONFIRMED_TTL_S = 24 * 3600;
/** A reminder that arrives after the session has started is worth nothing. */
const EVE_TTL_S = 10 * 3600;

/**
 * « Session confirmée » and the reminder of the evening before, on the phone.
 *
 * A session is confirmed in several places (payment, accepted offer, accepted proposal,
 * request accepted by the batch cooker): reading the status here covers them all.
 *
 * Safe on several replicas: each `UPDATE … RETURNING` claims its sessions, so one is
 * never announced twice. A session moved to another day is reminded again for that day.
 */
@Injectable()
export class BookingPushCron {
  private readonly logger = new Logger(BookingPushCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'booking-push' })
  async run(now: Date = new Date()): Promise<void> {
    if (!this.push.enabled) return;
    try {
      const confirmed = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE "bookings" SET "confirmed_push_at" = ${now}
        WHERE "status" = 'confirmed' AND "confirmed_push_at" IS NULL AND "starts_at" > ${now}
        RETURNING "id"
      `;
      await this.tell('confirmed', confirmed);

      const eve = eveWindow(now);
      if (!eve) return;
      const tomorrow = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE "bookings" SET "eve_push_at" = ${now}
        WHERE "status" IN ('confirmed', 'shopping')
          AND "starts_at" >= ${eve.from} AND "starts_at" < ${eve.to}
          AND ("eve_push_at" IS NULL OR "eve_push_at" < ${now}::timestamptz - interval '20 hours')
        RETURNING "id"
      `;
      await this.tell('eve', tomorrow);
    } catch (error) {
      this.logger.error({ event: 'push.job_failed' }, stackOf(error));
    }
  }

  private async tell(kind: 'confirmed' | 'eve', claimed: { id: string }[]) {
    if (!claimed.length) return;
    const bookings = await this.prisma.booking.findMany({
      where: { id: { in: claimed.map((b) => b.id) } },
      select: {
        id: true,
        startsAt: true,
        clientId: true,
        client: { select: { fullName: true } },
        chefProfile: { select: { userId: true, displayName: true } },
      },
    });
    const ttl = kind === 'confirmed' ? CONFIRMED_TTL_S : EVE_TTL_S;
    for (const b of bookings) {
      const chefName = b.chefProfile.displayName ?? '';
      const clientName = b.client.fullName ? shortName(b.client.fullName) : '';
      await Promise.all([
        this.push.send(
          b.clientId,
          'bookings',
          bookingNotice(kind, 'client', { ...b, otherName: chefName }),
          ttl,
        ),
        this.push.send(
          b.chefProfile.userId,
          'bookings',
          bookingNotice(kind, 'chef', { ...b, otherName: clientName }),
          ttl,
        ),
      ]);
    }
    this.logger.log({ event: 'push.bookings', kind, count: bookings.length });
  }
}
