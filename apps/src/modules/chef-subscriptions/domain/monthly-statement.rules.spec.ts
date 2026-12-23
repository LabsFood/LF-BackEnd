import {
  addToMonth,
  monthlyTotals,
  monthOf,
  monthRange,
  type PaidPayout,
} from './monthly-statement.rules';

const payout = (over: Partial<PaidPayout> = {}): PaidPayout => ({
  paidAt: new Date('2026-12-10T10:00:00Z'),
  amountTtcCents: 27500,
  amountHtCents: 25000,
  amountVatCents: 2500,
  vatRateBps: 1000,
  commissionRateBps: 2000,
  commissionCents: 5000,
  discountHtCents: 0,
  cesuFeeCents: 0,
  netCents: 20000,
  ...over,
});

describe('monthly statement', () => {
  it('cuts the months at midnight in Paris', () => {
    expect(monthOf(new Date('2026-12-31T22:59:59Z'))).toBe('2026-12');
    expect(monthOf(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01');
    expect(monthRange('2026-12')).toEqual({
      gte: new Date('2026-11-30T23:00:00Z'),
      lt: new Date('2026-12-31T23:00:00Z'),
    });
    expect(addToMonth('2027-01', -1)).toBe('2026-12');
  });

  it('adds up the month, one line per commission rate, and stays balanced', () => {
    const { sessions } = monthlyTotals(
      [
        payout(),
        payout({ commissionRateBps: 800, commissionCents: 2000, netCents: 23000 }),
        payout({ cesuFeeCents: 2000, netCents: 18000 }),
      ],
      [],
    );
    expect(sessions).toEqual({
      count: 3,
      discountHtCents: 0,
      amountTtcCents: 82500,
      vat: [{ rateBps: 1000, amountCents: 7500 }],
      commissions: [
        { rateBps: 2000, amountHtCents: 50000, commissionCents: 10000 },
        { rateBps: 800, amountHtCents: 25000, commissionCents: 2000 },
      ],
      cesuFeeCents: 2000,
      netCents: 61000,
    });
    expect(82500 - 7500 - 12000 - 2000).toBe(sessions.netCents);
  });

  it('splits each subscription payment into HT and VAT at its own rate', () => {
    const { subscription } = monthlyTotals(
      [],
      [
        {
          id: 'c1',
          paidAt: new Date('2026-12-05T10:00:00Z'),
          tierLabel: 'Atelier',
          plan: 'committed',
          amountTtcCents: 2999,
          vatRateBps: 2000,
        },
      ],
    );
    expect(subscription).toEqual([
      {
        id: 'c1',
        paidAt: '2026-12-05T10:00:00.000Z',
        tierLabel: 'Atelier',
        plan: 'committed',
        amountHtCents: 2499,
        amountVatCents: 500,
        vatRateBps: 2000,
        amountTtcCents: 2999,
      },
    ]);
  });
});
