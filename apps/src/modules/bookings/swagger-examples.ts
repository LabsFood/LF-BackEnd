import { applyDecorators } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';

/** One row of a list: what "Mes prestations" shows, as the batch cooker sees it. */
export const BOOKING_ITEM_EXAMPLE = {
  id: '7b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a88',
  reference: 'LF-2026-0042',
  status: 'confirmed',
  startsAt: '2026-10-21T07:00:00.000Z',
  endsAt: '2026-10-21T10:00:00.000Z',
  bookingDate: '2026-10-21',
  timeSlot: '09:00-12:00',
  persons: 4,
  addressLine: '12 rue des Lilas, 75011 Paris',
  city: 'Paris',
  notes: 'Digicode 4521B, 3e étage.',
  shoppingByClient: false,
  priceCents: 24000,
  extraMeals: 0,
  extraPersonsCents: 1500,
  extraMealsCents: 0,
  extraPortionsCents: 0,
  shoppingFeeCents: 1500,
  amountTtc: 27000,
  amountAfterTax: 13500,
  currency: 'EUR',
  arrivedAt: null,
  createdAt: '2026-10-14T18:02:11.000Z',
  mealsCount: 3,
  meals: [
    {
      mealId: 'd3eebc99-9c0b-4ef8-bb6d-6bb9bd380a44',
      name: 'Poulet yassa',
      portions: 4,
      recipeVersion: 2,
    },
  ],
  client: {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    name: 'Sophie M.',
    avatarUrl: null,
  },
  chef: { id: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33', displayName: 'Chef Marie D.' },
  serviceOffer: { id: '9c3ebc99-9c0b-4ef8-bb6d-6bb9bd380a99', name: 'Session 3 h' },
  paymentMethods: ['cb'],
  paidCents: 24000,
  // « Prix net »: 240 € TTC is 218,18 € HT; 15 % of it to Lab’s Food, 21,82 € of VAT.
  netCents: 18545,
  collectedNetCents: 18545,
  commissionCents: 3273,
  vatCents: 2182,
  commissionEstimated: false,
};

export const BOOKING_DETAIL_EXAMPLE = {
  ...BOOKING_ITEM_EXAMPLE,
  photos: [],
  // A new time waiting for an answer (`RESCHEDULE_EXAMPLE`), else null.
  reschedule: null,
  allergies: ['arachides'],
  diets: ['sans-porc'],
};

const without = (example: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(example).filter(([key]) => !keys.includes(key)));

/** The client never sees the commission, the net, or their own diet sheet. */
const BATCH_COOKER_ONLY = [
  'netCents',
  'collectedNetCents',
  'commissionCents',
  'vatCents',
  'commissionEstimated',
  'allergies',
  'diets',
];
const FULL_CLIENT = { ...BOOKING_ITEM_EXAMPLE.client, name: 'Sophie Martin' };

export const CLIENT_ITEM_EXAMPLE = {
  ...without(BOOKING_ITEM_EXAMPLE, BATCH_COOKER_ONLY),
  client: FULL_CLIENT,
};

export const CLIENT_DETAIL_EXAMPLE = {
  ...without(BOOKING_DETAIL_EXAMPLE, BATCH_COOKER_ONLY),
  client: FULL_CLIENT,
  chefCesu: {
    chefProfileId: BOOKING_ITEM_EXAMPLE.chef.id,
    chefDisplayName: BOOKING_ITEM_EXAMPLE.chef.displayName,
    acceptsCesu: true,
    payeeNan: '1234567',
    payeeName: 'Lab’s Food',
    supportedIssuers: ['pluxee', 'edenred', 'up', 'bimpli', 'domiserve', 'other'],
  },
};

const ADMIN_CLIENT = { ...FULL_CLIENT, email: 'sophie.martin@example.com' };
export const ADMIN_ITEM_EXAMPLE = { ...BOOKING_ITEM_EXAMPLE, client: ADMIN_CLIENT };
export const ADMIN_DETAIL_EXAMPLE = { ...BOOKING_DETAIL_EXAMPLE, client: ADMIN_CLIENT };

export const ApiBookingId = () =>
  applyDecorators(
    ApiParam({
      name: 'id',
      description: 'The booking id.',
      example: '7b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a88',
    }),
  );

/** The statuses and who moves them, said once for every PATCH. */
export const STATUS_HELP =
  'A booking is `pending` until its payments cover it, then `confirmed` (a custom ' +
  'request’s booking is `confirmed` at once and paid afterwards). The batch cooker ' +
  'then moves it to `shopping`, `cooking` (the arrival on site, from 2 h before the ' +
  'start: it records `arrivedAt`) and `delivered`; either side closes it ' +
  '`completed`. Client or batch cooker may cancel while nothing is paid and, once ' +
  'confirmed, before the start.\n\n' +
  'A CGV V1 request (`request` set) is `pending` until the batch cooker accepts it ' +
  '(`POST /chef/bookings/{id}/accept`, within 48 h) or refuses it; unanswered, it is ' +
  'cancelled. An unpaid `pending` booking of the older model holds its slot 72 h: ' +
  'both sides are reminded at 48 h, then it is cancelled.';

export const RESCHEDULE_EXAMPLE = {
  id: '5b2e…',
  proposedBy: 'chef',
  from: '2026-10-21T07:00:00.000Z',
  to: '2026-10-28T08:00:00.000Z',
  status: 'pending',
  kind: 'standard',
  reason: 'health',
  reasonNote: null,
  expiresAt: '2026-10-17T09:30:00.000Z',
  decidedAt: null,
  proposedAt: '2026-10-15T09:30:00.000Z',
};

export const RESCHEDULE_HELP =
  'A confirmed prestation moves when one side proposes a new start, with a reason, ' +
  'and the other confirms it; the duration, price and payments stay. More than 48 h ' +
  'before the start (`standard`): the new start more than 48 h away and at most 30 ' +
  'days after the first date, one accepted move per side, 48 h to answer cut short ' +
  'to 48 h before the start. Inside the 48 h, until 2 h before (`late`, an unforeseen ' +
  'event): the new start at least 2 h away and at most 14 days after the first date ' +
  '(3 once the groceries are bought), one late move per prestation, 12 h to answer, ' +
  'never past 2 h before the start. Unanswered, the prestation keeps its time. The ' +
  'dishes frozen stay frozen; a groceries hold not yet spent is placed again at the ' +
  'new lock. The other side gets an email and a bell.';

export const RESCHEDULE_PROPOSE_CONFLICTS =
  '`BOOKING_NOT_RESCHEDULABLE`: not confirmed, or a new start too close. ' +
  '`RESCHEDULE_TOO_LATE`: less than 2 h before the start. ' +
  '`RESCHEDULE_LIMIT_REACHED`: this side already moved it once (or a late move was ' +
  'made). `RESCHEDULE_OUT_OF_WINDOW`: too far after the first date. ' +
  '`RESCHEDULE_PENDING`: a new time already waits for an answer. ' +
  '`CHEF_ALREADY_BOOKED`: the batch cooker has another prestation then (their ' +
  'working hours are not read: the other side accepts or not). A new time starts ' +
  'on the hour, else `422 VALIDATION_FAILED`.';

export const RESCHEDULE_DECIDE_CONFLICTS =
  '`RESCHEDULE_OWN_PROPOSAL`: the proposer cannot confirm or decline their own. ' +
  '`RESCHEDULE_NOT_YOURS`: only the proposer withdraws. `RESCHEDULE_EXPIRED`: too ' +
  'late, the prestation keeps its time. `BOOKING_NOT_RESCHEDULABLE`, ' +
  '`CHEF_ALREADY_BOOKED` or `CHANGED_MEANWHILE` on confirming.';
