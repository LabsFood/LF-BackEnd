import { Injectable, Logger } from '@nestjs/common';
import type Stripe from 'stripe';
import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { GroceryRun } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { holdExpiry, lockAt } from './domain/groceries.rules';
import { GroceriesStripe } from './groceries-stripe';
import { GroceriesAccessService } from './groceries-access.service';
import { BOOKING_SELECT, CHEF_NOT_READY, CLAIM_STALE_MS } from './groceries.shared';

/**
 * The hold on the client's card: placed at the lock, retried, released, and followed
 * when the prestation moves. Every step of the clock is claimed by an UPDATE.
 */
@Injectable()
export class GroceryHoldsService {
  private readonly logger = new Logger(GroceryHoldsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: GroceriesStripe,
    private readonly groceries: GroceriesAccessService,
  ) {}

  /**
   * Places the hold of one run, once: claimed by an UPDATE, a payment row written
   * before the Stripe call (its id seeds the idempotency key).
   */
  async placeHold(runId: string, now: Date): Promise<'placed' | 'failed' | 'skipped'> {
    const claimed = await this.prisma.groceryRun.updateMany({
      where: {
        id: runId,
        status: { in: ['card_saved', 'hold_failed'] },
        stripePaymentMethodId: { not: null },
        OR: [
          { holdClaimedAt: null },
          { holdClaimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } },
        ],
      },
      data: { holdClaimedAt: now },
    });
    if (claimed.count !== 1) return 'skipped';
    const run = await this.prisma.groceryRun.findUniqueOrThrow({
      where: { id: runId },
      include: { booking: { select: BOOKING_SELECT } },
    });
    const { booking } = run;
    const chef = booking.chefProfile;
    if (!chef.stripeAccountId || !chef.stripeChargesEnabled) {
      // Not the client's card: the hold waits for the batch cooker's account, tried
      // again on each clock until the shopping deadline (then the client shops).
      const first = run.holdFailureCode !== CHEF_NOT_READY;
      await this.prisma.groceryRun.update({
        where: { id: run.id },
        data: {
          holdClaimedAt: null,
          holdFailureCode: CHEF_NOT_READY,
          ...(run.status === 'hold_failed'
            ? { status: 'card_saved', holdFailedAt: null }
            : {}),
        },
      });
      if (first) {
        await this.groceries.tell(
          chef.userId,
          'groceries.chef_account_needed',
          booking.id,
        );
        this.logger.warn({
          event: 'groceries.hold_waits_chef_account',
          groceryRunId: run.id,
          bookingId: booking.id,
        });
      }
      return 'skipped';
    }
    // An attempt cut before its answer: its hold, if any, is taken over, and its payment
    // row with it. A new one would put a second hold on the client's card.
    const cut = await this.prisma.payment.findFirst({
      where: {
        bookingId: booking.id,
        purpose: 'courses',
        status: 'pending',
        stripePaymentIntentId: null,
        metadata: { path: ['groceryRunId'], equals: run.id },
      },
      orderBy: { createdAt: 'desc' },
    });
    const left = cut
      ? await this.stripe.findHold({
          runId: run.id,
          customerId: run.stripeCustomerId!,
          amountCents: run.budgetCents,
        })
      : null;
    if (cut && !left) {
      await this.prisma.payment.update({
        where: { id: cut.id },
        data: { status: 'failed', failureReason: 'no_answer' },
      });
    }
    const payment =
      cut && left
        ? cut
        : await this.prisma.payment.create({
            data: {
              bookingId: booking.id,
              method: 'cb',
              purpose: 'courses',
              status: 'pending',
              amountTtc: run.budgetCents,
              currency: 'EUR',
              metadata: { groceryRunId: run.id, kind: 'hold' },
            },
          });
    const result =
      left ??
      (await this.stripe.placeHold({
        runId: run.id,
        paymentId: payment.id,
        amountCents: run.budgetCents,
        customerId: run.stripeCustomerId!,
        paymentMethodId: run.stripePaymentMethodId!,
        chefAccountId: chef.stripeAccountId,
        bookingId: booking.id,
        bookingReference: booking.reference,
      }));

