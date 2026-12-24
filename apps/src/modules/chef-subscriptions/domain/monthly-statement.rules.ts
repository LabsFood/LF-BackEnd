import { parisMinute, parisToday, ymd } from '../../../common/paris-time';
import type { ChefSubscriptionPlan } from '../../../generated/prisma/client';
import { htOf } from '../../payments/payouts/net-price';

/**
 * The monthly statement of a batch cooker (MajorD, 22/12/2026): the month's totals only,
 * never one line per prestation. A recap: the invoices are the subscription's and the
 * autofactures. Pure: no I/O. A month is `YYYY-MM`, Paris time.
 */

export interface PaidPayout {
  paidAt: Date | null;
  amountTtcCents: number;
  amountHtCents: number;
  amountVatCents: number;
  vatRateBps: number;
  commissionRateBps: number;
  commissionCents: number;
  /** Lab’s Food's own reduction, already off `commissionCents` (23/12). */
  discountHtCents: number;
  cesuFeeCents: number;
  netCents: number;
}

export interface PaidCharge {
  id: string;
  paidAt: Date | null;
  tierLabel: string;
  plan: ChefSubscriptionPlan;
  amountTtcCents: number;
  vatRateBps: number;
}

export interface StatementCharge {
  /** The charge: its invoice may come after the statement. */
  id: string;
  paidAt: string;
  tierLabel: string;
  plan: ChefSubscriptionPlan;
  amountHtCents: number;
  amountVatCents: number;
  vatRateBps: number;
  amountTtcCents: number;
}

export interface MonthlyTotals {
  sessions: {
    count: number;
    amountTtcCents: number;
    vat: { rateBps: number; amountCents: number }[];
    commissions: { rateBps: number; amountHtCents: number; commissionCents: number }[];
    /** What Lab’s Food offered the clients; absent from statements before 23/12. */
    discountHtCents?: number;
    cesuFeeCents: number;
    netCents: number;
  };
  subscription: StatementCharge[];
}

export interface StatementSnapshot extends MonthlyTotals {
  month: string;
  /** ISO instant. */
  issuedAt: string;
  chef: { name: string; siren: string | null; address: string | null };
}

export const monthOf = (at: Date) => ymd(parisToday(at)).slice(0, 7);

/** The day a month starts on, as kept in a `date` column. */
export const firstDay = (month: string) => new Date(`${month}-01T00:00:00.000Z`);

export function addToMonth(month: string, count: number): string {
  const day = firstDay(month);
  day.setUTCMonth(day.getUTCMonth() + count);
  return ymd(day).slice(0, 7);
}

/** From the first instant of the month to the first of the next, Paris time. */
export const monthRange = (month: string) => ({
  gte: parisMinute(firstDay(month), 0),
  lt: parisMinute(firstDay(addToMonth(month, 1)), 0),
});

const sum = <T>(rows: T[], value: (row: T) => number) =>
  rows.reduce((total, row) => total + value(row), 0);

function byRate<T>(rows: T[], rate: (row: T) => number): [number, T[]][] {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(rate(row), [...(groups.get(rate(row)) ?? []), row]);
  return [...groups].sort(([a], [b]) => b - a);
}

export function monthlyTotals(payouts: PaidPayout[], charges: PaidCharge[]) {
  return {
    sessions: {
      count: payouts.length,
      amountTtcCents: sum(payouts, (p) => p.amountTtcCents),
      vat: byRate(payouts, (p) => p.vatRateBps).map(([rateBps, rows]) => ({
        rateBps,
        amountCents: sum(rows, (p) => p.amountVatCents),
      })),
      commissions: byRate(payouts, (p) => p.commissionRateBps).map(([rateBps, rows]) => ({
        rateBps,
        // On the price before the reduction, as the rate applies.
        amountHtCents: sum(rows, (p) => p.amountHtCents + p.discountHtCents),
        commissionCents: sum(rows, (p) => p.commissionCents + p.discountHtCents),
      })),
      discountHtCents: sum(payouts, (p) => p.discountHtCents),
      cesuFeeCents: sum(payouts, (p) => p.cesuFeeCents),
      netCents: sum(payouts, (p) => p.netCents),
    },
    subscription: charges.map((c) => {
      const amountHtCents = htOf(c.amountTtcCents, c.vatRateBps);
      return {
        id: c.id,
        paidAt: c.paidAt!.toISOString(),
        tierLabel: c.tierLabel,
        plan: c.plan,
        amountHtCents,
        amountVatCents: c.amountTtcCents - amountHtCents,
        vatRateBps: c.vatRateBps,
        amountTtcCents: c.amountTtcCents,
      };
    }),
  } satisfies MonthlyTotals;
}
