import { dishEstimate, menuEstimate, withinBudget } from './estimate.rules';

const run = (receiptsCents: number, portions: number, ...mealIds: string[]) => ({
  receiptsCents,
  portions,
  mealIds,
});

describe('groceries estimate, from real receipts only', () => {
  it('says nothing under three sessions', () => {
    expect(dishEstimate([run(4000, 12, 'a'), run(4200, 12, 'a')], 'a', 3)).toBeNull();
    expect(menuEstimate([], ['a'], 3)).toBeNull();
    expect(withinBudget(null, 4500)).toBeNull();
  });

  it('gives a range in whole euros, never a single price', () => {
    const runs = [run(4800, 12), run(5400, 12), run(6000, 12), run(0, 12)];
    expect(dishEstimate(runs, 'a', 3)).toEqual({
      lowCents: 1200,
      highCents: 1500,
      sessions: 3,
    });
    const flat = [run(4800, 12), run(4800, 12), run(4800, 12)];
    expect(dishEstimate(flat, 'a', 3)).toMatchObject({ lowCents: 1200, highCents: 1300 });
  });

  it('reads the sessions that cooked the dish when there are enough', () => {
    const runs = [
      ...[2400, 2400, 2400].map((cents) => run(cents, 12, 'dal')),
      ...[9600, 9600, 9600].map((cents) => run(cents, 12, 'saumon')),
    ];
    expect(dishEstimate(runs, 'dal', 3)?.highCents).toBe(700);
    expect(dishEstimate(runs, 'saumon', 3)?.lowCents).toBe(2400);
  });

  it('adds the dishes up, and holds a budget on the high end', () => {
    const runs = [run(4800, 12), run(5400, 12), run(6000, 12)];
    const week = menuEstimate(runs, ['a', 'b', 'c'], 3);
    expect(week).toEqual({ lowCents: 3600, highCents: 4500, sessions: 3 });
    expect(withinBudget(week, 4500)).toBe(true);
    expect(withinBudget(week, 4400)).toBe(false);
  });
});
