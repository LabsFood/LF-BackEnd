import { invoiceExpected } from './session-invoice.rules';

const startsAt = new Date('2026-12-20T09:00:00Z');
const paidAt = new Date('2026-12-18T09:00:00Z');
const pay = (
  purpose: string,
  method: string,
  amountTtc: number,
  status = 'succeeded',
) => ({
  purpose,
  method,
  status,
  amountTtc,
  paidAt,
});

describe('invoiceExpected', () => {
  it('leaves out what a gift card paid', () => {
    const booking = {
      status: 'completed',
      startsAt,
      amountTtc: 18_000,
      priceCents: 20_000,
      payments: [
        pay('service', 'cb', 8_000),
        pay('service', 'carte_cadeau', 10_000),
        pay('service', 'carte_cadeau', 5_000, 'failed'),
      ],
    };
    expect(invoiceExpected(booking)).toEqual({
      kind: 'session',
      amountTtcCents: 8_000,
      from: startsAt,
    });
  });

  it('bears the fee alone once a prestation was cancelled late', () => {
    const booking = {
      status: 'cancelled',
      startsAt,
      amountTtc: 18_000,
      priceCents: 18_000,
      payments: [pay('cancellation_fee', 'cb', 9_000)],
    };
    expect(invoiceExpected(booking)).toEqual({
      kind: 'cancellation_fee',
      amountTtcCents: 9_000,
      from: paidAt,
    });
  });
});
