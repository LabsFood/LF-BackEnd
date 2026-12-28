import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountErasureService } from './account-erasure.service';

/**
 * Anonymises archived accounts whose legal retention period has ended
 * (`users.retention_until`, see `UsersService.archiveByClerkId`), then the people without an account.
 *
 * ponytail: in-process cron. Idempotent (`anonymised_at` is checked inside each
 * step), so two API replicas firing it together change nothing twice.
 */
@Injectable()
export class AccountRetentionCron {
  private readonly logger = new Logger(AccountRetentionCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly erasure: AccountErasureService,
    private readonly audit: AuditService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { name: 'account-retention-daily' })
  @MonitoredCron('account-retention-daily', { checkinMargin: 30, maxRuntime: 30 })
  async runDaily(now = new Date()): Promise<number> {
    const due = await this.prisma.user.findMany({
      where: {
        deletedAt: { not: null },
        anonymisedAt: null,
        retentionUntil: { lte: now },
      },
      select: { id: true },
      take: 200,
    });
    let done = 0;
    for (const { id } of due) {
      try {
        if (!(await this.erasure.anonymiseArchived(id, now))) continue;
        done += 1;
        await this.audit.record({
          actorType: 'system',
          action: 'user.anonymised',
          subjectType: 'user',
          subjectId: id,
          metadata: { reason: 'retention-ended' },
        });
      } catch (error) {
        jobFailed(error);
        this.logger.error({ event: 'user.anonymise_failed', userId: id }, stackOf(error));
      }
    }
    try {
      const erased = await this.erasure.eraseWithoutAccount(now);
      this.logger.log({ event: 'job.people_without_account_erased', ...erased });
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.people_without_account_failed' }, stackOf(error));
    }
    if (done > 0) this.logger.log(`Anonymised ${done} archived account(s)`);
    return done;
  }
}
