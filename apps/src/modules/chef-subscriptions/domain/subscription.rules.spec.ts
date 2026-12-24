import { DEFAULT_CHEF_TIER_GRID } from '../../platform-settings/chef-tier-grid';
import {
  addMonths,
  monthsLeft,
  nextPeriodEnd,
  planChange,
  type SubscriptionState,
  unusedCredit,
} from './subscription.rules';

const d = (iso: string) => new Date(`${iso}T10:00:00Z`);
const grid = { ...DEFAULT_CHEF_TIER_GRID, active: true };
const NOW = d('2027-01-16');

const PILOTE: SubscriptionState = {
  tier: 'tier_1',
  plan: null,
  billed: false,
  priceTtcCents: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  commitmentEndsAt: null,
};
const ATELIER: SubscriptionState = {
  tier: 'tier_2',
  plan: 'committed',
  billed: true,
  priceTtcCents: 2999,
  currentPeriodStart: d('2027-01-01'),
  currentPeriodEnd: d('2027-02-01'),
  commitmentEndsAt: d('2028-01-01'),
};

describe('months', () => {
  it('stays on the last day of a shorter month, then comes back', () => {
    const anchor = d('2027-01-31');
    expect(addMonths(anchor, 1)).toEqual(d('2027-02-28'));
    expect(nextPeriodEnd(anchor, d('2027-02-28'))).toEqual(d('2027-03-31'));
  });

  it('counts the months of commitment not paid yet', () => {
    expect(monthsLeft(d('2027-01-01'), d('2027-02-01'), d('2028-01-01'))).toBe(11);
    expect(monthsLeft(d('2027-01-01'), d('2028-01-01'), d('2028-01-01'))).toBe(0);
    expect(monthsLeft(d('2027-01-01'), d('2027-02-01'), null)).toBe(0);
  });

  it('gives back the unused days, never more than the month', () => {
    expect(unusedCredit(ATELIER, NOW)).toBe(Math.round((2999 * 16) / 31));
    expect(unusedCredit(ATELIER, d('2027-01-01'))).toBe(2999);
    expect(unusedCredit(ATELIER, d('2027-02-03'))).toBe(0);
  });
});

describe('planChange', () => {
  it('starts a subscription at full price, committed for 12 months', () => {
    expect(planChange(grid, PILOTE, { tier: 'tier_2', plan: 'committed' }, NOW)).toEqual({
      when: 'on_payment',
      kind: 'start',
      monthlyTtcCents: 2999,
      creditTtcCents: 0,
      amountTtcCents: 2999,
      commitmentEndsAt: d('2028-01-16'),
    });
  });

  it('goes up at once, less the rest of the month', () => {
    const change = planChange(grid, ATELIER, { tier: 'tier_3', plan: 'committed' }, NOW);
    expect(change).toMatchObject({
      when: 'on_payment',
      kind: 'upgrade',
      creditTtcCents: 1548,
      amountTtcCents: 7999 - 1548,
      commitmentEndsAt: d('2028-01-16'),
    });
  });

  it('does not let a commitment be left by going up without one', () => {
    expect(planChange(grid, ATELIER, { tier: 'tier_3', plan: 'monthly' }, NOW)).toEqual({
      refused: 'COMMITMENT_RUNNING',
    });
  });

  it('goes down at the end of the commitment, or of the month without one', () => {
    const down = { tier: 'tier_1' as const, plan: null };
    expect(planChange(grid, ATELIER, down, NOW)).toMatchObject({
      when: 'scheduled',
      at: ATELIER.commitmentEndsAt,
      monthlyTtcCents: 0,
    });
    const monthly = { ...ATELIER, plan: 'monthly' as const, commitmentEndsAt: null };
    expect(planChange(grid, monthly, down, NOW)).toMatchObject({
      when: 'scheduled',
      at: ATELIER.currentPeriodEnd,
    });
    // The 12 months are over: month by month from then on.
    expect(
      planChange(grid, { ...ATELIER, commitmentEndsAt: d('2027-01-01') }, down, NOW),
    ).toMatchObject({ at: ATELIER.currentPeriodEnd });
  });

  it('commits on the same tier from the next month', () => {
    const monthly = { ...ATELIER, plan: 'monthly' as const, commitmentEndsAt: null };
    expect(planChange(grid, monthly, { tier: 'tier_2', plan: 'committed' }, NOW)).toEqual(
      {
        when: 'scheduled',
        at: d('2027-02-01'),
        monthlyTtcCents: 2999,
        commitmentEndsAt: d('2028-02-01'),
      },
    );
  });

  it('lets a tier an admin gave be left at once, or subscribed to', () => {
    const given = { ...PILOTE, tier: 'tier_2' as const, plan: 'committed' as const };
    expect(planChange(grid, given, { tier: 'tier_1', plan: null }, NOW)).toEqual({
      when: 'now',
    });
    expect(
      planChange(grid, given, { tier: 'tier_2', plan: 'committed' }, NOW),
    ).toMatchObject({ when: 'on_payment', kind: 'start', amountTtcCents: 2999 });
  });

  it('refuses the plan they have, and tier 4', () => {
    expect(planChange(grid, ATELIER, { tier: 'tier_2', plan: 'committed' }, NOW)).toEqual(
      {
        refused: 'SUBSCRIPTION_UNCHANGED',
      },
    );
    expect(planChange(grid, PILOTE, { tier: 'tier_1', plan: null }, NOW)).toEqual({
      refused: 'SUBSCRIPTION_UNCHANGED',
    });
    expect(
      planChange(
        grid,
        { ...PILOTE, tier: 'tier_4' },
        { tier: 'tier_2', plan: 'monthly' },
        NOW,
      ),
    ).toEqual({ refused: 'TIER_NOT_SELF_SERVE' });
  });
});
