import { commissionForPayment, type CommissionPolicyDb } from './commission-policy';
import {
  assertPayable,
  paymentConsentGaps,
  commissionBlockApplies,
  paymentPhase,
  type ContractedBooking,
} from './payment-rules';

const NOW = new Date('2026-10-13T12:00:00Z');
const before = new Date('2026-10-13T11:00:00Z');
const after = new Date('2026-10-14T09:00:00Z');

/** A booking made before the CGV V1: no box is asked of it. */
const signed: ContractedBooking = {
  startsAt: after,
  createdAt: NOW,
  shoppingByClient: true,
  contractVersion: null,
  cgvAcceptedAt: null,
  deboursMandateAcceptedAt: null,
  earlyExecutionRequestedAt: null,
  serviceOffer: { shoppingIncluded: false },
};

describe('paymentPhase', () => {
  it('a confirmed prestation is paid after it took place', () => {
    expect(paymentPhase({ status: 'confirmed', endsAt: after }, NOW)).toBe('not_due');
    expect(paymentPhase({ status: 'confirmed', endsAt: before }, NOW)).toBe('due');
  });

  it('a pending booking is paid at once: paying is what confirms it', () => {
    expect(paymentPhase({ status: 'pending', endsAt: after }, NOW)).toBe('due');
  });

  it('a proposal is not paid before the client accepts it (15/12)', () => {
    expect(
      paymentPhase({ status: 'pending', endsAt: before, proposalAcceptBy: after }, NOW),
    ).toBe('not_due');
  });

  it('a CGV V1 request is never paid while the batch cooker has not accepted it', () => {
    expect(
      paymentPhase({ status: 'pending', endsAt: before, paymentMethod: 'cb' }, NOW),
    ).toBe('not_due');
  });

  it('an accepted card booking made on short notice is due at acceptance (7.3)', () => {
    const accepted = { status: 'confirmed' as const, endsAt: after, startsAt: after };
    expect(
      paymentPhase({ ...accepted, paymentMethod: 'cb', acceptedAt: before }, NOW),
    ).toBe('due');
    expect(
      paymentPhase({ ...accepted, paymentMethod: 'cesu', acceptedAt: before }, NOW),
    ).toBe('not_due');
  });

  it('a cancelled booking is never paid', () => {
    expect(paymentPhase({ status: 'cancelled', endsAt: before }, NOW)).toBe('cancelled');
  });

  it('says why a booking cannot be paid', () => {
    expect(() =>
      assertPayable({ ...signed, status: 'confirmed', endsAt: after }, NOW),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'BOOKING_NOT_DUE' }),
      }),
    );
    expect(() => assertPayable({ ...signed, status: 'cancelled' }, NOW)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'BOOKING_CANCELLED' }),
      }),
    );
    expect(() => assertPayable({ ...signed, status: 'completed' }, NOW)).not.toThrow();
    // FLOW-03 §3: a dispute blocks payment, even once the prestation is over.
    expect(() =>
      assertPayable({ ...signed, status: 'disputed', endsAt: before }, NOW),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'BOOKING_DISPUTED' }),
      }),
    );
  });

  it('lists the boxes the payment screen shows before the first click', () => {
    const later = new Date('2026-12-01T12:00:00Z');
    const v1 = {
      ...signed,
      createdAt: later,
      startsAt: new Date('2026-12-05T12:00:00Z'),
    };
    expect(paymentConsentGaps(v1, later)).toEqual(['CGV', 'EARLY_EXECUTION']);
    expect(paymentConsentGaps(signed, later)).toEqual([]);
  });

  it('refuses to take money on a CGV V1 booking whose boxes are missing', () => {
    const later = new Date('2026-12-01T12:00:00Z');
    const v1 = { ...signed, status: 'pending' as const, createdAt: later };
    expect(() =>
      assertPayable({ ...v1, startsAt: new Date('2026-12-30T12:00:00Z') }, later),
    ).toThrow(
      expect.objectContaining({
        status: 409,
        response: expect.objectContaining({
          code: 'CONTRACT_CONSENT_REQUIRED',
          missing: ['CGV'],
        }),
      }),
    );
    // Paying now concludes the contract now: a start inside 14 days needs the request.
    expect(() =>
      assertPayable(
        { ...v1, cgvAcceptedAt: later, startsAt: new Date('2026-12-05T12:00:00Z') },
        later,
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ missing: ['EARLY_EXECUTION'] }),
      }),
    );
    expect(() =>
      assertPayable(
        {
          ...v1,
          cgvAcceptedAt: later,
          earlyExecutionRequestedAt: later,
          startsAt: new Date('2026-12-05T12:00:00Z'),
        },
        later,
      ),
    ).not.toThrow();
  });

  it('a cook’s unpaid commission only blocks payments that open new work', () => {
    expect(commissionBlockApplies({ status: 'pending' })).toBe(true);
    expect(commissionBlockApplies({ status: 'confirmed' })).toBe(false);
  });
});

describe('commissionForPayment', () => {
  const RATES = { rateBps: 1500, vatRateBps: 2000 };
  const db = (offer: object | null, setting: unknown = null) =>
    ({
      quote: {
        findUnique: jest.fn().mockResolvedValue(offer ? { offers: [offer] } : null),
      },
      platformSetting: {
        findUnique: jest
          .fn()
          .mockResolvedValue(setting === null ? null : { value: setting }),
      },
    }) as unknown as CommissionPolicyDb;

  // Net 170 € priced at 15 %: the client pays 200 €, Lab's Food keeps 30 €.
  const OFFER = { netCents: 17_000, clientPriceCents: 20_000, commissionBps: 1500 };

  const BOOKING = { id: 'b1', commissionBps: null };

  it('keeps the rate of the booking, whatever the platform charges now', async () => {
    const booked = { ...BOOKING, commissionBps: 800 };

    const commission = await commissionForPayment(db(null, 4000), booked, 10_000, RATES);
    expect(commission.rateBps).toBe(800);

    // An accepted offer still wins: its net was shown to the batch cooker.
    const offered = await commissionForPayment(db(OFFER), booked, 20_000, RATES);
    expect(offered.amountTtcCents).toBe(3_000);
  });

  it('keeps the deal of the accepted offer: the cook gets their net', async () => {
    const commission = await commissionForPayment(db(OFFER), BOOKING, 20_000, RATES);

    expect(commission.amountTtcCents).toBe(3_000);
    expect(20_000 - commission.amountTtcCents).toBe(OFFER.netCents);
    // The VAT is inside what is kept, split out for the invoice.
    expect(commission.amountHtCents + commission.amountVatCents).toBe(3_000);
    expect(commission.amountHtCents).toBe(2_500);
  });

  it('ignores a rate changed since the offer', async () => {
    const commission = await commissionForPayment(
      db(OFFER, 4000),
      BOOKING,
      20_000,
      RATES,
    );

    expect(commission.rateBps).toBe(1500);
    expect(commission.amountTtcCents).toBe(3_000);
  });

  it('takes its share of a partial payment', async () => {
    const commission = await commissionForPayment(db(OFFER), BOOKING, 5_000, RATES);

    expect(commission.amountTtcCents).toBe(750);
  });

  it('charges the admin’s rate on a booking with no offer', async () => {
    const commission = await commissionForPayment(db(null, 1000), BOOKING, 10_000, RATES);

    expect(commission.rateBps).toBe(1000);
    expect(commission.amountHtCents).toBe(1_000);
  });

  it('falls back to the environment rate while none was saved', async () => {
    const commission = await commissionForPayment(db(null), BOOKING, 10_000, RATES);

    expect(commission.rateBps).toBe(1500);
  });
});
