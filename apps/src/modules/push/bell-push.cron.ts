import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { bellNotice, teamBellNotice } from './domain/bell-notices';
import type { PushNotice } from './domain/push.rules';
import { PushService } from './push.service';

/** Older news is not worth ringing for: the API was down, or the keys have just been set. */
const FRESH_MS = 3_600_000;

interface Claimed {
  userId: string;
  type: string;
  subjectType: string;
  subjectId: string;
  readAt: Date | null;
  createdAt: Date;
}

/**
 * Sends to the phone what has just reached the bell. Reading the table covers every place
 * that writes to it, after its transaction has committed.
 *
 * Safe on several replicas: the `UPDATE … RETURNING` claims the rows, so one is never sent
 * twice. One already read, or older than an hour, is claimed and not sent.
 */
@Injectable()
export class BellPushCron {
  private readonly logger = new Logger(BellPushCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'bell-push' })
  async run(now: Date = new Date()): Promise<void> {
    if (!this.push.enabled) return;
    try {
      const claimed = await this.prisma.$queryRaw<Claimed[]>`
        UPDATE "notifications" SET "pushed_at" = ${now}
        WHERE "pushed_at" IS NULL
        RETURNING "user_id" AS "userId", "type", "subject_type" AS "subjectType",
          "subject_id" AS "subjectId", "read_at" AS "readAt", "created_at" AS "createdAt"
      `;
      const fresh = claimed.filter(
        (n) => now.getTime() - n.createdAt.getTime() < FRESH_MS,
      );
      if (fresh.length) await this.tell(fresh);
    } catch (error) {
      this.logger.error({ event: 'push.bell_failed' }, stackOf(error));
    }
  }

  private async tell(rows: Claimed[]) {
    const [users, bookings] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: rows.map((n) => n.userId) } },
        select: { id: true, role: true },
      }),
      this.prisma.booking.findMany({
        where: {
          id: {
            in: rows.filter((n) => n.subjectType === 'booking').map((n) => n.subjectId),
          },
        },
        select: { id: true, clientId: true },
      }),
    ]);
    const roles = new Map(users.map((u) => [u.id, u.role]));
    const clients = new Map(bookings.map((b) => [b.id, b.clientId]));

    // A cancellation rings in both bells: the team hears of it once.
    const team = new Map<string, PushNotice>();
    for (const n of rows) {
      const notice = teamBellNotice(n);
      if (notice) team.set(notice.tag, notice);
    }
    for (const notice of team.values()) this.push.tellTeam('bookings', notice);

    await Promise.all(
      rows.map((n) => {
        if (n.readAt) return;
        // A batch cooker can also be the client of another one: the booking says which.
        const client = clients.get(n.subjectId);
        const isChef = client ? client !== n.userId : roles.get(n.userId) === 'chef';
        const told = bellNotice(n, isChef ? 'chef' : 'client');
        return told && this.push.send(n.userId, told.topic, told.notice);
      }),
    );
  }
}
