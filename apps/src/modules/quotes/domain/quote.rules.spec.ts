import { netPrice } from '../../payments/payouts/net-price';
import { serviceVatRateBps } from '../../payments/payouts/service-vat';
import {
  expressDecisionBlock,
  offerDishLines,
  parisToday,
  priceFromClient,
  priceOffer,
  askedTime,
  sessionHours,
  sessionWindow,
  TIME_SLOTS,
} from './quote.rules';

describe('quote rules', () => {
  describe('priceOffer', () => {
    it('takes the commission out of the client price, leaving the net', () => {
      // 15 %: 85 % of the client price is the net.
      expect(priceOffer(17_000, 1500)).toEqual({
        clientPriceCents: 20_000,
        vatRateBps: 0,
        vatCents: 0,
        commissionCents: 3_000,
        afterTaxCreditCents: 10_000,
      });
    });

    it('adds the seller’s VAT on top, so the batch cooker gets their net (MajorD, 14/12)', () => {
      // 85 € net: 100 € HT, 15 € to Lab’s Food, 10 € of VAT, the client sees 110 €.
      expect(priceOffer(8_500, 1500, 1000)).toEqual({
        clientPriceCents: 11_000,
        vatRateBps: 1000,
        vatCents: 1_000,
        commissionCents: 1_500,
        afterTaxCreditCents: 5_500,
      });
    });

    it('is the exact inverse of the payout, to the cent', () => {
      for (const rate of [0, 1000, 1500, 2000]) {
        for (let net = 1_000; net <= 60_000; net += 7) {
          const { clientPriceCents } = priceOffer(net, rate, serviceVatRateBps());
          const paid = netPrice({
            amountTtcCents: clientPriceCents,
            vatRateBps: serviceVatRateBps(),
            commissionRateBps: rate,
            cesuFeeBps: 0,
          });
          expect(paid.netCents).toBe(net);
        }
      }
    });

    it('rounds to the cent once', () => {
      const offer = priceOffer(10_000, 1500);
      expect(offer.clientPriceCents).toBe(11_765);
      expect(offer.commissionCents).toBe(1_765);
      expect(offer.afterTaxCreditCents).toBe(5_883);
    });

    it('with no commission the client pays the net', () => {
      expect(priceOffer(12_345, 0)).toMatchObject({
        clientPriceCents: 12_345,
        commissionCents: 0,
      });
    });
  });

  describe('priceFromClient', () => {
    it('takes VAT, then the Lab’s Food part, out of what the client pays', () => {
      expect(priceFromClient(16_500, 1500, 1000)).toEqual({
        netCents: 12_750,
        clientPriceCents: 16_500,
        vatRateBps: 1000,
        vatCents: 1_500,
        commissionCents: 2_250,
        afterTaxCreditCents: 8_250,
      });
    });

    it('keeps the price typed, to the cent, and agrees with the other way', () => {
      for (let ttc = 1_000; ttc < 40_000; ttc += 13) {
        const price = priceFromClient(ttc, 1500, serviceVatRateBps());
        expect(price.clientPriceCents).toBe(ttc);
        expect(price.netCents + price.commissionCents + price.vatCents).toBe(ttc);
        const back = priceOffer(price.netCents, 1500, serviceVatRateBps());
        expect(Math.abs(back.clientPriceCents - ttc)).toBeLessThanOrEqual(1);
      }
    });
  });

  describe('sessionWindow', () => {
    it('reads the hours as Paris hours in summer (UTC+2)', () => {
      const { startsAt, endsAt, label } = sessionWindow(
        new Date('2026-07-15'),
        TIME_SLOTS.morning,
      );
      expect(startsAt.toISOString()).toBe('2026-07-15T07:00:00.000Z');
      expect(endsAt.toISOString()).toBe('2026-07-15T11:00:00.000Z');
      expect(label).toBe('09:00-13:00');
    });

    it('and in winter (UTC+1)', () => {
      const { startsAt, endsAt } = sessionWindow(
        new Date('2026-12-15'),
        TIME_SLOTS.evening,
      );
      expect(startsAt.toISOString()).toBe('2026-12-15T17:00:00.000Z');
      expect(endsAt.toISOString()).toBe('2026-12-15T21:00:00.000Z');
    });
  });

  describe('the hours of a prestation', () => {
    const asked = { timeSlot: 'morning', startTime: '10:30' };
    const keeps = { proposedTimeSlot: null, proposedStartTime: null };

    it.each([
      ['08:00', 'morning'],
      ['11:45', 'morning'],
      ['12:00', 'afternoon'],
      ['16:45', 'afternoon'],
      ['17:00', 'evening'],
      ['19:45', 'evening'],
    ])('%s also reads as %s for the installed apps', (startTime, timeSlot) => {
      expect(askedTime({ startTime })).toEqual({ timeSlot, startTime });
    });

    it('lasts four hours from the hour chosen', () => {
      expect(sessionHours(asked)).toEqual({ from: '10:30', to: '14:30' });
      expect(sessionHours({ timeSlot: 'evening', startTime: '19:45' })?.to).toBe('23:45');
    });

    it('keeps the half-day of a request without an hour', () => {
      expect(sessionHours({ timeSlot: 'evening', startTime: null })).toEqual({
        from: '18:00',
        to: '22:00',
      });
      expect(sessionHours({ timeSlot: null, startTime: null })).toBeNull();
    });

    it('takes what the offer proposes, hour or half-day, over what was asked', () => {
      expect(sessionHours(asked, keeps)?.from).toBe('10:30');
      expect(
        sessionHours(asked, { proposedTimeSlot: 'evening', proposedStartTime: null })
          ?.from,
      ).toBe('18:00');
      expect(
        sessionHours(asked, {
          proposedTimeSlot: 'afternoon',
          proposedStartTime: '15:15',
        }),
      ).toEqual({ from: '15:15', to: '19:15' });
    });
  });

  it('parisToday is the Paris calendar day, not the UTC one', () => {
    // 23:30 UTC on the 14th is already the 15th in Paris in summer.
    expect(parisToday(new Date('2026-07-14T23:30:00.000Z')).toISOString()).toBe(
      '2026-07-15T00:00:00.000Z',
    );
  });
});

