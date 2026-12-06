import { eatBeforeView, proposedEatBefore, sessionDay } from './eat-before.rules';

describe('« à manger avant » (Recettes lot 3, LF-0270, LF-0271)', () => {
  // 09:00 in Paris, winter time.
  const startsAt = new Date('2026-11-20T08:00:00.000Z');
  const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

  it('counts from the Paris day of the prestation', () => {
    expect(sessionDay(new Date('2026-11-19T23:30:00.000Z'))).toEqual(day('2026-11-20'));
  });

  it('is the day plus the fridge days of the pinned recipe', () => {
    expect(proposedEatBefore(startsAt, { method: 'fridge', days: 3 })).toEqual(
      day('2026-11-23'),
    );
    expect(proposedEatBefore(startsAt, null)).toBeNull();
    expect(proposedEatBefore(startsAt, { days: 'trois' })).toBeNull();
  });

  it('is always computed (06/12), and alerts past the threshold', () => {
    expect(eatBeforeView(startsAt, { days: 3 }, 4)).toEqual({
      date: '2026-11-23',
      proposed: '2026-11-23',
      setByChef: false,
      setAt: null,
      fridgeDays: 3,
      fridgeAlert: false,
    });
    expect(eatBeforeView(startsAt, { days: 5 }, 4)).toMatchObject({
      date: '2026-11-25',
      fridgeDays: 5,
      fridgeAlert: true,
    });
  });

  it('has no date when the recipe gives no fridge days', () => {
    expect(eatBeforeView(startsAt, null, 4)).toMatchObject({
      date: null,
      fridgeDays: null,
      fridgeAlert: false,
    });
  });
});
