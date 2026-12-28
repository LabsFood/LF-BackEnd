import {
  DEFAULT_SERVICE_VAT,
  serviceVatOf,
  serviceVatRateBps,
  setServiceVat,
} from './service-vat';

describe('the VAT rate of a prestation', () => {
  afterEach(() => setServiceVat(DEFAULT_SERVICE_VAT));

  it('changes at midnight in Paris on the day of the new period', () => {
    setServiceVat(
      serviceVatOf({
        periods: [
          { from: '2027-01-01', rateBps: 2000 },
          { from: '2000-01-01', rateBps: 1000 },
        ],
      }),
    );
    expect(serviceVatRateBps(new Date('2026-12-31T22:59:00.000Z'))).toBe(1000);
    expect(serviceVatRateBps(new Date('2026-12-31T23:00:00.000Z'))).toBe(2000);
  });

  it.each([
    ['missing', undefined],
    ['empty', { periods: [] }],
    ['a rate as a percentage', { periods: [{ from: '2000-01-01', rateBps: 0.1 }] }],
    ['an unreadable date', { periods: [{ from: '01/01/2027', rateBps: 1000 }] }],
    ['a rate out of reach', { periods: [{ from: '2000-01-01', rateBps: 10_000 }] }],
  ])('keeps the default when the setting is %s', (_, value) => {
    expect(serviceVatOf(value)).toBe(DEFAULT_SERVICE_VAT);
  });
});
