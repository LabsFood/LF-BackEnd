import {
  DEFAULT_FREEZE_DELAYS,
  frozenSince,
  isMenuFrozen,
  menuFreeze,
  setFreezeDelays,
} from './menu-freeze.rules';

describe('menu freeze (Recettes lot 3, LF-0269)', () => {
  const startsAt = new Date('2026-11-20T09:00:00.000Z');

  it('freezes 72 hours before the start', () => {
    expect(frozenSince(startsAt)).toEqual(new Date('2026-11-17T09:00:00.000Z'));
  });

  it('is open until the last millisecond before, frozen from then on', () => {
    expect(isMenuFrozen(startsAt, new Date('2026-11-17T08:59:59.999Z'))).toBe(false);
    expect(isMenuFrozen(startsAt, new Date('2026-11-17T09:00:00.000Z'))).toBe(true);
    expect(isMenuFrozen(startsAt, new Date('2026-11-19T09:00:00.000Z'))).toBe(true);
  });

  it('exposes both fields a booking view shows', () => {
    expect(menuFreeze(startsAt, new Date('2026-11-10T00:00:00.000Z'))).toEqual({
      menuFrozen: false,
      frozenSince: new Date('2026-11-17T09:00:00.000Z'),
    });
  });
});

describe('a prestation confirmed late (MajorD, 15/12)', () => {
  const startsAt = new Date('2026-11-20T09:00:00.000Z');
  const confirmed = (iso: string) => ({ startsAt, concludedAt: new Date(iso) });

  it('keeps the usual 72 hours when confirmed early', () => {
    expect(frozenSince(confirmed('2026-11-01T09:00:00.000Z'))).toEqual(
      new Date('2026-11-17T09:00:00.000Z'),
    );
  });

  it('keeps 24 hours after its confirmation to change its dishes', () => {
    const late = confirmed('2026-11-18T09:00:00.000Z');
    expect(frozenSince(late)).toEqual(new Date('2026-11-19T09:00:00.000Z'));
    expect(isMenuFrozen(late, new Date('2026-11-18T20:00:00.000Z'))).toBe(false);
  });

  it('freezes 12 hours before the start at the latest', () => {
    expect(frozenSince(confirmed('2026-11-19T15:00:00.000Z'))).toEqual(
      new Date('2026-11-19T21:00:00.000Z'),
    );
  });

  it('falls back on the creation when no contract was concluded', () => {
    expect(
      frozenSince({
        startsAt,
        concludedAt: null,
        createdAt: new Date('2026-11-18T09:00:00.000Z'),
      }),
    ).toEqual(new Date('2026-11-19T09:00:00.000Z'));
  });
});

describe('delays changed from the notebooks', () => {
  afterEach(() => setFreezeDelays(DEFAULT_FREEZE_DELAYS));

  it('freezes with the delays in force', () => {
    setFreezeDelays({ ...DEFAULT_FREEZE_DELAYS, menuFreezeHours: 48 });
    expect(frozenSince(new Date('2026-11-20T09:00:00.000Z'))).toEqual(
      new Date('2026-11-18T09:00:00.000Z'),
    );
  });
});
