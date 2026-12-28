import type { ChefSubscriptionPlan, ChefTier } from '../../../generated/prisma/client';
import {
  type ChefTierGrid,
  GRID_TIERS,
  type GridTier,
} from '../../platform-settings/chef-tier-grid';

/**
 * The rules of a batch cooker's subscription (MajorD, 22/12/2026), without any I/O.
 *
 * Going up is immediate: paid by card, less the unused days of the month already paid,
 * with a new 12-month commitment if they choose it. Anything else waits: the end of the
 * commitment, or of the month paid when there is none.
 */

export const COMMITMENT_MONTHS = 12;
const DAY_MS = 86_400_000;

/** Days between the attempts on a month the card refused; then the chef pays by hand. */
export const RETRY_DAYS = [3, 4, 7] as const;

/** `from` plus whole months, on the last day of a shorter month (31/01 → 28/02). */
export function addMonths(from: Date, months: number): Date {
  const date = new Date(from);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date;
}

/**
 * The end of the month that starts at `periodEnd`. Counted from the anchor, not from the
 * previous end, so that a subscription started on the 31st comes back to the 31st.
 */
export function nextPeriodEnd(anchorAt: Date, periodEnd: Date): Date {
  let months = 1;
  while (addMonths(anchorAt, months) <= periodEnd) months += 1;
  return addMonths(anchorAt, months);
}

/** Whole months of commitment not paid yet: what is left to run after a pause. */
export function monthsLeft(
  anchorAt: Date | null,
  periodEnd: Date | null,
  commitmentEndsAt: Date | null,
): number {
  if (!anchorAt || !periodEnd || !commitmentEndsAt) return 0;
  let months = 0;
  let end = periodEnd;
  while (end < commitmentEndsAt) {
    end = nextPeriodEnd(anchorAt, end);
    months += 1;
  }
  return months;
}

export const isGridTier = (tier: ChefTier): tier is GridTier =>
  (GRID_TIERS as readonly ChefTier[]).includes(tier);

/** The price of a month, VAT included; 0 without subscription. */
export function monthlyPrice(
  grid: ChefTierGrid,
  tier: ChefTier,
  plan: ChefSubscriptionPlan | null,
): number {
  if (!isGridTier(tier) || !plan) return 0;
  const price = grid.tiers[tier];
  return plan === 'committed' ? price.committedMonthlyTtcCents : price.monthlyTtcCents;
}

/** The unused days of the month already paid, today counted as used. */
export function unusedCredit(
  state: {
    priceTtcCents: number | null;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
  },
  now: Date,
): number {
  const { priceTtcCents, currentPeriodStart, currentPeriodEnd } = state;
  if (!priceTtcCents || !currentPeriodStart || !currentPeriodEnd) return 0;
  const total = Math.round((+currentPeriodEnd - +currentPeriodStart) / DAY_MS);
  const left = Math.floor((+currentPeriodEnd - +now) / DAY_MS);
  if (total <= 0 || left <= 0) return 0;
  return Math.round((priceTtcCents * Math.min(left, total)) / total);
}

export interface SubscriptionState {
  tier: ChefTier;
  plan: ChefSubscriptionPlan | null;
  billed: boolean;
  priceTtcCents: number | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  commitmentEndsAt: Date | null;
}

export type ChangeRefusal =
  'TIER_NOT_SELF_SERVE' | 'SUBSCRIPTION_UNCHANGED' | 'COMMITMENT_RUNNING';

export type PlannedChange =
  /** Paid by card now, in force once paid. */
  | {
      when: 'on_payment';
      kind: 'start' | 'upgrade';
      monthlyTtcCents: number;
      creditTtcCents: number;
      amountTtcCents: number;
      commitmentEndsAt: Date | null;
    }
  /** Nothing to pay nor to wait for. */
  | { when: 'now' }
  | {
      when: 'scheduled';
      at: Date;
      monthlyTtcCents: number;
      commitmentEndsAt: Date | null;
    };

export function planChange(
  grid: ChefTierGrid,
  state: SubscriptionState,
  target: { tier: GridTier; plan: ChefSubscriptionPlan | null },
  now: Date,
): PlannedChange | { refused: ChangeRefusal } {
  // Tier 4 is not in the grid: only an admin moves someone in or out of it.
  if (!isGridTier(state.tier)) return { refused: 'TIER_NOT_SELF_SERVE' };
  const plan = target.tier === 'tier_1' ? null : target.plan;
  const sameTier = target.tier === state.tier;
  if (sameTier && (target.tier === 'tier_1' || (state.billed && plan === state.plan))) {
    return { refused: 'SUBSCRIPTION_UNCHANGED' };
  }

  const monthlyTtcCents = monthlyPrice(grid, target.tier, plan);
  const higher = GRID_TIERS.indexOf(target.tier) > GRID_TIERS.indexOf(state.tier);
  const committedUntil =
    state.commitmentEndsAt && state.commitmentEndsAt > now
      ? state.commitmentEndsAt
      : null;

  if (target.tier !== 'tier_1' && (higher || !state.billed)) {
    // Otherwise a dearer month without commitment would be the way out of the 12 months.
    if (state.billed && committedUntil && plan === 'monthly') {
      return { refused: 'COMMITMENT_RUNNING' };
    }
    const creditTtcCents = state.billed
      ? Math.min(unusedCredit(state, now), monthlyTtcCents)
      : 0;
    return {
      when: 'on_payment',
      kind: state.billed ? 'upgrade' : 'start',
      monthlyTtcCents,
      creditTtcCents,
      amountTtcCents: monthlyTtcCents - creditTtcCents,
      commitmentEndsAt: plan === 'committed' ? addMonths(now, COMMITMENT_MONTHS) : null,
    };
  }

  if (!state.billed || !state.currentPeriodEnd) return { when: 'now' };
  // Committing on the tier they already have starts with the next month.
  const at =
    sameTier && plan === 'committed'
      ? state.currentPeriodEnd
      : (committedUntil ?? state.currentPeriodEnd);
  return {
    when: 'scheduled',
    at,
    monthlyTtcCents,
    commitmentEndsAt: plan === 'committed' ? addMonths(at, COMMITMENT_MONTHS) : null,
  };
}
