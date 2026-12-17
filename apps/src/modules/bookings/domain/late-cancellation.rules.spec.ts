import {
  FULL_SHARE_BPS,
  HALF_SHARE_BPS,
  lateCancellationTerms,
  lateShareBps,
  type LateCancellationInput,
} from './late-cancellation.rules';

const H = 60 * 60 * 1000;
const STARTS = new Date('2027-01-20T09:00:00.000Z');
const at = (hoursBefore: number) => new Date(STARTS.getTime() - hoursBefore * H);
const booking = (over: Partial<LateCancellationInput> = {}): LateCancellationInput => ({
  status: 'confirmed',
  startsAt: STARTS,
  priceTtcCents: 22_000,
  vatRateBps: 1000,
  withdrawalOpen: false,
  ...over,
});

describe('lateShareBps', () => {
  it('is free before the lock, half until 24 h, all of it after', () => {
    expect(lateShareBps(STARTS, at(49))).toBe(0);
    expect(lateShareBps(STARTS, at(48))).toBe(HALF_SHARE_BPS);
    expect(lateShareBps(STARTS, at(25))).toBe(HALF_SHARE_BPS);
    expect(lateShareBps(STARTS, at(24))).toBe(FULL_SHARE_BPS);
    expect(lateShareBps(STARTS, at(-1))).toBe(FULL_SHARE_BPS);
  });
});

describe('lateCancellationTerms', () => {
  it('charges the client half the price between 48 h and 24 h, VAT detailed', () => {
    expect(lateCancellationTerms(booking(), 'client', at(30))).toEqual({
      charge: true,
      shareBps: 5000,
      baseCents: 22_000,
      amountTtcCents: 11_000,
      vatRateBps: 1000,
      amountHtCents: 10_000,
      amountVatCents: 1000,
    });
  });

  it('owes nothing when the batch cooker cancels (MajorD 17/12)', () => {
    expect(lateCancellationTerms(booking(), 'chef', at(10))).toEqual({
      charge: false,
      reason: 'BY_CHEF',
    });
  });

  it('takes the VAT rate from the data', () => {
    const terms = lateCancellationTerms(booking({ vatRateBps: 2000 }), 'client', at(10));
    expect(terms).toMatchObject({ amountHtCents: 18_333, amountVatCents: 3_667 });
  });

  it('owes nothing before the lock, on a pending booking or for an admin', () => {
    expect(lateCancellationTerms(booking(), 'client', at(60))).toEqual({
      charge: false,
      reason: 'BEFORE_LOCK',
    });
    expect(
      lateCancellationTerms(booking({ status: 'pending' }), 'client', at(10)),
    ).toEqual({
      charge: false,
      reason: 'NOT_CONFIRMED',
    });
    expect(lateCancellationTerms(booking(), 'admin', at(10))).toEqual({
      charge: false,
      reason: 'BY_ADMIN',
    });
  });

  it('spares a client who can still withdraw', () => {
    expect(
      lateCancellationTerms(booking({ withdrawalOpen: true }), 'client', at(10)),
    ).toEqual({
      charge: false,
      reason: 'WITHDRAWAL_OPEN',
    });
  });

  it('charges nothing on a free prestation', () => {
    expect(
      lateCancellationTerms(booking({ priceTtcCents: 0 }), 'client', at(10)),
    ).toEqual({
      charge: false,
      reason: 'NOTHING_TO_SHARE',
    });
  });
});
