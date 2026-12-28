import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import type { Prisma } from '../../generated/prisma/client';
import { StripeService } from '../../integrations/stripe.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NO_SUBSCRIPTION } from './chef-subscriptions.service';
import { addMonths, COMMITMENT_MONTHS, nextPeriodEnd } from './domain/subscription.rules';
import { SubscriptionBillingService } from './subscription-billing.service';

const HOUR_MS = 3_600_000;
const BATCH = 100;

/** Never charged: a paused activity, a deleted account. */
const CHARGEABLE = {
  pausedAt: null,
  user: { deletedAt: null },
} satisfies Prisma.ChefProfileWhereInput;

/**
 * The clock of the subscriptions, every hour. Each step is claimed by an UPDATE, so two
 * replicas never charge a month twice, and one batch cooker failing never stops the rest.
 */
@Injectable()
export class ChefSubscriptionsCron {
  private readonly logger = new Logger(ChefSubscriptionsCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly billing: SubscriptionBillingService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'chef-subscriptions' })
  @MonitoredCron('chef-subscriptions', {
    checkinMargin: 10,
    maxRuntime: 20,
    failureIssueThreshold: 2,
  })
  async run(now: Date = new Date()) {
    const started = Date.now();
    const done: Record<string, number> = {
      // Planned changes first: the month that starts the same day takes the new price.
      scheduled: await this.applyScheduled(now),
    };
    // Without Stripe nothing can be charged: the months wait, none is skipped.
    if (this.stripe.configured) {
      done.recovered = await this.recover(now);
      done.renewed = await this.renew(now);
      done.retried = await this.retry(now);
    }
    this.logger.log({
      event: 'job.chef_subscriptions',
      ...done,
      ms: Date.now() - started,
    });
    return done;
  }

  private async applyScheduled(now: Date): Promise<number> {
    const due = await this.prisma.chefSubscription.findMany({
      where: { scheduledAt: { lte: now }, chefProfile: CHARGEABLE },
      take: BATCH,
    });
    return this.each(due, async (sub) => {
      const tier = sub.scheduledTier!;
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.chefSubscription.updateMany({
          where: {
            chefProfileId: sub.chefProfileId,
            scheduledTier: tier,
            scheduledAt: sub.scheduledAt,
          },
          data:
            tier === 'tier_1'
              ? NO_SUBSCRIPTION
              : {
                  plan: sub.scheduledPlan,
                  priceTtcCents: sub.scheduledPriceTtcCents,
                  commitmentEndsAt:
                    sub.scheduledPlan === 'committed'
                      ? addMonths(sub.scheduledAt!, COMMITMENT_MONTHS)
                      : null,
                  scheduledTier: null,
                  scheduledPlan: null,
                  scheduledPriceTtcCents: null,
                  scheduledAt: null,
                },
        });
        if (claimed.count !== 1) return;
        await tx.chefProfile.update({ where: { id: sub.chefProfileId }, data: { tier } });
      });
      this.logger.log({
        event: 'chef_subscription.changed',
        chefProfileId: sub.chefProfileId,
        tier,
      });
    });
  }

  /** Charges cut short: a crash during the call to Stripe, a page left open. */
  private async recover(now: Date): Promise<number> {
    const stale = await this.prisma.chefSubscriptionCharge.findMany({
      where: {
        status: { in: ['processing', 'pending'] },
        updatedAt: { lte: new Date(+now - HOUR_MS) },
      },
      take: BATCH,
    });
    return this.each(stale, async (charge) => {
      if (charge.status === 'processing') await this.billing.chargeSavedCard(charge.id);
      else await this.billing.closeCheckout(charge);
    });
  }

  /** Opens the month that starts, moves the dates in the same transaction, charges. */
  private async renew(now: Date): Promise<number> {
    const due = await this.prisma.chefSubscription.findMany({
      where: {
        billed: true,
        currentPeriodEnd: { lte: now },
        chefProfile: {
          ...CHARGEABLE,
          // One month owed at a time: the next ones wait for it.
          subscriptionCharges: {
            none: {
              kind: 'renewal',
              status: { in: ['pending', 'processing', 'failed'] },
            },
          },
        },
      },
      include: { chefProfile: { select: { tier: true } } },
      take: BATCH,
    });
    return this.each(due, async (sub) => {
      const periodStart = sub.currentPeriodEnd!;
      const periodEnd = nextPeriodEnd(sub.anchorAt!, periodStart);
      const charge = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.chefSubscription.updateMany({
          where: { chefProfileId: sub.chefProfileId, currentPeriodEnd: periodStart },
          data: { currentPeriodStart: periodStart, currentPeriodEnd: periodEnd },
        });
        if (claimed.count !== 1) return null;
        return tx.chefSubscriptionCharge.create({
          data: {
            chefProfileId: sub.chefProfileId,
            kind: 'renewal',
            tier: sub.chefProfile.tier,
            plan: sub.plan!,
            monthlyTtcCents: sub.priceTtcCents!,
            amountTtcCents: sub.priceTtcCents!,
            vatRateBps: sub.vatRateBps!,
            periodStart,
            periodEnd,
          },
        });
      });
      if (charge) await this.billing.chargeSavedCard(charge.id);
    });
  }

  private async retry(now: Date): Promise<number> {
    const due = await this.prisma.chefSubscriptionCharge.findMany({
      where: { status: 'failed', nextAttemptAt: { lte: now }, chefProfile: CHARGEABLE },
      take: BATCH,
    });
    return this.each(due, async (charge) => {
      await this.billing.chargeSavedCard(charge.id);
    });
  }

  private async each<T extends { chefProfileId: string }>(
    rows: T[],
    work: (row: T) => Promise<void>,
  ): Promise<number> {
    let done = 0;
    for (const row of rows) {
      try {
        await work(row);
        done += 1;
      } catch (error) {
        jobFailed(error);
        this.logger.error(
          { event: 'chef_subscription.job_failed', chefProfileId: row.chefProfileId },
          stackOf(error),
        );
      }
    }
    return done;
  }
}
