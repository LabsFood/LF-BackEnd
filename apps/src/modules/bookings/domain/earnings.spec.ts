import { bookingEarnings, EarningsInput } from './earnings';

// The former invoicing: the batch cooker sold in VAT franchise, the SAS added no VAT.
const RATES = { rateBps: 1500, vatRateBps: 2000, saleVatRateBps: 0 };
const PRIX_NET = { ...RATES, saleVatRateBps: 1000 };

const booking = (overrides: Partial<EarningsInput> = {}): EarningsInput => ({
  amountTtc: 20_000,
  priceCents: 20_000,
  payments: [],
  commissionBps: null,
  offer: null,
  ...overrides,
});

describe('bookingEarnings', () => {
  it('keeps the deal of a custom request: the cook gets their net', () => {
    const offer = { netCents: 17_000, clientPriceCents: 20_000, commissionBps: 1500 };

    expect(bookingEarnings(booking({ offer }), { ...RATES, rateBps: 4000 })).toEqual({
      netCents: 17_000,
      collectedNetCents: 0,
      commissionCents: 3_000,
      commissionEstimated: true,
    });
  });

  it('keeps the rate agreed at booking under the tier grid', () => {
    const agreed = bookingEarnings(booking({ commissionBps: 4000 }), PRIX_NET);

    expect(agreed).toEqual(bookingEarnings(booking(), { ...PRIX_NET, rateBps: 4000 }));
    expect(agreed).not.toEqual(bookingEarnings(booking(), PRIX_NET));
  });

  it('prices a direct booking at the rate in force, VAT on the commission', () => {
    // 15 % of 200 € is 30 € HT, 36 € with VAT.
    expect(bookingEarnings(booking(), RATES)).toEqual({
      netCents: 16_400,
      collectedNetCents: 0,
      commissionCents: 3_600,
      commissionEstimated: true,
    });
  });

  it('uses the commission frozen on each payment once fully paid', () => {
    const paid = booking({
      payments: [
        { status: 'succeeded', amountTtc: 20_000, commission: { amountTtcCents: 2_400 } },
      ],
    });

    // The rate changed since the payment: what was taken stays what was taken.
    expect(bookingEarnings(paid, { ...RATES, rateBps: 4000 })).toEqual({
      netCents: 17_600,
      collectedNetCents: 17_600,
      commissionCents: 2_400,
      commissionEstimated: false,
    });
  });

  it('mixes the frozen part and the estimate on a split payment', () => {
    const split = booking({
      payments: [
        { status: 'succeeded', amountTtc: 6_000, commission: { amountTtcCents: 1_080 } },
        // Declared CESU, not confirmed yet: still estimated.
        { status: 'pending', amountTtc: 14_000, commission: { amountTtcCents: 2_520 } },
      ],
    });

    // 14 000 left at 15 % + 20 % VAT = 2 520.
    // Only the 6 000 that succeeded has come in: 6 000 - 1 080.
    expect(bookingEarnings(split, RATES)).toEqual({
      netCents: 16_400,
      collectedNetCents: 4_920,
      commissionCents: 3_600,
      commissionEstimated: true,
    });
  });

  it('reads the price when no TTC amount was stored', () => {
    expect(bookingEarnings(booking({ amountTtc: null }), RATES).commissionCents).toBe(
      3_600,
    );
  });

  describe('« prix net »: the SAS sells, the net is the payout’s', () => {
    it('pays the net an offer showed, its VAT on top of the client price', () => {
      const offer = { netCents: 8_500, clientPriceCents: 11_000, commissionBps: 1500 };

      expect(
        bookingEarnings(booking({ amountTtc: 11_000, offer }), {
          ...PRIX_NET,
          rateBps: 4000,
        }),
      ).toEqual({
        netCents: 8_500,
        collectedNetCents: 0,
        commissionCents: 1_500,
        vatCents: 1_000,
        commissionEstimated: true,
      });
    });

    it('takes the VAT out, then the commission on the price before VAT', () => {
      // 200 € TTC: 181,82 € HT, 27,27 € to Lab’s Food, 18,18 € of VAT.
      expect(bookingEarnings(booking(), PRIX_NET)).toEqual({
        netCents: 15_455,
        collectedNetCents: 0,
        commissionCents: 2_727,
        vatCents: 1_818,
        commissionEstimated: true,
      });
    });

    it('keeps the rate frozen on a payment, the rate in force on the rest', () => {
      const split = booking({
        payments: [
          {
            status: 'succeeded',
            amountTtc: 11_000,
            commission: { amountTtcCents: 0, rateBps: 1000 },
          },
        ],
      });

      // 110 € paid at 10 %: 90 € net. 90 € left at 15 %: 69,55 €.
      expect(bookingEarnings(split, PRIX_NET)).toMatchObject({
        netCents: 9_000 + 6_955,
        collectedNetCents: 9_000,
        commissionEstimated: true,
      });
    });
  });
});
