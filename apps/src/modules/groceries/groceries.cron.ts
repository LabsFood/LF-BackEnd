import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SentryCron } from '@sentry/nestjs';

import { stackOf } from '../../common/logging/app-logger';
import { GroceriesService } from './groceries.service';

/**
 * Recettes lot 6: the clock of the groceries. Each step is claimed by an UPDATE in the
 * service, so two replicas or a restart never run one twice. Every minute: the runs of
 * accepted prestations and the hold at the lock, so that a prestation accepted inside
 * the lock has its Budget reserved within a minute, not five. Every 5 minutes: the
 * cancel deadline, the stale runs, the captures, the settlement.
 */
@Injectable()
export class GroceriesCron {
  private readonly logger = new Logger(GroceriesCron.name);

  constructor(private readonly groceries: GroceriesService) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'groceries-open' })
  @SentryCron('groceries-open', {
    checkinMargin: 2,
    maxRuntime: 2,
    failureIssueThreshold: 5,
  })
  async open(now: Date = new Date()) {
    return this.steps('groceries_open', [
      // A moved prestation first, so its new hold can be placed in the same run.
      ['moved', () => this.groceries.realignMoved(now)],
      ['opened', () => this.groceries.openDueRuns(now)],
      ['holds', () => this.groceries.placeDueHolds(now)],
    ]);
  }

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'groceries-clock' })
  @SentryCron('groceries-clock', {
    checkinMargin: 5,
    maxRuntime: 5,
    failureIssueThreshold: 3,
  })
  async run(now: Date = new Date()) {
    return this.steps('groceries', [
      ['deadlines', () => this.groceries.handleDeadlines(now)],
      ['closed', () => this.groceries.closeStaleRuns(now)],
      ['captured', () => this.groceries.captureDue(now)],
      ['settled', () => this.groceries.settleDue(now)],
    ]);
  }

  private async steps(
    job: string,
    steps: readonly (readonly [string, () => Promise<number>])[],
  ) {
    const started = Date.now();
    const done: Record<string, number> = {};
    for (const [step, work] of steps) {
      try {
        done[step] = await work();
      } catch (error) {
        // One step failing never stops the others: each is retried next run.
        done[step] = -1;
        this.logger.error({ event: `job.${job}_step_failed`, step }, stackOf(error));
      }
    }
    this.logger.log({ event: `job.${job}`, ...done, ms: Date.now() - started });
    return done;
  }
}
