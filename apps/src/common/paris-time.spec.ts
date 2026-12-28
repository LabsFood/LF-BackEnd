import { parisMonthOf, parisMonthStart, parisYear, parisYearRange } from './paris-time';

describe('Paris years and months', () => {
  it('counts New Year’s Eve in Paris, not in London', () => {
    const justAfterMidnight = new Date('2026-12-31T23:30:00.000Z');
    expect(parisYear(justAfterMidnight)).toBe(2027);
    const { gte, lt } = parisYearRange(2026);
    expect(gte).toEqual(new Date('2025-12-31T23:00:00.000Z'));
    expect(lt).toEqual(new Date('2026-12-31T23:00:00.000Z'));
    expect(justAfterMidnight < lt).toBe(false);
  });

  it('follows summer time, and passes from one year to the next', () => {
    expect(parisMonthStart(2026, 7)).toEqual(new Date('2026-06-30T22:00:00.000Z'));
    expect(parisMonthStart(2026, 12, 1)).toEqual(new Date('2026-12-31T23:00:00.000Z'));
    expect(parisMonthOf(new Date('2026-06-30T22:30:00.000Z'))).toEqual(
      new Date('2026-06-30T22:00:00.000Z'),
    );
  });
});
