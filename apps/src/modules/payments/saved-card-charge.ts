import type Stripe from 'stripe';

/** An attempt younger than this may still be waiting for Stripe's answer. */
export const UNANSWERED_AFTER_MS = 10 * 60_000;

/** `metadata` of a payment charged on the saved card, without the client there. */
export const AUTO_CHARGE = { autoCharge: true } as const;

/**
 * Whether Stripe said no. Anything else (no answer, a 5xx, a rate limit) says nothing
 * of the money: the charge may exist, so it is looked up later, never read as a refusal.
 */
export function isStripeRefusal(error: unknown): boolean {
  const type = (error as { type?: string } | null)?.type;
  return type === 'StripeCardError' || type === 'StripeInvalidRequestError';
}

/** The code the client's screen and the logs show for a refusal. */
export function refusalCode(error: unknown): string {
  const failure = error as { code?: string; decline_code?: string };
  return failure.decline_code ?? failure.code ?? 'card_error';
}

/**
 * What Stripe knows of an attempt whose answer was lost. By its id when it was kept,
 * else among the customer's intents since then: each names its payment row. A list, not
 * a search, which lags behind.
 */
export async function intentOfAttempt(
  stripe: Stripe,
  customerId: string,
  payment: { id: string; stripePaymentIntentId: string | null; createdAt: Date },
): Promise<Stripe.PaymentIntent | null> {
  if (payment.stripePaymentIntentId) {
    return stripe.paymentIntents.retrieve(payment.stripePaymentIntentId);
  }
  const intents = stripe.paymentIntents.list({
    customer: customerId,
    created: { gte: Math.floor(payment.createdAt.getTime() / 1000) - 60 },
    limit: 100,
  });
  for await (const intent of intents) {
    if (intent.metadata?.paymentId === payment.id) return intent;
  }
  return null;
}