    if (result.ok) {
      await this.prisma.$transaction([
        this.prisma.payment.update({
          where: { id: payment.id },
          data: { stripePaymentIntentId: result.intent.id },
        }),
        this.prisma.groceryRun.update({
          where: { id: run.id },
          data: {
            status: 'hold_placed',
            holdPaymentId: payment.id,
            holdPlacedAt: now,
            holdStartsAt: booking.startsAt,
            holdExpiresAt: holdExpiry(now, result.captureBefore),
            holdFailedAt: null,
            holdFailureCode: null,
            holdClaimedAt: null,
          },
        }),
      ]);
      await this.groceries.tell(booking.clientId, 'groceries.hold_placed', booking.id);
      await this.groceries.tell(chef.userId, 'groceries.budget_guaranteed', booking.id);
      this.logger.log({
        event: 'groceries.hold_placed',
        groceryRunId: run.id,
        bookingId: booking.id,
      });
      return 'placed';
    }
    if (result.unanswered) {
      // The claim is kept: the next attempt, once it is stale, looks for the hold first.
      this.logger.warn({ event: 'groceries.hold_unanswered', groceryRunId: run.id });
      return 'skipped';
    }
    await this.prisma.$transaction([
      this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'failed',
          failureReason: result.code,
          ...(result.paymentIntentId
            ? { stripePaymentIntentId: result.paymentIntentId }
            : {}),
        },
      }),
      this.prisma.groceryRun.update({
        where: { id: run.id },
        data: {
          status: 'hold_failed',
          holdFailedAt: now,
          holdFailureCode: result.needsAuthentication
            ? 'authentication_required'
            : result.code,
          holdClaimedAt: null,
        },
      }),
    ]);
    await this.groceries.tell(booking.clientId, 'groceries.hold_failed', booking.id);
    this.logger.warn({
      event: 'groceries.hold_failed',
      groceryRunId: run.id,
      code: result.code,
    });
    return 'failed';
  }

  /**
   * `POST /me/bookings/{id}/groceries/hold/retry`: after the client authenticated the
   * refused hold (3-D Secure) or changed their card, try again now.
   */
  async retryHold(clerkUserId: string, bookingId: string) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    if (run.status === 'hold_failed') await this.placeHold(run.id, new Date());
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  async releaseHold(
    run: Pick<GroceryRun, 'id' | 'holdPaymentId'>,
    reason = 'Hold released: groceries cancelled.',
  ) {
    if (!run.holdPaymentId) return;
    const payment = await this.prisma.payment.findUnique({
      where: { id: run.holdPaymentId },
    });
    if (!payment?.stripePaymentIntentId || payment.status !== 'pending') return;
    try {
      await this.stripe.cancelHold(payment.stripePaymentIntentId, run.id);
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed', failureReason: reason },
      });
    } catch (error) {
      this.logger.error(
        { event: 'groceries.release_failed', groceryRunId: run.id },
        stackOf(error),
      );
    }
  }

  /** Is this PaymentIntent a courses one? Answered by our row, never by metadata. */
  async isCoursesIntent(intentId: string): Promise<boolean> {
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId: intentId },
      select: { purpose: true },
    });
    return payment?.purpose === 'courses';
  }

  /**
   * `payment_intent.*` on a courses payment. Captures are written synchronously; the
   * webhook only confirms them, and places a hold the client authenticated (3-D Secure).
   */
  async handleCoursesIntent(type: string, intent: Stripe.PaymentIntent) {
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId: intent.id },
    });
    if (!payment) return;
    const run = await this.prisma.groceryRun.findFirst({
      where: { booking: { id: payment.bookingId } },
    });
    if (
      type === 'payment_intent.amount_capturable_updated' &&
      run?.status === 'hold_failed'
    ) {
      const now = new Date();
      const held = await this.prisma.booking.findUniqueOrThrow({
        where: { id: payment.bookingId },
        select: { startsAt: true },
      });
      await this.prisma.$transaction([
        this.prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'pending', failureReason: null },
        }),
        this.prisma.groceryRun.update({
          where: { id: run.id },
          data: {
            status: 'hold_placed',
            holdPaymentId: payment.id,
            holdPlacedAt: now,
            holdStartsAt: held.startsAt,
            holdExpiresAt: holdExpiry(now),
            holdFailedAt: null,
            holdFailureCode: null,
          },
        }),
      ]);
      const booking = await this.prisma.booking.findUniqueOrThrow({
        where: { id: payment.bookingId },
        select: BOOKING_SELECT,
      });
      await this.groceries.tell(booking.clientId, 'groceries.hold_placed', booking.id);
      await this.groceries.tell(
        booking.chefProfile.userId,
        'groceries.budget_guaranteed',
        booking.id,
      );
      return;
    }
    if (type === 'payment_intent.succeeded' && payment.status === 'pending') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'succeeded',
          amountTtc: intent.amount_received,
          paidAt: new Date(),
        },
      });
    }
    if (type === 'payment_intent.canceled' && payment.status === 'pending') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed', failureReason: 'Hold released.' },
      });
    }
  }

  async placeDueHolds(now: Date) {
    return eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: 'card_saved',
            booking: { status: { in: ['confirmed', 'shopping'] } },
          },
          select: {
            id: true,
            mandateRules: true,
            budgetCents: true,
            booking: { select: { startsAt: true } },
          },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) =>
        now >= lockAt(run.booking.startsAt, this.groceries.rulesOf(run)) &&
        (await this.placeHold(run.id, now)) === 'placed',
      this.groceries.failed('hold'),
    );
  }

  /**
   * A prestation moved after its hold was placed (reschedule, MajorD 17/12), the
   * groceries not bought yet: the hold is released and the run goes back to
   * `card_saved`, so a new hold is placed at the new lock and a new message sent.
   * Bought groceries stay as they are: the receipts are captured as planned.
   */
  async realignMoved(now: Date) {
    return eachDue(
      ({ after, take }) =>
        this.prisma.groceryRun.findMany({
          where: {
            id: after,
            status: {
              in: ['hold_placed', 'notice_sent', 'awaiting_client', 'confirmed'],
            },
            holdStartsAt: { not: null },
            receiptsSubmittedAt: null,
            booking: {
              status: { in: ['confirmed', 'shopping'] },
              groceriesValidatedAt: null,
            },
          },
          select: {
            id: true,
            status: true,
            holdPaymentId: true,
            holdStartsAt: true,
            booking: {
              select: {
                id: true,
                startsAt: true,
                clientId: true,
                chefProfile: { select: { userId: true } },
              },
            },
          },
          orderBy: { id: 'asc' },
          take,
        }),
      async (run) => {
        if (run.holdStartsAt!.getTime() === run.booking.startsAt.getTime()) return false;
        const claimed = await this.prisma.groceryRun.updateMany({
          where: { id: run.id, status: run.status, holdStartsAt: run.holdStartsAt },
          data: {
            status: 'card_saved',
            holdPaymentId: null,
            holdClaimedAt: null,
            holdPlacedAt: null,
            holdExpiresAt: null,
            holdStartsAt: null,
            shoppingAt: null,
            cancelDeadline: null,
            noticeSentAt: null,
            noticeNotificationId: null,
            emailMessageId: null,
            emailDeliveredAt: null,
            emailBouncedAt: null,
            emailLastEvent: null,
            deadlineHandledAt: null,
            confirmedAt: null,
            confirmedBy: null,
          },
        });
        if (claimed.count !== 1) return false;
        await this.releaseHold(run, 'Hold released: the prestation moved.');
        await this.groceries.tell(
          run.booking.clientId,
          'groceries.moved',
          run.booking.id,
        );
        await this.groceries.tell(
          run.booking.chefProfile.userId,
          'groceries.moved',
          run.booking.id,
        );
        this.logger.log({
          event: 'groceries.hold_moved',
          groceryRunId: run.id,
          bookingId: run.booking.id,
          at: now.toISOString(),
        });
        return true;
      },
      this.groceries.failed('moved'),
    );
  }
}
