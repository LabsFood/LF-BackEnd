/**
 * The rules of a custom request, as pure functions: what an offer costs the
 * client, when a slot starts, and who may act in which status.
 */

import type { Prisma } from '../../../generated/prisma/client';
import { parisMinute, parisToday } from '../../../common/paris-time';
import { netPrice } from '../../payments/payouts/net-price';
import { TAX_CREDIT_BPS } from '../../platform-settings/pricing.constants';

const BPS = 10_000;

/** Nobody to answer it: the client chose no batch cooker, or theirs said no. */
export const NEEDS_CHEF = {
  assignedChefUserId: null,
  status: { in: ['submitted', 'in_review', 'chef_declined', 'declined'] },
} satisfies Prisma.QuoteWhereInput;

export const MIN_NET_CENTS = 1_000; // 10 €
export const MAX_NET_CENTS = 2_000_000; // 20 000 €
export const MIN_VALIDITY_DAYS = 1;
/** A prestation is asked for, or proposed, at most a year ahead. */
export const MAX_DAYS_AHEAD = 365;
/** Requests one client may have open at once: past that it is noise for the cooks. */
export const MAX_OPEN_REQUESTS = 10;
/** The same request sent again within this window is a double click, not a wish. */
export const DUPLICATE_WINDOW_MS = 2 * 60_000;
export const MAX_VALIDITY_DAYS = 30;

/**
 * From what the batch cooker is paid to what the client pays (MajorD, 14/12/2026).
 *
 * The net is exactly what the batch cooker receives. The commission is taken out of
 * the client price before VAT, `HT × (1 − rate) = net`, and the seller's VAT comes on
 * top: `TTC = HT × (1 + VAT)`. The client always sees the TTC. It is the inverse of
 * the payout (`netPrice`): paying the TTC gives the batch cooker the net to the cent.
 *
 * `vatRateBps` is the seller's VAT (`saleVatRateBps`): 10 % under « prix net », 0
 * under the former invoicing, where the batch cooker sold in VAT franchise.
 * Rounded once, here, and stored: an offer is never recomputed.
 */
export function priceOffer(netCents: number, commissionBps: number, vatRateBps = 0) {
  const clientHtCents = Math.round((netCents * BPS) / (BPS - commissionBps));
  const clientPriceCents = Math.round((clientHtCents * (BPS + vatRateBps)) / BPS);
  return {
    clientPriceCents,
    vatRateBps,
    vatCents: clientPriceCents - clientHtCents,
    /** Lab’s Food’s part, before VAT. */
    commissionCents: clientHtCents - netCents,
    afterTaxCreditCents: afterTaxCredit(clientPriceCents),
  };
}

/**
 * The other way round (MajorD, 22/12): the batch cooker names what the client pays, VAT
 * included. The client price is kept to the cent and the net is the one the payout will
 * give (`netPrice`), so what they are shown is what they get.
 */
export function priceFromClient(
  clientPriceCents: number,
  commissionBps: number,
  vatRateBps = 0,
) {
  const paid = netPrice({
    amountTtcCents: clientPriceCents,
    vatRateBps,
    commissionRateBps: commissionBps,
    cesuFeeBps: 0,
  });
  return {
    netCents: paid.netCents,
    clientPriceCents,
    vatRateBps,
    vatCents: paid.amountVatCents,
    commissionCents: paid.commissionCents,
    afterTaxCreditCents: afterTaxCredit(clientPriceCents),
  };
}

/** What the client really bears after the "services à la personne" tax credit. */
export const afterTaxCredit = (clientPriceCents: number) =>
  Math.round((clientPriceCents * (BPS - TAX_CREDIT_BPS)) / BPS);

/** The half-days a prestation can be asked for, in Paris time. */
export const TIME_SLOTS = {
  morning: { from: '09:00', to: '13:00' },
  afternoon: { from: '14:00', to: '18:00' },
  evening: { from: '18:00', to: '22:00' },
} as const;

export type TimeSlot = keyof typeof TIME_SLOTS;
export const TIME_SLOT_KEYS = Object.keys(TIME_SLOTS) as TimeSlot[];

/** How long a custom prestation lasts, whatever the hour it starts at. */
const SESSION_MINUTES = 4 * 60;

/** An arrival hour: 08:00 to 19:45, by quarter hour (MajorD, 30/12/2026). */
export const START_TIME = /^(0[89]|1\d):(00|15|30|45)$/;

/** From when to when, `hh:mm`, Paris time. */
export interface Hours {
  from: string;
  to: string;
}

/** As stored: the hour chosen, and the half-day that installed apps still read. */
export interface AskedTime {
  timeSlot: string | null;
  startTime: string | null;
}

const minutesOf = (hhmm: string) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
};

/** The columns to write. An hour wins over a half-day, which then follows from it. */
export function askedTime(input: { timeSlot?: TimeSlot; startTime?: string }): AskedTime {
  const { startTime } = input;
  if (!startTime) return { timeSlot: input.timeSlot ?? null, startTime: null };
  const timeSlot: TimeSlot =
    startTime < '12:00' ? 'morning' : startTime < '17:00' ? 'afternoon' : 'evening';
  return { timeSlot, startTime };
}

