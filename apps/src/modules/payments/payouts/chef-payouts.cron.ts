import { jobFailed, MonitoredCron } from '../../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { withJobLease } from '../../../common/jobs/job-lease';
import { stackOf } from '../../../common/logging/app-logger';
import { PrismaService } from '../../../prisma/prisma.service';
import { ChefPayoutsService } from './chef-payouts.service';

/** Under the hour between two runs, above the longest one. */
const LEASE_MS = 50 * 60_000;

/** Every hour: the net of the card payments that could not leave when they were paid. */
@Injectable()
export class ChefPayoutsCron {
  private readonly logger = new Logger(ChefPayoutsCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: ChefPayoutsService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'card-payouts-retry' })
  @MonitoredCron('card-payouts-retry', {
    checkinMargin: 10,
    maxRuntime: 30,
    failureIssueThreshold: 2,
  })
  async run(): Promise<number> {
    const started = Date.now();
    try {
      // One replica at a time: Stripe is called before the line is marked paid.
      const paid =
        (await withJobLease(this.prisma, 'card-payouts-retry', LEASE_MS, () =>
          this.payouts.payWaitingCards(),
        )) ?? 0;
      this.logger.log({
        event: 'job.card_payouts_retry',
        paid,
        ms: Date.now() - started,
      });
      return paid;
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.card_payouts_retry_failed' }, stackOf(error));
      return 0;
    }
  }
}