describe('offerDishLines', () => {
  it('reads menus first, then dishes, then express ones, each dish once', () => {
    expect(
      offerDishLines({
        menus: [
          { id: 'm1', dishIds: ['a', 'b'] },
          { id: 'm2', dishIds: ['b', 'c'] },
        ],
        dishIds: ['c', 'd'],
        expressIds: ['x'],
      }),
    ).toEqual([
      { mealId: 'a', menuId: 'm1', position: 0 },
      { mealId: 'b', menuId: 'm1', position: 1 },
      { mealId: 'c', menuId: 'm2', position: 2 },
      { mealId: 'd', menuId: null, position: 3 },
      { mealId: 'x', menuId: null, position: 4 },
    ]);
  });
});

describe('expressDecisionBlock', () => {
  it('waits for an offer the client can still accept', () => {
    expect(expressDecisionBlock({ offers: ['viewed'], bookings: [] })).toBe(
      'OFFER_PENDING',
    );
  });

  it('waits for a prestation still to cook', () => {
    expect(expressDecisionBlock({ offers: ['accepted'], bookings: ['cooking'] })).toBe(
      'PRESTATION_PENDING',
    );
  });

  it('lets the batch cooker decide once delivered, or when no offer went through', () => {
    expect(
      expressDecisionBlock({ offers: ['accepted'], bookings: ['delivered'] }),
    ).toBeNull();
    expect(
      expressDecisionBlock({ offers: ['declined', 'expired'], bookings: [] }),
    ).toBeNull();
    expect(
      expressDecisionBlock({ offers: ['accepted'], bookings: ['cancelled'] }),
    ).toBeNull();
  });
});