/** Null when nothing was said, or by a row older than the half-days. */
export function hoursOf({ timeSlot, startTime }: AskedTime): Hours | null {
  if (startTime) {
    const end = minutesOf(startTime) + SESSION_MINUTES;
    const two = (n: number) => String(n).padStart(2, '0');
    return { from: startTime, to: `${two(Math.floor(end / 60))}:${two(end % 60)}` };
  }
  return TIME_SLOTS[timeSlot as TimeSlot] ?? null;
}

interface ProposedTime {
  proposedTimeSlot: string | null;
  proposedStartTime: string | null;
}

/** The hours an offer moves the prestation to; null when it keeps those asked. */
export const proposedHours = (offer: ProposedTime): Hours | null =>
  hoursOf({ timeSlot: offer.proposedTimeSlot, startTime: offer.proposedStartTime });

/** The hours of the prestation: the offer's, else those asked. */
export const sessionHours = (
  quote: AskedTime,
  offer?: ProposedTime | null,
): Hours | null => (offer && proposedHours(offer)) ?? hoursOf(quote);

/**
 * When a prestation starts and ends. `day` is a calendar date (a `DATE` column, read
 * as UTC midnight); the hours are Paris hours, summer or winter.
 */
export function sessionWindow(day: Date, { from, to }: Hours) {
  return {
    startsAt: parisMinute(day, minutesOf(from)),
    endsAt: parisMinute(day, minutesOf(to)),
    /** As bookings store it: `09:00-13:00`. */
    label: `${from}-${to}`,
  };
}

export { parisToday };

export const QUOTE_STATUSES = [
  'submitted',
  'in_review',
  'quoted',
  'accepted',
  'declined',
  'chef_declined',
  'cancelled',
  'closed',
] as const;
export type QuoteStatusKey = (typeof QUOTE_STATUSES)[number];

/** The batch cooker may answer: no offer is on the table and nothing is settled. */
export const AWAITING_CHEF: QuoteStatusKey[] = ['submitted', 'in_review', 'declined'];

/** Nothing more can happen to the request. */
export const CLOSED: QuoteStatusKey[] = ['accepted', 'cancelled', 'closed'];

/** An offer the client can still answer. */
export const ACTIVE_OFFER = ['sent', 'viewed'] as const;

export const QUOTE_STATUS_HELP =
  '`submitted`: waiting for the batch cooker’s answer, or for an admin to give it to ' +
  'one when `chef` is null. `quoted`: an offer is waiting for the client. `declined`: ' +
  'the client refused the last offer; the batch cooker may send another. ' +
  '`chef_declined`: the batch cooker turned the request down; an admin must reassign ' +
  'it. `accepted`: the offer was accepted and `booking` is the prestation. ' +
  '`cancelled`: withdrawn by the client. `closed`: closed by Lab’s Food without ' +
  'follow-up. `in_review`: an admin is working on it.';

// ── Dishes in an offer ───────────────────────────────────────────────────────

/** Dishes one offer may carry, menus' and express ones included. */
export const MAX_OFFER_DISHES = 30;
export const MAX_OFFER_MENUS = 5;
/** Express dishes written in one offer. */
export const MAX_EXPRESS_DISHES = 10;
export const EXPRESS_NAME_MAX = 160;
export const EXPRESS_DESCRIPTION_MAX = 1000;

export interface OfferDishLine {
  mealId: string;
  /** The menu it came with; null when added on its own. */
  menuId: string | null;
  position: number;
}

/**
 * The offer's dishes, in the order the client reads them: each menu's dishes
 * together, then the dishes added one by one, then the express ones. A dish met
 * twice (in a menu and on its own, or in two menus) is kept once, where first met.
 */
export function offerDishLines(input: {
  menus: { id: string; dishIds: string[] }[];
  dishIds: string[];
  expressIds: string[];
}): OfferDishLine[] {
  const lines: OfferDishLine[] = [];
  const seen = new Set<string>();
  const add = (mealId: string, menuId: string | null) => {
    if (seen.has(mealId)) return;
    seen.add(mealId);
    lines.push({ mealId, menuId, position: lines.length });
  };
  for (const menu of input.menus) for (const id of menu.dishIds) add(id, menu.id);
  for (const id of input.dishIds) add(id, null);
  for (const id of input.expressIds) add(id, null);
  return lines;
}

/** Where an express dish stands, as the keep-or-drop decision reads it. */
export interface ExpressUses {
  /** Statuses of the offers it is in. */
  offers: string[];
  /** Statuses of the prestations it is in. */
  bookings: string[];
}

/** Before the prestation is done, a dish may still be cooked as written. */
const BOOKING_NOT_DONE = ['pending', 'confirmed', 'shopping', 'cooking'];

/**
 * The batch cooker keeps or drops an express dish once nothing is waiting on it:
 * no offer the client can still accept, no prestation still to be cooked.
 */
export function expressDecisionBlock(
  uses: ExpressUses,
): 'OFFER_PENDING' | 'PRESTATION_PENDING' | null {
  if (uses.offers.some((s) => (ACTIVE_OFFER as readonly string[]).includes(s))) {
    return 'OFFER_PENDING';
  }
  if (uses.bookings.some((s) => BOOKING_NOT_DONE.includes(s)))
    return 'PRESTATION_PENDING';
  return null;
}
