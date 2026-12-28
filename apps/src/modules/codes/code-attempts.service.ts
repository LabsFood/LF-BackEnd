import { createHash } from 'node:crypto';

import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { currentRequest } from '../../common/logging/request-context';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ATTEMPT_WINDOW_MS,
  BLOCK_MS,
  isBlocked,
  MAX_FAILURES,
} from './domain/attempts.rules';

/**
 * Nobody finds a code by trying: wrong ones are counted by account and by address, and
 * past the limit nothing is looked up any more for fifteen minutes. An address is kept
 * hashed, and a typed code is never stored nor logged.
 */
@Injectable()
export class CodeAttemptsService {
  private readonly logger = new Logger(CodeAttemptsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Before any lookup. `userId` null: a visitor without an account, by address only. */
  async assertAllowed(userId: string | null, now = new Date()): Promise<void> {
    const rows = await this.prisma.codeAttempt.findMany({
      where: { subject: { in: this.subjects(userId).map((s) => s.subject) } },
    });
    const blocked = rows.find((row) => isBlocked(row, now));
    if (blocked) throw attemptsBlocked(blocked.blockedUntil!);
  }

  /** A well-formed code that opens nothing. Throws once it is one too many. */
  async failed(userId: string | null, now = new Date()): Promise<void> {
    const windowStart = new Date(now.getTime() - ATTEMPT_WINDOW_MS);
    const until = new Date(now.getTime() + BLOCK_MS);
    let blockedUntil: Date | null = null;
    for (const { subject, max } of this.subjects(userId)) {
      // One statement, so two tries at the same moment both count.
      const [row] = await this.prisma.$queryRaw<{ blocked_until: Date | null }[]>`
        INSERT INTO "code_attempts" AS a ("subject", "failures", "first_at")
        VALUES (${subject}, 1, ${now})
        ON CONFLICT ("subject") DO UPDATE SET
          "failures" = CASE WHEN a."first_at" < ${windowStart} THEN 1 ELSE a."failures" + 1 END,
          "first_at" = CASE WHEN a."first_at" < ${windowStart} THEN ${now} ELSE a."first_at" END,
          "blocked_until" = CASE
            WHEN a."first_at" >= ${windowStart} AND a."failures" + 1 >= ${max}::int
            THEN ${until} ELSE a."blocked_until" END
        RETURNING "blocked_until"
      `;
      if (row?.blocked_until && row.blocked_until > now) blockedUntil = row.blocked_until;
    }
    if (blockedUntil) {
      this.logger.warn({ event: 'codes.attempts_blocked', userId });
      throw attemptsBlocked(blockedUntil);
    }
  }

  /** A right code, or the team unblocking an account: the count starts again. */
  async clear(userId: string): Promise<boolean> {
    const { count } = await this.prisma.codeAttempt.deleteMany({
      where: { subject: `user:${userId}` },
    });
    return count > 0;
  }

  async statusOf(userId: string, now = new Date()) {
    const row = await this.prisma.codeAttempt.findUnique({
      where: { subject: `user:${userId}` },
    });
    return {
      failures:
        row && row.firstAt.getTime() > now.getTime() - ATTEMPT_WINDOW_MS
          ? row.failures
          : 0,
      blockedUntil: isBlocked(row, now) ? row!.blockedUntil : null,
    };
  }

  /** Counts older than a day say nothing any more, and an address is personal data. */
  async purge(now = new Date()): Promise<number> {
    const { count } = await this.prisma.codeAttempt.deleteMany({
      where: { firstAt: { lt: new Date(now.getTime() - 86_400_000) } },
    });
    return count;
  }

  private subjects(userId: string | null) {
    const ip = currentRequest()?.ip;
    return [
      ...(userId ? [{ subject: `user:${userId}`, max: MAX_FAILURES.user }] : []),
      ...(ip
        ? [
            {
              subject: `ip:${createHash('sha256').update(ip).digest('hex')}`,
              max: MAX_FAILURES.ip,
            },
          ]
        : []),
    ];
  }
}

const attemptsBlocked = (blockedUntil: Date) =>
  new HttpException(
    {
      code: 'CODE_ATTEMPTS_BLOCKED',
      message: 'Too many wrong codes: try again later, or write to the team.',
      blockedUntil,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
