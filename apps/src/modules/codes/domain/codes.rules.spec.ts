import {
  discountCents,
  discountShare,
  giftCardShare,
  promoState,
  readCode,
  referralCodeFor,
  relievedBps,
  sameCity,
} from './codes.rules';

const day = (text: string) => new Date(`${text}T00:00:00.000Z`);

describe('readCode', () => {
  it.each(['LF-7K4M-Q2XP-9TRA', ' lf 7k4m q2xp 9tra ', 'LF–7K4M–Q2XP–9TRA'])(
    'recognises the gift card %s',
    (typed) =>
      expect(readCode(typed)).toEqual({ type: 'gift', code: 'LF-7K4M-Q2XP-9TRA' }),
  );

  it.each(['LF-7K4M-Q2', 'LF-7K4M-Q2XP-9TR0', '', 'ab', 'NOEL 26!', 'A'.repeat(25)])(
    'refuses « %s » without a lookup',
    (typed) => expect(readCode(typed)).toEqual({ type: 'invalid' }),
  );

  it('reads a promo code whatever its case', () => {
    expect(readCode('noel26')).toEqual({ type: 'promo', code: 'NOEL26' });
    expect(readCode('Léa-7K4M')).toEqual({ type: 'invalid' });
    expect(readCode('lea-7k4m')).toEqual({ type: 'promo', code: 'LEA-7K4M' });
  });
});

it('names a referral code after the person', () => {
  expect(referralCodeFor('Léa Martin', '7K4M')).toBe('LEA-7K4M');
  expect(referralCodeFor('李', '7K4M')).toBe('AMI-7K4M');
  expect(referralCodeFor(null, '7K4M')).toBe('AMI-7K4M');
});

it('takes a share or an amount off, never more than half', () => {
  expect(discountCents({ kind: 'percent', value: 500 }, 15_000)).toBe(750);
  expect(discountCents({ kind: 'amount', value: 1_500 }, 15_000)).toBe(1_500);
  expect(discountCents({ kind: 'amount', value: 20_000 }, 15_000)).toBe(7_500);
  expect(discountCents({ kind: 'commission', value: 500 }, 15_000)).toBe(0);
});

it('leaves nothing, or enough for a card payment', () => {
  expect(giftCardShare(15_000, 5_000)).toBe(5_000);
  expect(giftCardShare(15_000, 30_000)).toBe(15_000);
  expect(giftCardShare(15_000, 14_980)).toBe(14_950);
  expect(giftCardShare(15_000, 0)).toBe(0);
});

it('spreads the reduction over the payments', () => {
  const booking = { discountCents: 750, amountTtc: 14_250, priceCents: 15_000 };
  expect(discountShare(booking, 14_250)).toBe(750);
  expect(discountShare(booking, 5_000) + discountShare(booking, 9_250)).toBe(750);
  expect(discountShare({ amountTtc: null, priceCents: 15_000 }, 15_000)).toBe(0);
});

it('lets the batch cooker off a share of the commission', () => {
  expect(relievedBps(2_000, 500)).toBe(1_900);
  expect(relievedBps(2_000)).toBe(2_000);
});

it('runs a code from its first day to its last, both included', () => {
  const promo = {
    startsOn: day('2027-01-04'),
    endsOn: day('2027-01-31'),
    stoppedAt: null,
    usedCount: 0,
    maxUses: 2,
  };
  expect(promoState(promo, day('2027-01-03'))).toBe('scheduled');
  expect(promoState(promo, day('2027-01-04'))).toBe('active');
  expect(promoState(promo, day('2027-01-31'))).toBe('active');
  expect(promoState(promo, day('2027-02-01'))).toBe('ended');
  expect(promoState({ ...promo, usedCount: 2 }, day('2027-01-10'))).toBe('ended');
  expect(promoState({ ...promo, stoppedAt: new Date() }, day('2027-01-10'))).toBe(
    'ended',
  );
});

it('compares towns without accents or dashes', () => {
  expect(sameCity('Saint-Étienne', 'saint etienne')).toBe(true);
  expect(sameCity('Nice', 'Cannes')).toBe(false);
  expect(sameCity(null, null)).toBe(false);
});
