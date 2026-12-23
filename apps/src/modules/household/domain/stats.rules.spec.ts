import { inMonthOf, savedProducts, type StatSession, statsOf } from './stats.rules';

const at = (iso: string) => new Date(iso);
const now = at('2026-12-22T10:00:00Z');
const mark = (over: object) => ({
  name: 'Riz',
  unit: 'g',
  qty: 300,
  alreadyHave: true,
  comment: null,
  ...over,
});
const session = (over: Partial<StatSession> = {}): StatSession => ({
  startsAt: at('2026-12-14T09:00:00Z'),
  amountTtc: 15000,
  amountAfterTax: 7500,
  marks: [],
  dishes: [
    {
      mealId: 'a',
      portions: 4,
      storage: { days: 3 },
      eatenAt: at('2026-12-15T19:00:00Z'),
    },
    {
      mealId: 'b',
      portions: 4,
      storage: { days: 3 },
      eatenAt: at('2026-12-19T19:00:00Z'),
    },
  ],
  ...over,
});
const stats = (sessions: StatSession[]) =>
  statsOf(sessions, { vatRateBps: 1000, others: [], now });

describe('Mes statistiques', () => {
  it('adds up time, money and meals', () => {
    expect(stats([session(), session()])).toMatchObject({
      sessions: 2,
      hoursSaved: 4,
      taxCreditCents: 15000,
      mealPrice: { ttcCents: 938, htCents: 853, vatCents: 85, vatRateBps: 1000 },
      homemadeMeals: 16,
      differentRecipes: 2,
    });
  });

  it('counts a dish eaten after its date against the total only', () => {
    expect(stats([session()]).eatenInTime).toEqual({ count: 1, total: 2 });
  });

  it('says nothing about time when nothing was ever marked', () => {
    const dishes = session().dishes.map((dish) => ({ ...dish, eatenAt: null }));
    expect(
      statsOf([session({ dishes })], {
        vatRateBps: 1000,
        others: [],
        now: at('2027-01-20T10:00:00Z'),
      }).eatenInTime,
    ).toBeNull();
  });

  it('weighs what was at home, and only counts the pieces', () => {
    expect(
      savedProducts([
        mark({}),
        mark({ unit: 'kg', qty: 1.2 }),
        mark({ unit: 'cl', qty: 20 }),
        mark({ unit: 'piece', qty: 3 }),
        mark({ alreadyHave: false, haveQty: 50 }),
        mark({ alreadyHave: false }),
      ]),
    ).toEqual({ grams: 1750, pieces: 1 });
  });

  it('has no price of a meal without a meal', () => {
    expect(stats([]).mealPrice).toBeNull();
  });

  it('reads the month on the Paris calendar', () => {
    expect(inMonthOf(at('2026-11-30T23:30:00Z'), now)).toBe(true);
    expect(inMonthOf(at('2026-11-30T22:30:00Z'), now)).toBe(false);
  });
});
