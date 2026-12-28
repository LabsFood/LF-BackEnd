import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { groceriesInForce } from '../platform-settings/groceries';
import {
  captureAmount,
  instantPayoutFee,
  safetyCaptureDue,
  settles,
} from './domain/groceries.rules';
import { GroceriesStripe } from './groceries-stripe';
import { GroceriesAccessService } from './groceries-access.service';
import { BOOKING_SELECT, CLAIM_STALE_MS } from './groceries.shared';

/**
 * The capture after the receipts, the payout, and the end of the contest delay.
 */
@Injectable()
export class GrocerySettlementService {
  private readonly logger = new Logger(GrocerySettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: GroceriesStripe,
    private readonly audit: AuditService,
    private readonly groceries: GroceriesAccessService,
  ) {}

  /** The captures due: 24 h after the deposit, or 6 h before the hold expires. */
  async captureDue(now: Date) {
    return eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: {
              in: ['receipts_submitted', 'confirmed', 'notice_sent', 'awaiting_client'],
            },
            capturedAt: null,
            holdPaymentId: { not: null },
          },
          include: { lines: true, booking: { select: BOOKING_SELECT } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        const due =
          (run.status === 'receipts_submitted' &&
            run.captureDueAt &&
            now >= run.captureDueAt) ||
          safetyCaptureDue(run.holdExpiresAt, now);
        return due ? this.capture(run, now) : false;
      },
      this.groceries.failed('capture'),
    );
  }

  private async capture(
    run: Prisma.GroceryRunGetPayload<{
      include: { lines: true; booking: { select: typeof BOOKING_SELECT } };
    }>,
    now: Date,
  ): Promise<boolean> {
    const claimed = await this.prisma.groceryRun.updateMany({
      where: {
        id: run.id,
        capturedAt: null,
        OR: [
          { captureClaimedAt: null },
          { captureClaimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } },
        ],
      },
      data: { captureClaimedAt: now },
    });
    if (claimed.count !== 1) return false;
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: run.holdPaymentId! },
    });
    const withReceipts = run.receiptsSubmittedAt !== null;
    // Not confirmed by the client and the hold expiring: nothing is bought, release it.
    const unconfirmed = ['notice_sent', 'awaiting_client'].includes(run.status);
    const safety = !withReceipts && !unconfirmed;
    const amount = unconfirmed
      ? 0
      : safety
        ? run.budgetCents
        : captureAmount(run.lines, run.budgetCents);
    const settings = await groceriesInForce(this.prisma);
    const fee = run.instantPayout && amount > 0 ? instantPayoutFee(amount, settings) : 0;
    try {
      if (amount === 0) {
        await this.stripe.cancelHold(payment.stripePaymentIntentId!, run.id);
      } else {
        await this.stripe.capture(payment.stripePaymentIntentId!, amount, fee, run.id);
      }
    } catch (error) {
      await this.prisma.groceryRun.update({
        where: { id: run.id },
        data: {
          captureClaimedAt: null,
          captureError: String((error as Error).message).slice(0, 500),
        },
      });
      this.logger.error(
        { event: 'groceries.capture_failed', groceryRunId: run.id },
        stackOf(error),
      );
      return false;
    }
    await this.prisma.$transaction([
      this.prisma.payment.update({
        where: { id: payment.id },
        data:
          amount === 0
            ? { status: 'failed', failureReason: 'Nothing to reimburse: hold released.' }
            : { status: 'succeeded', amountTtc: amount, paidAt: now },
      }),
      this.prisma.groceryRun.update({
        where: { id: run.id },
        data: unconfirmed
          ? {
              status: 'cancelled',
              cancelledAt: now,
              cancelledBy: 'system',
              cancelReason: 'Not confirmed before the hold expired.',
              captureError: null,
            }
          : {
              status: 'captured',
              capturedAt: now,
              capturedCents: amount,
              releasedCents: run.budgetCents - amount,
              safetyCapture: safety,
              captureError: null,
              instantPayoutFeeCents: fee || run.instantPayoutFeeCents,
            },
      }),
    ]);
    if (unconfirmed) {
      await this.groceries.tell(
        run.booking.chefProfile.userId,
        'groceries.cancelled',
        run.bookingId,
      );
      return true;
    }
    await this.groceries.tell(run.booking.clientId, 'groceries.captured', run.bookingId);
    await this.groceries.tell(
      run.booking.chefProfile.userId,
      'groceries.captured',
      run.bookingId,
    );
    await this.audit.record({
      actorType: 'system',
      action: 'groceries.captured',
      subjectType: 'grocery_run',
      subjectId: run.id,
      // A courses payment never carries a commission: there is no Commission row.
      metadata: {
        amountCents: amount,
        releasedCents: run.budgetCents - amount,
        safety,
        instantFeeCents: fee,
      },
    });
    if (run.instantPayout && amount > fee && run.booking.chefProfile.stripeAccountId) {
      await this.instantPayout(
        run.id,
        run.booking.chefProfile.stripeAccountId,
        amount - fee,
        payment.stripePaymentIntentId!,
      );
    }
    return true;
  }

  private async instantPayout(
    runId: string,
    accountId: string,
    amountCents: number,
    intentId: string,
  ) {
    try {
      const payout = await this.stripe.instantPayout({ accountId, amountCents, runId });
      await this.prisma.groceryRun.update({
        where: { id: runId },
        data: { instantPayoutId: payout.id, instantPayoutStatus: payout.status },
      });
    } catch (error) {
      // Not instant after all: the standard payout applies, and the fee goes back.
      await this.stripe.refundInstantFee(intentId, runId).catch(() => null);
      await this.prisma.groceryRun.update({
        where: { id: runId },
        data: { instantPayoutStatus: 'failed', instantPayoutFeeCents: 0 },
      });
      this.logger.warn({
        event: 'groceries.instant_payout_failed',
        groceryRunId: runId,
        message: (error as Error).message,
      });
    }
  }

  /** Settled once the contest window is closed and every contest decided. */
  async settleDue(now: Date) {
    return eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: 'captured',
            settledAt: null,
            receiptsSubmittedAt: { not: null },
          },
          include: { lines: true },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        if (!settles(run.contestClosesAt, run.lines, now)) return false;
        const { count } = await this.prisma.groceryRun.updateMany({
          where: { id: run.id, status: 'captured' },
          data: { status: 'settled', settledAt: now },
        });
        return count === 1;
      },
      this.groceries.failed('settle'),
    );
  }
}
