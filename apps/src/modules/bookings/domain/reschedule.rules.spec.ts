import {
  decisionRefusal,
  rescheduleCheck,
  rescheduleExpiry,
  rescheduleWindow,
  type RescheduleContext,
} from './reschedule.rules';

const NOW = new Date('2030-03-10T12:00:00Z');
const hoursAhead = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
const daysAhead = (d: number) => hoursAhead(d * 24);

const ctx = (over: Partial<RescheduleContext> = {}): RescheduleContext => ({
  status: 'confirmed',
  currentStart: daysAhead(7),
  newStart: daysAhead(10),
  now: NOW,
  side: 'client',
  accepted: [],
  ...over,
});

describe('rescheduleCheck, an ordinary move (lot 1)', () => {
  it('moves a confirmed prestation more than 48 h away to a time more than 48 h away', () => {
    expect(rescheduleCheck(ctx())).toEqual({ kind: 'standard' });
  });

  it('refuses a new start inside 48 h, and anything not confirmed', () => {
    expect(rescheduleCheck(ctx({ newStart: hoursAhead(47) }))).toEqual({
      refusal: 'BOOKING_NOT_RESCHEDULABLE',
    });
    for (const status of ['pending', 'shopping', 'cancelled', 'disputed'] as const) {
      expect(rescheduleCheck(ctx({ status }))).toEqual({
        refusal: 'BOOKING_NOT_RESCHEDULABLE',
      });
    }
  });

  it('goes at most 30 days after the first date, counted before any move', () => {
    expect(rescheduleCheck(ctx({ newStart: daysAhead(37) }))).toEqual({
      kind: 'standard',
    });
    expect(rescheduleCheck(ctx({ newStart: daysAhead(38) }))).toEqual({
      refusal: 'RESCHEDULE_OUT_OF_WINDOW',
    });
    const moved = [
      { proposedByRole: 'chef', kind: 'standard', fromStartsAt: daysAhead(3) },
    ];
    expect(
      rescheduleCheck(
        ctx({ currentStart: daysAhead(7), newStart: daysAhead(34), accepted: moved }),
      ),
    ).toEqual({ refusal: 'RESCHEDULE_OUT_OF_WINDOW' });
  });

  it('allows one accepted move per side', () => {
    const moved = [
      { proposedByRole: 'client', kind: 'standard', fromStartsAt: daysAhead(5) },
    ];
    expect(rescheduleCheck(ctx({ accepted: moved }))).toEqual({
      refusal: 'RESCHEDULE_LIMIT_REACHED',
    });
    expect(rescheduleCheck(ctx({ accepted: moved, side: 'chef' }))).toEqual({
      kind: 'standard',
    });
  });
});

describe('rescheduleCheck, a late move (lot 2)', () => {
  const late = (over: Partial<RescheduleContext> = {}) =>
    ctx({ currentStart: hoursAhead(30), newStart: daysAhead(5), ...over });

  it('moves inside the 48 h until 2 h before', () => {
    expect(rescheduleCheck(late())).toEqual({ kind: 'late' });
    expect(rescheduleCheck(late({ currentStart: hoursAhead(2) }))).toEqual({
      refusal: 'RESCHEDULE_TOO_LATE',
    });
  });

  it('goes at most 14 days after the first date, 3 once the groceries are bought', () => {
    expect(rescheduleCheck(late({ newStart: daysAhead(16) }))).toEqual({
      refusal: 'RESCHEDULE_OUT_OF_WINDOW',
    });
    expect(
      rescheduleCheck(late({ newStart: daysAhead(5), groceriesBought: true })),
    ).toEqual({
      refusal: 'RESCHEDULE_OUT_OF_WINDOW',
    });
    expect(
      rescheduleCheck(late({ newStart: daysAhead(4), groceriesBought: true })),
    ).toEqual({
      kind: 'late',
    });
  });

  it('allows a single late move, whoever asked, beside the ordinary ones', () => {
    const lateDone = [
      { proposedByRole: 'chef', kind: 'late', fromStartsAt: hoursAhead(-20) },
    ];
    expect(rescheduleCheck(late({ accepted: lateDone }))).toEqual({
      refusal: 'RESCHEDULE_LIMIT_REACHED',
    });
    const standardDone = [
      { proposedByRole: 'client', kind: 'standard', fromStartsAt: daysAhead(-3) },
    ];
    expect(
      rescheduleCheck(late({ accepted: standardDone, newStart: daysAhead(5) })),
    ).toEqual({
      kind: 'late',
    });
  });
});

