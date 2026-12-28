import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { withJobLease } from '../../common/jobs/job-lease';
import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { BookingCodesService } from './booking-codes.service';
import { CodeAttemptsService } from './code-attempts.service';
import { CodesSettlementService } from './codes-settlement.service';
import { GiftCardLedgerService } from './gift-card-ledger.service';
import { GiftCardSalesService } from './gift-card-sales.service';

/** The clock of the codes and gift cards. One step failing never stops the next. */
@Injectable()
export class CodesCron {
  private readonly logger = new Logger(CodesCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingCodesService,
    private readonly settlement: CodesSettlementService,
    private readonly ledger: GiftCardLedgerService,
    private readonly sales: GiftCardSalesService,
    private readonly attempts: CodeAttemptsService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'codes' })
  @MonitoredCron('codes', { checkinMargin: 5, maxRuntime: 9, failureIssueThreshold: 3 })
  run(now: Date = new Date()) {
    return withJobLease(this.prisma, 'codes', 9 * 60_000, () => this.steps(now));
  }

  async steps(now: Date) {
    const steps = {
      released: () => this.bookings.releaseCancelled(),
      settled: () => this.settlement.settleGiftCards(now),
      referrals: () => this.settlement.settleReferrals(now),
      abandoned: () => this.sales.abandonStale(now),
      expired: () => this.ledger.expireDue(now),
      // Before the e-mails: a new code leaves in the same run.
      renewed: () => (this.ledger.configured ? this.sales.renewCodes(now) : 0),
      sent: () => (this.ledger.configured ? this.sales.sendDue(now) : 0),
      reminded: () => this.sales.remindExpiring(now),
      purged: () => this.attempts.purge(now),
    };
    const done: Record<string, number> = {};
    for (const [name, step] of Object.entries(steps)) {
      try {
        done[name] = await step();
      } catch (error) {
        jobFailed(error);
        this.logger.error({ event: 'codes.job_failed', step: name }, stackOf(error));
      }
    }
    this.logger.log({ event: 'job.codes', ...done });
    return done;
  }
}
