import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type Stripe from 'stripe';

import type { PaymentPurpose, Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

/** Stripe keeps a Checkout page payable for 24 hours. */
const PAGE_LIFE_MS = 24 * 3_600_000;

const PAID_OR_PAYING = new Set<Stripe.PaymentIntent.Status>([
  'succeeded',
  'processing',
  'requires_capture',
]);

const logger = new Logger('CardAttempts');

export const cardPaymentUnderWay = () =>
  new ConflictException({
    code: 'CARD_PAYMENT_UNDER_WAY',
    message: 'A card payment of this booking is already under way.',
  });

/** The Checkout page an attempt was opened on, if any. */
export const checkoutSessionOf = (metadata: Prisma.JsonValue | null): string | null =>
  (metadata as { checkoutSessionId?: string } | null)?.checkoutSessionId ?? null;

/** Closes an abandoned card attempt, along with the commission that hung off it. */
export async function retireCardAttempt(
  prisma: PrismaService,
  paymentId: string,
  reason: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'failed', failureReason: reason },
    });
    await tx.commission.updateMany({
      where: { paymentId },
      data: { status: 'failed' },
    });
  });
}

/**
 * Closes at Stripe every card attempt of a booking that could still be paid, then
 * retires its row: one page at most stays payable. `paid`: one of them was paid, or is
 * being paid, and nothing else may be asked of the client.
 *
 * A refused card leaves its row `failed` while the client may still try another one on
 * the same page, so recent failures are closed too.
 *
 * Stripe silent: `503`. A page nobody could close may still be paid, so no second one
 * is opened beside it.
 */
export async function closeCardAttempts(
  prisma: PrismaService,
  stripe: Stripe,
  attempts: { bookingId: string; purpose: PaymentPurpose },
  reason: string,
): Promise<'closed' | 'paid'> {
  const rows = await prisma.payment.findMany({
    where: {
      ...attempts,
      method: 'cb',
      OR: [
        { status: 'pending' },
        { status: 'failed', createdAt: { gte: new Date(Date.now() - PAGE_LIFE_MS) } },
      ],
    },
    select: { id: true, status: true, stripePaymentIntentId: true, metadata: true },
  });
  for (const row of rows) {
    const sessionId = checkoutSessionOf(row.metadata);
    const autoCharge = (row.metadata as { autoCharge?: boolean } | null)?.autoCharge;
    if (row.status === 'pending' && autoCharge && !row.stripePaymentIntentId) {
      // The saved card is being charged and Stripe has not answered yet.
      return 'paid';
    }
    try {
      const state = sessionId
        ? await closePage(stripe, sessionId)
        : row.stripePaymentIntentId
          ? await closeIntent(stripe, row.stripePaymentIntentId)
          : 'closed';
      if (state === 'paid') return 'paid';
    } catch (error) {
      if ((error as { code?: string }).code !== 'resource_missing') {
        logger.error({
          event: 'payment.attempt_not_closed',
          paymentId: row.id,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
        throw new ServiceUnavailableException({
          code: 'PAYMENTS_UNAVAILABLE',
          message: 'Stripe did not answer: the former card page could not be closed.',
        });
      }
    }
    if (row.status !== 'failed') await retireCardAttempt(prisma, row.id, reason);
  }
  return 'closed';
}

async function closePage(stripe: Stripe, id: string): Promise<'closed' | 'paid'> {
  const { sessions } = stripe.checkout;
  const session = await sessions.retrieve(id);
  // `complete` and unpaid: a method that takes days is on its way.
  if (session.payment_status !== 'unpaid' || session.status === 'complete') return 'paid';
  if (session.status !== 'open') return 'closed';
  try {
    await sessions.expire(id);
    return 'closed';
  } catch (error) {
    // Paid or expired in the meantime.
    const now = await sessions.retrieve(id);
    if (now.status === 'expired') return 'closed';
    if (now.payment_status !== 'unpaid' || now.status === 'complete') return 'paid';
    throw error;
  }
}

async function closeIntent(stripe: Stripe, id: string): Promise<'closed' | 'paid'> {
  const intent = await stripe.paymentIntents.retrieve(id);
  if (PAID_OR_PAYING.has(intent.status)) return 'paid';
  if (intent.status === 'canceled') return 'closed';
  try {
    await stripe.paymentIntents.cancel(id);
    return 'closed';
  } catch (error) {
    const now = await stripe.paymentIntents.retrieve(id);
    if (now.status === 'canceled') return 'closed';
    if (PAID_OR_PAYING.has(now.status)) return 'paid';
    throw error;
  }
}
