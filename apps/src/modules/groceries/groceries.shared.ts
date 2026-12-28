import { Prisma } from '../../generated/prisma/client';

export const BOOKING_SELECT = {
  id: true,
  reference: true,
  status: true,
  startsAt: true,
  // The shopping deadline follows the confirmation of a late prestation (15/12).
  concludedAt: true,
  createdAt: true,
  clientId: true,
  shoppingByClient: true,
  shoppingFeeCents: true,
  amountTtc: true,
  priceCents: true,
  deboursMandateAcceptedAt: true,
  deboursMandateIp: true,
  deboursMandateUserAgent: true,
  /** The card saved at booking (CGV V1): it pays the groceries too. */
  stripePaymentMethodId: true,
  cardBrand: true,
  cardLast4: true,
  serviceOffer: { select: { shoppingIncluded: true } },
  client: { select: { id: true, email: true, fullName: true } },
  chefProfile: {
    select: {
      id: true,
      userId: true,
      displayName: true,
      stripeAccountId: true,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
    },
  },
} satisfies Prisma.BookingSelect;

export type BookingRow = Prisma.BookingGetPayload<{ select: typeof BOOKING_SELECT }>;

export const RUN_INCLUDE = {
  receipts: { orderBy: { purchasedAt: 'asc' } },
  lines: { orderBy: { createdAt: 'asc' } },
  disputes: { orderBy: { openedAt: 'desc' } },
} satisfies Prisma.GroceryRunInclude;

export type RunRow = Prisma.GroceryRunGetPayload<{ include: typeof RUN_INCLUDE }>;

/** The hold waits for the batch cooker's Stripe account, not for the client's card. */
export const CHEF_NOT_READY = 'chef_account_not_ready';

/** A claim older than this was lost with its process: it may be taken again. */
export const CLAIM_STALE_MS = 10 * 60 * 1000;
