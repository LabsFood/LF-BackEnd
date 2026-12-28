import { discountShare, relievedBps } from '../../codes/domain/codes.rules';
import { commissionFor, type OfferDeal } from '../../payments/commission-policy';
import type { CommissionRates } from '../../payments/commission.util';
import { netPrice } from '../../payments/payouts/net-price';
import { coversBooking } from '../../payments/payment-settlement';

/**
 * The rates a net is shown with: the commission in force, and the VAT the seller
 * charges on what the household pays (`saleVatRateBps`: 10 % under « prix net », 0
 * under the former invoicing).
 */
export interface EarningsRates extends CommissionRates {
  saleVatRateBps: number;
}

export interface EarningsInput {
  amountTtc: number | null;
  priceCents: number;
  /** The booking's `pending` payments and those that cover it. */
  payments: {
    status: string;
    method?: string;
    amountTtc: number;
    commission: { amountTtcCents: number; rateBps?: number } | null;
  }[];
  /** The rate agreed at booking under the tier grid; null: the platform's. */
  commissionBps: number | null;
  /** Lab’s Food's reductions (23/12): neither the code nor the relief costs the cook. */
  discountCents?: number;
  commissionReliefBps?: number;
  /** The accepted offer, for a booking born from a custom request. */
  offer: OfferDeal | null;
}

/**
 * What the batch cooker earns on a booking, and what Lab's Food keeps.
 *
 * The paid part keeps the commission frozen when each payment was taken. The rest
 * is priced as the next payment would be: a custom request keeps its offer's deal,
 * any other booking the rate agreed at
 * booking, or else the rate in force (`rates.rateBps`). `commissionEstimated`
 * stays true until the booking is fully paid.
 */
export function bookingEarnings(booking: EarningsInput, inForce: EarningsRates) {
  const rates = { ...inForce, rateBps: booking.commissionBps ?? inForce.rateBps };
  if (rates.saleVatRateBps > 0) return saleEarnings(booking, rates);
  const amount = booking.amountTtc ?? booking.priceCents;
  const paid = booking.payments.filter(coversBooking);
  const paidCents = paid.reduce((sum, payment) => sum + payment.amountTtc, 0);
  const remaining = Math.max(0, amount - paidCents);

  const frozen = paid.reduce(
    (sum, payment) => sum + (payment.commission?.amountTtcCents ?? 0),
    0,
  );
  const ahead = remaining
    ? commissionFor(booking.offer, remaining, rates).amountTtcCents
    : 0;
  const commissionCents = frozen + ahead;

  return {
    netCents: amount - commissionCents,
    /** What has actually come in, after the commission taken on it: `netCents` counts the unpaid rest too. */
    collectedNetCents: paidCents - frozen,
    commissionCents,
    commissionEstimated: remaining > 0,
  };
}

/**
 * Under « prix net » the SAS sells: the batch cooker is paid exactly what the payout
 * computes (`netPrice`), on each payment, before the CESU fee of a CESU payment. A paid
 * part keeps the rate frozen on its payment; the rest takes the offer's rate, or the
 * rate in force. `commissionCents` is Lab’s Food’s part, `vatCents` the VAT the SAS
 * owes the State: the two and the net make up what the household pays.
 */
function saleEarnings(booking: EarningsInput, rates: EarningsRates) {
  const amount = booking.amountTtc ?? booking.priceCents;
  const paid = booking.payments.filter(coversBooking);
  const paidCents = paid.reduce((sum, payment) => sum + payment.amountTtc, 0);
  const remaining = Math.max(0, amount - paidCents);
  const rateAhead = relievedBps(
    booking.offer?.commissionBps ?? rates.rateBps,
    booking.commissionReliefBps,
  );

  const price = (amountTtcCents: number, commissionRateBps: number) =>
    netPrice({
      amountTtcCents,
      vatRateBps: rates.saleVatRateBps,
      commissionRateBps,
      cesuFeeBps: 0,
      discountTtcCents: discountShare(booking, amountTtcCents),
    });
  const parts = [
    ...paid.map((payment) =>
      price(payment.amountTtc, payment.commission?.rateBps ?? rateAhead),
    ),
    ...(remaining ? [price(remaining, rateAhead)] : []),
  ];
  const sum = (key: 'netCents' | 'commissionCents' | 'amountVatCents', from = parts) =>
    from.reduce((total, part) => total + part[key], 0);
  const collected = parts.slice(0, paid.length);

  return {
    netCents: sum('netCents'),
    collectedNetCents: sum('netCents', collected),
    commissionCents: sum('commissionCents'),
    vatCents: sum('amountVatCents'),
    commissionEstimated: remaining > 0,
  };
}
