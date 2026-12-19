import type { BookingStatus } from '../../../generated/prisma/client';
import { htOf } from '../../payments/payouts/net-price';

/**
 * Late cancellation (CGV art. 16, MajorD 16/12 and 17/12). Pure: `now` comes in, the
 * terms go out.
 *
 * - The client cancels a confirmed prestation after the lock (48 h before T): they
 *   owe the Frais d'annulation, 50 % of the price between 48 h and 24 h, 100 % under
 *   24 h (art. 16.1). Not while they can still withdraw (art. 16, first line).
 * - The batch cooker cancels: nothing is owed to the client (MajorD 17/12, no
 *   indemnity).
 * - Before the lock, a pending booking, or Lab’s Food cancelling on its own call:
 *   nothing. Force majeure (art. 16.5, 20) is an admin's waiver afterwards.
 *
 * The débours already spent stay due on their own (the groceries flow, lot 6).
 */

const HOUR_MS = 60 * 60 * 1000;

/** « Verrouillage »: from 48 h before the start (CGV, definitions). */
export const LATE_CANCEL_LOCK_MS = 48 * HOUR_MS;
/** Under 24 h before the start, the whole price. */
export const LATE_CANCEL_FULL_MS = 24 * HOUR_MS;

export const HALF_SHARE_BPS = 5000;
export const FULL_SHARE_BPS = 10_000;

export type CancellingSide = 'client' | 'chef' | 'admin';

/** Why nothing is owed on a cancellation. */
export type NoChargeReason =
  | 'NOT_CONFIRMED'
  | 'BEFORE_LOCK'
  | 'WITHDRAWAL_OPEN'
  | 'BY_CHEF'
  | 'BY_ADMIN'
  | 'NOTHING_TO_SHARE';

export interface LateCancellationInput {
  status: BookingStatus;
  startsAt: Date;
  /** The prestation's price, VAT included (débours excluded). */
  priceTtcCents: number;
  /** The prestation's VAT rate, from the data. */
  vatRateBps: number;
  /** The client can still send a withdrawal today (art. 15). */
  withdrawalOpen: boolean;
}

export type LateCancellationTerms =
  | { charge: false; reason: NoChargeReason }
  | {
      charge: true;
      shareBps: number;
      baseCents: number;
      amountTtcCents: number;
      vatRateBps: number;
      amountHtCents: number;
      amountVatCents: number;
    };

/** 0 before the lock, then half, then all of it under 24 h. Started counts as under 24 h. */
export function lateShareBps(startsAt: Date, now: Date): number {
  const ahead = startsAt.getTime() - now.getTime();
  if (ahead > LATE_CANCEL_LOCK_MS) return 0;
  if (ahead > LATE_CANCEL_FULL_MS) return HALF_SHARE_BPS;
  return FULL_SHARE_BPS;
}

/** What cancelling now costs the client. */
export function lateCancellationTerms(
  booking: LateCancellationInput,
  by: CancellingSide,
  now: Date,
): LateCancellationTerms {
  if (by === 'admin') return { charge: false, reason: 'BY_ADMIN' };
  if (by === 'chef') return { charge: false, reason: 'BY_CHEF' };
  if (booking.status !== 'confirmed') return { charge: false, reason: 'NOT_CONFIRMED' };
  const shareBps = lateShareBps(booking.startsAt, now);
  if (shareBps === 0) return { charge: false, reason: 'BEFORE_LOCK' };
  // Art. 16: the fee is not due while the client may still withdraw.
  if (booking.withdrawalOpen) return { charge: false, reason: 'WITHDRAWAL_OPEN' };
  const baseCents = Math.max(0, Math.trunc(booking.priceTtcCents));
  const amountTtcCents = Math.round((baseCents * shareBps) / FULL_SHARE_BPS);
  if (amountTtcCents === 0) return { charge: false, reason: 'NOTHING_TO_SHARE' };
  const amountHtCents = htOf(amountTtcCents, booking.vatRateBps);
  return {
    charge: true,
    shareBps,
    baseCents,
    amountTtcCents,
    vatRateBps: booking.vatRateBps,
    amountHtCents,
    amountVatCents: amountTtcCents - amountHtCents,
  };
}
