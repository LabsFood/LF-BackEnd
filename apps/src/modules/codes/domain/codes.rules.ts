import type { PromoCodeKind } from '../../../generated/prisma/client';

/**
 * Promo codes, referral and gift cards (MajorD, 18/12 and 23/12/2026). Pure: what a
 * typed code is, what it takes off, and how much of a gift card a session uses.
 */

const BPS = 10_000;

/** No I, O, 0 nor 1: read aloud or copied from paper, a code stays itself. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** The smallest card payment Stripe takes. */
export const MIN_CARD_CENTS = 50;

export const GIFT_CARD_LIMITS = { minCents: 3_000, maxCents: 30_000 } as const;
export const GIFT_CARD_MONTHS = 6;
/** Changing one's mind, while the card has not been used. */
export const GIFT_CARD_WITHDRAWAL_DAYS = 14;

const PROMO_FORMAT = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;
const GIFT_BODY = new RegExp(`^LF([${CODE_ALPHABET}]{12})$`);

export type TypedCode =
  { type: 'promo'; code: string } | { type: 'gift'; code: string } | { type: 'invalid' };

/** Upper case, no spaces, every dash the same one: what a phone keyboard may add. */
export const cleanCode = (input: string) =>
  input
    .toUpperCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, '');

/**
 * What was typed. Nothing is looked up for an `invalid` one, so it costs no attempt. A
 * gift card is recognised with or without its dashes; one that starts like a gift card
 * and is not whole is `invalid`, never tried as a promo code.
 */
export function readCode(input: string): TypedCode {
  const code = cleanCode(input);
  const gift = GIFT_BODY.exec(code.replace(/-/g, ''));
  if (gift) return { type: 'gift', code: formatGiftCode(gift[1]) };
  if (code.startsWith('LF-')) return { type: 'invalid' };
  return code.length >= 4 && code.length <= 24 && PROMO_FORMAT.test(code)
    ? { type: 'promo', code }
    : { type: 'invalid' };
}

/** `7K4MQ2XP9TRA` → `LF-7K4M-Q2XP-9TRA`. */
export const formatGiftCode = (body: string) =>
  `LF-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;

/** Bytes → letters of the alphabet. 32 letters, so five bits of each byte, unbiased. */
export const lettersOf = (bytes: Uint8Array, length: number) =>
  Array.from(bytes.subarray(0, length), (byte) => CODE_ALPHABET[byte & 31]).join('');

/** `Léa` → `LEA-7K4M`. A name without a Latin letter gives `AMI-…`. */
export function referralCodeFor(name: string | null, letters: string): string {
  const first = (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .trim()
    .split(/[\s-]+/)[0]
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 12);
  // « LF-… » is a gift card: a first name must never look like one.
  return `${first.length >= 2 && first !== 'LF' ? first : 'AMI'}-${letters}`;
}

/**
 * What a client's code takes off the total TTC: half of it at most. A session given away
 * would have no payment, and the batch cooker is paid from its payments.
 */
export function discountCents(
  rule: { kind: PromoCodeKind; value: number },
  grossTtcCents: number,
): number {
  const gross = Math.max(0, grossTtcCents);
  if (rule.kind === 'commission') return 0;
  const off =
    rule.kind === 'amount' ? rule.value : Math.round((gross * rule.value) / BPS);
  return Math.min(Math.floor(gross / 2), Math.max(0, off));
}

/** The smallest booking a reduction applies to: its own minimum, or twice an amount. */
export const minOrderOf = (rule: {
  kind: PromoCodeKind;
  value: number;
  minOrderCents?: number | null;
}) => Math.max(rule.minOrderCents ?? 0, rule.kind === 'amount' ? rule.value * 2 : 0);

/**
 * How much of a gift card a session takes: as much as it can, but the rest is nothing or
 * enough for a card payment.
 */
export function giftCardShare(totalCents: number, balanceCents: number): number {
  const share = Math.max(0, Math.min(totalCents, balanceCents));
  const rest = totalCents - share;
  return rest > 0 && rest < MIN_CARD_CENTS
    ? Math.max(0, totalCents - MIN_CARD_CENTS)
    : share;
}

/** The part of a booking's reduction one of its payments carries. */
export function discountShare(
  booking: { discountCents?: number; amountTtc: number | null; priceCents: number },
  amountCents: number,
): number {
  const total = booking.amountTtc ?? booking.priceCents;
  if (!booking.discountCents) return 0;
  return total > 0 ? Math.round((amountCents * booking.discountCents) / total) : 0;
}

/** The commission once the batch cooker is let off a share of it (500 = 5 % of it). */
export const relievedBps = (rateBps: number, reliefBps = 0) =>
  Math.round((rateBps * (BPS - reliefBps)) / BPS);

export type PromoState = 'scheduled' | 'active' | 'ended';

/** Both days included, as Paris calendar dates (`parisToday`). */
export function promoState(
  promo: {
    startsOn: Date;
    endsOn: Date;
    stoppedAt: Date | null;
    usedCount: number;
    maxUses: number;
  },
  today: Date,
): PromoState {
  if (promo.stoppedAt || today > promo.endsOn || promo.usedCount >= promo.maxUses) {
    return 'ended';
  }
  return today < promo.startsOn ? 'scheduled' : 'active';
}

const plain = (text: string | null | undefined) =>
  (text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const sameCity = (a: string | null | undefined, b: string | null | undefined) =>
  plain(a) !== '' && plain(a) === plain(b);
