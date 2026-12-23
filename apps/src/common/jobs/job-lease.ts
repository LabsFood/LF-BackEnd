import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';

import type { PrismaService } from '../../prisma/prisma.service';

const logger = new Logger('JobLease');

/**
 * Runs a scheduled job on one replica at a time. `null` when another one is running it.
 *
 * For the jobs that call an outside service before writing what they did (URSSAF,
 * e-invoicing) or whose steps are not claimed row by row. The others claim each row with
 * an `UPDATE` and need no lease. Never use it for a job that fills this process's own
 * memory (`communes-refresh`): every replica must run that one.
 *
 * It excludes, it does not schedule: a replica that starts after the other has finished
 * runs the job again, so the work must read its state afresh. A row rather than an
 * advisory lock, since the transaction pooler gives no session to hold one.
 *
 * `maxMs` is how long a crashed replica keeps the job from running: keep it under the
 * job's period and above its longest run.
 */
export async function withJobLease<T>(
  prisma: Pick<PrismaService, '$queryRaw' | '$executeRaw'>,
  name: string,
  maxMs: number,
  work: () => Promise<T>,
): Promise<T | null> {
  const holder = randomUUID();
  const taken = await prisma.$queryRaw<{ name: string }[]>`
    INSERT INTO "job_leases" ("name", "holder", "expires_at")
    VALUES (${name}, ${holder}::uuid, now() + ${maxMs}::int * interval '1 millisecond')
    ON CONFLICT ("name") DO UPDATE
      SET "holder" = EXCLUDED."holder", "expires_at" = EXCLUDED."expires_at"
      WHERE "job_leases"."expires_at" < now()
    RETURNING "name"
  `;
  if (taken.length === 0) {
    logger.log({ event: 'job.lease_busy', job: name });
    return null;
  }
  try {
    return await work();
  } finally {
    // Not released: the job waits for `maxMs`, its result stands.
    await prisma.$executeRaw`
      DELETE FROM "job_leases" WHERE "name" = ${name} AND "holder" = ${holder}::uuid
    `.catch((error: unknown) =>
      logger.warn({
        event: 'job.lease_not_released',
        job: name,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