describe('rescheduleCheck, after the team moved it', () => {
  const team = (from: Date) => ({
    proposedByRole: 'admin',
    kind: 'standard',
    fromStartsAt: from,
  });

  it('never uses up a side’s move', () => {
    const accepted = [team(daysAhead(3)), team(daysAhead(5))];
    expect(rescheduleCheck(ctx({ accepted }))).toEqual({ kind: 'standard' });
    expect(
      rescheduleCheck(
        ctx({ accepted, currentStart: hoursAhead(30), newStart: daysAhead(3) }),
      ),
    ).toEqual({ kind: 'late' });
  });

  it('counts the window again from the date the team set', () => {
    const accepted = [
      { proposedByRole: 'client', kind: 'standard', fromStartsAt: daysAhead(-40) },
      team(daysAhead(-10)),
    ];
    expect(
      rescheduleCheck(ctx({ accepted, side: 'chef', newStart: daysAhead(15) })),
    ).toEqual({
      kind: 'standard',
    });
  });
});

describe('rescheduleWindow', () => {
  const base = { status: 'confirmed' as const, now: NOW, accepted: [] };

  it('opens the first whole hour past 48 h, until 30 days after the first date', () => {
    expect(rescheduleWindow({ ...base, currentStart: daysAhead(7) })).toEqual({
      kind: 'standard',
      earliest: hoursAhead(49),
      latest: daysAhead(37),
    });
  });

  it('inside the 48 h: from 2 h on, 14 days, 3 once the groceries are bought', () => {
    expect(rescheduleWindow({ ...base, currentStart: hoursAhead(30) })).toEqual({
      kind: 'late',
      earliest: hoursAhead(3),
      latest: new Date(hoursAhead(30).getTime() + 14 * 86_400_000),
    });
    expect(
      rescheduleWindow({ ...base, currentStart: hoursAhead(30), groceriesBought: true })
        ?.latest,
    ).toEqual(new Date(hoursAhead(30).getTime() + 3 * 86_400_000));
  });

  it('is closed 2 h before the start, and on anything not confirmed', () => {
    expect(rescheduleWindow({ ...base, currentStart: hoursAhead(2) })).toBeNull();
    expect(
      rescheduleWindow({ ...base, status: 'pending', currentStart: daysAhead(7) }),
    ).toBeNull();
  });
});

describe('rescheduleExpiry', () => {
  it('gives 48 h to an ordinary move, cut short to 48 h before the start', () => {
    expect(rescheduleExpiry(NOW, daysAhead(7))).toEqual(hoursAhead(48));
    expect(rescheduleExpiry(NOW, hoursAhead(60))).toEqual(hoursAhead(12));
  });

  it('gives 12 h to a late move, cut short to 2 h before the start', () => {
    expect(rescheduleExpiry(NOW, hoursAhead(30), 'late')).toEqual(hoursAhead(12));
    expect(rescheduleExpiry(NOW, hoursAhead(8), 'late')).toEqual(hoursAhead(6));
  });
});

describe('decisionRefusal', () => {
  it('lets the other side confirm or decline, and the proposer withdraw', () => {
    expect(decisionRefusal('client', 'chef', 'accepted')).toBeNull();
    expect(decisionRefusal('chef', 'client', 'declined')).toBeNull();
    expect(decisionRefusal('chef', 'chef', 'withdrawn')).toBeNull();
  });

  it('refuses a proposer confirming their own, or withdrawing the other’s', () => {
    expect(decisionRefusal('chef', 'chef', 'accepted')).toBe('RESCHEDULE_OWN_PROPOSAL');
    expect(decisionRefusal('client', 'chef', 'withdrawn')).toBe('RESCHEDULE_NOT_YOURS');
  });
});
