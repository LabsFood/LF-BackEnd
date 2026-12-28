import { parisToday } from '../../../common/paris-time';
import { isFrenchPublicHoliday } from '../../bookings/domain/withdrawal.rules';
import { cesuFeeCents } from '../../platform-settings/cesu-fee';
import { serviceVatRateBps } from './service-vat';

/**
 * The « prix net » formula (MajorD, 25/11/2026): Lab’s Food sells the
 * prestation to the household **with VAT**, collects everything, and buys the batch
 * cooker's work at a net price, paid to them by transfer.
 *
 * Per payment the SAS received:
 * - HT = TTC ÷ (1 + VAT rate); the VAT goes to the State, to nobody else;
 * - Lab’s Food part = commission rate × HT (SAS margin, no VAT on it);
 * - CESU fee = fee rate × (CESU HT − commission on it), only on a CESU payment;
 * - net = HT − Lab’s Food part − CESU fee.
 *
 * Every rate is an input, frozen on the payout row: none is hard-coded here.
 */

const BPS = 10_000;

export interface NetPriceInput {
  amountTtcCents: number;
  vatRateBps: number;
  commissionRateBps: number;
  /** 0 for anything but CESU. */
  cesuFeeBps: number;
  /**
   * The promo reduction this payment carries, VAT included (23/12). Lab’s Food bears it:
   * the net is worked out on the price before it, so a code never costs the batch cooker.
   */
  discountTtcCents?: number;
}

export interface NetPrice {
  amountTtcCents: number;
  vatRateBps: number;
  amountHtCents: number;
  amountVatCents: number;
  commissionRateBps: number;
  commissionCents: number;
  cesuFeeBps: number;
  cesuFeeCents: number;
  /** Already off `commissionCents`, which may go below zero. */
  discountHtCents: number;
  netCents: number;
}

/** The pre-VAT part of a VAT-inclusive amount, rounded to the cent. */
export const htOf = (amountTtcCents: number, vatRateBps: number): number =>
  Math.round((Math.max(0, amountTtcCents) * BPS) / (BPS + Math.max(0, vatRateBps)));

/** The Lab’s Food part on a pre-VAT amount, rounded to the cent. */
export const commissionOnHt = (amountHtCents: number, rateBps: number): number =>
  Math.round((amountHtCents * Math.max(0, rateBps)) / BPS);

/** The commission on the price before the reduction, less the reduction itself. */
function offeredCommission(
  amountTtcCents: number,
  discountTtcCents: number,
  vatRateBps: number,
  rateBps: number,
) {
  const beforeHtCents = htOf(amountTtcCents + discountTtcCents, vatRateBps);
  const discountHtCents = beforeHtCents - htOf(amountTtcCents, vatRateBps);
  return {
    discountHtCents,
    commissionCents: commissionOnHt(beforeHtCents, rateBps) - discountHtCents,
  };
}

export function netPrice(input: NetPriceInput): NetPrice {
  const amountTtcCents = Math.max(0, Math.trunc(input.amountTtcCents));
  const amountHtCents = htOf(amountTtcCents, input.vatRateBps);
  const { commissionCents, discountHtCents } = offeredCommission(
    amountTtcCents,
    input.discountTtcCents ?? 0,
    input.vatRateBps,
    input.commissionRateBps,
  );
  const fee = cesuFeeCents(amountHtCents, commissionCents, input.cesuFeeBps);
  return {
    amountTtcCents,
    vatRateBps: input.vatRateBps,
    amountHtCents,
    amountVatCents: amountTtcCents - amountHtCents,
    commissionRateBps: input.commissionRateBps,
    commissionCents,
    cesuFeeBps: input.cesuFeeBps,
    cesuFeeCents: fee,
    discountHtCents,
    netCents: Math.max(0, amountHtCents - commissionCents - fee),
  };
}

/** Two working days after receipt, a payout not made yet is late. */
export const PAYOUT_LATE_AFTER_WORKING_DAYS = 2;

/** Monday to Friday, French public holidays aside, on the Paris calendar. */
function isWorkingDay(at: Date): boolean {
  const day = parisToday(at);
  const weekday = day.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isFrenchPublicHoliday(day);
}

/** Whether `receivedAt` is more than `days` working days before `now`. */
export function isLate(
  receivedAt: Date,
  now: Date,
  days = PAYOUT_LATE_AFTER_WORKING_DAYS,
): boolean {
  let counted = 0;
  const cursor = new Date(receivedAt);
  while (cursor < now) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (cursor <= now && isWorkingDay(cursor)) counted += 1;
    if (counted > days) return true;
  }
  return false;
}

/**
 * The day a payout received at `receivedAt` is due: the `days`-th working day
 * after it, the same count `isLate` uses. Shown to the batch cooker as
 * « prévu au plus tard le … ».
 */
export function payoutDueBy(
  receivedAt: Date,
  days = PAYOUT_LATE_AFTER_WORKING_DAYS,
): Date {
  let counted = 0;
  const cursor = new Date(receivedAt);
  while (counted < days) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (isWorkingDay(cursor)) counted += 1;
  }
  return cursor;
}

/**
 * The commission row of a payment the SAS collects (CESU, immediate advance): the Labs
 * Food part on the pre-VAT amount, without VAT (it is the SAS margin), kept back from
 * the payout rather than invoiced to the batch cooker.
 */
export function withheldCommission(
  amountTtcCents: number,
  rateBps: number,
  discountTtcCents = 0,
) {
  const vatRateBps = serviceVatRateBps();
  const basisAmountCents = htOf(amountTtcCents, vatRateBps);
  const { commissionCents: amountHtCents } = offeredCommission(
    amountTtcCents,
    discountTtcCents,
    vatRateBps,
    rateBps,
  );
  return {
    rateBps,
    vatRateBps: 0,
    basisAmountCents,
    amountHtCents,
    amountVatCents: 0,
    amountTtcCents: amountHtCents,
    collectionMethod: 'payout_withholding' as const,
  };
}
