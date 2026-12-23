import { eatenInTime, fridgeState, shownGone, urgencyOf, lastDay } from './fridge.rules';

const at = (iso: string) => new Date(iso);
/** Cooked Monday 14 December, keeps three days: good until the 17th. */
const row = (eatenAt: string | null = null, storage: unknown = { days: 3 }) => ({
  startsAt: at('2026-12-14T09:00:00Z'),
  storage,
  eatenAt: eatenAt ? at(eatenAt) : null,
});
const day = (state: ReturnType<typeof fridgeState>) =>
  'on' in state ? `${state.state} ${state.on.toISOString().slice(0, 10)}` : state.state;

describe('Mon frigo', () => {
  it('keeps a dish until it is marked, and says the day it was eaten', () => {
    expect(day(fridgeState(row(), [], at('2026-12-16T08:00:00Z')))).toBe('in');
    // 23:30 UTC on the 15th is already the 16th in Paris.
    expect(
      day(fridgeState(row('2026-12-15T23:30:00Z'), [], at('2026-12-16T08:00:00Z'))),
    ).toBe('eaten 2026-12-16');
  });

  it('keeps a dish past its date until something takes it out, a week at most', () => {
    expect(day(fridgeState(row(), [], at('2026-12-23T08:00:00Z')))).toBe('in');
    expect(day(fridgeState(row(), [], at('2026-12-24T08:00:00Z')))).toBe(
      'removed 2026-12-24',
    );
  });

  it('takes it out when the next session is booked, only if its date is past', () => {
    const booked = (createdAt: string, startsAt = '2027-01-10T09:00:00Z') => [
      { createdAt: at(createdAt), startsAt: at(startsAt) },
    ];
    const now = at('2026-12-20T08:00:00Z');
    expect(day(fridgeState(row(), booked('2026-12-19T10:00:00Z'), now))).toBe(
      'removed 2026-12-19',
    );
    // Booked while the dish was still good: it stays.
    expect(day(fridgeState(row(), booked('2026-12-15T10:00:00Z'), now))).toBe('in');
    // …until that session takes place.
    expect(
      day(
        fridgeState(row(), booked('2026-12-15T10:00:00Z', '2026-12-19T09:00:00Z'), now),
      ),
    ).toBe('removed 2026-12-19');
  });

  it('counts from the session when the recipe gives no days', () => {
    const undated = row(null, null);
    expect(lastDay(undated)).toBeNull();
    expect(day(fridgeState(undated, [], at('2026-12-20T08:00:00Z')))).toBe('in');
    expect(day(fridgeState(undated, [], at('2026-12-21T08:00:00Z')))).toBe(
      'removed 2026-12-21',
    );
    // Booking again the next day must not empty the fridge: no date is past.
    const again = [{ createdAt: at('2026-12-15T10:00:00Z'), startsAt: at('2027-01-10') }];
    expect(day(fridgeState(undated, again, at('2026-12-16T08:00:00Z')))).toBe('in');
  });

  it('warns today and tomorrow, then says the date is past', () => {
    const last = lastDay(row());
    expect(urgencyOf(last, at('2026-12-15T10:00:00Z'))).toBe('ok');
    expect(urgencyOf(last, at('2026-12-16T10:00:00Z'))).toBe('soon');
    expect(urgencyOf(last, at('2026-12-17T10:00:00Z'))).toBe('soon');
    expect(urgencyOf(last, at('2026-12-18T10:00:00Z'))).toBe('late');
    expect(urgencyOf(null, at('2026-12-18T10:00:00Z'))).toBeNull();
  });

  it('forgets after sixty days', () => {
    const now = at('2026-12-31T10:00:00Z');
    expect(shownGone(at('2026-11-01T00:00:00Z'), now)).toBe(true);
    expect(shownGone(at('2026-10-31T00:00:00Z'), now)).toBe(false);
  });

  it('counts as eaten in time up to the date itself', () => {
    expect(eatenInTime(row('2026-12-17T20:00:00Z'))).toBe(true);
    expect(eatenInTime(row('2026-12-18T08:00:00Z'))).toBe(false);
    expect(eatenInTime(row())).toBe(false);
  });
});
