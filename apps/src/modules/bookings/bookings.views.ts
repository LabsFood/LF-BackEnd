import { proposalState } from './domain/proposal.rules';
import {
  CANCELLATION_CHARGE_VIEW,
  toCancellationChargeView,
} from './booking-cancellations.service';
import { chefShops } from './domain/contract.rules';
import {
  cardDeadline,
  cardFailureReason,
  chargeDueAt,
  neverSent,
  requestState,
} from './domain/booking-request.rules';
import { weekdayOf, ymd } from '../../common/paris-time';
import type { Prisma } from '../../generated/prisma/client';
import {
  allergyCheck,
  allergyLabels,
  bookedDish,
  CLIENT_ALLERGY_SELECT,
  DISH_ALLERGEN_SELECT,
} from '../allergies/domain/allergies.rules';
import { shortName } from '../messaging/domain/messaging.rules';
import { CHEF_CESU_INFO_SELECT, toChefCesuInfo } from '../payments/chef-cesu-info';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { ACCEPTED_OFFER } from '../payments/commission-policy';
import {
  COVERING_PAYMENT,
  coversBooking,
  keptCents,
} from '../payments/payment-settlement';
import { CHEF_LEGAL_SELECT, publicChefLegalIdentity } from '../users/chef-legal.views';
import { kitchenView } from '../users/domain/kitchen.rules';
import { bookingEarnings, type EarningsRates } from './domain/earnings';
import { menuFreeze } from './domain/menu-freeze.rules';
import {
  rescheduleWindow,
  type RescheduleKind,
  type RescheduleReason,
} from './domain/reschedule.rules';
import { withdrawalFor, type WithdrawableBooking } from './domain/withdrawal.rules';
import { ISSUE_REASON_LABELS, type IssueReason } from './dto/report-issue.dto';

/**
 * How a booking is shown, per audience. One query per list: everything a row
 * needs comes with it.
 *
 * - The client sees their own bookings: no commission, no net.
 * - The batch cooker sees what they earn, the client's first name and initial, and,
 *   on the detail, what the client cannot eat.
 * - An admin sees everything, the client's email included.
 */
export type Audience = 'client' | 'chef' | 'admin';

export const BOOKING_LIST_INCLUDE = {
  client: {
    select: {
      id: true,
      fullName: true,
      email: true,
      avatarUrl: true,
      deletedAt: true,
      archivedEmail: true,
      // Read to say "verified" or why not; the values never leave in a list.
      clientProfile: { select: CLIENT_ALLERGY_SELECT },
    },
  },
  chefProfile: { select: CHEF_CESU_INFO_SELECT },
  serviceOffer: { select: { id: true, name: true, shoppingIncluded: true } },
  // A new time waiting for an answer: lists show it, late ones first in the console.
  reschedules: {
    where: { status: 'pending' },
    take: 1,
    select: { status: true, kind: true, expiresAt: true },
  },
  // Money that came in, or a declaration waiting for its answer.
  // Recettes lot 6: the service only; groceries are paid apart.
  payments: {
    where: {
      purpose: 'service',
      OR: [{ status: 'pending' }, ...COVERING_PAYMENT.OR],
    },
    select: {
      method: true,
      status: true,
      amountTtc: true,
      refundedAmount: true,
      giftCard: { select: { codeLast4: true, balanceCents: true } },
      commission: { select: { amountTtcCents: true, rateBps: true } },
    },
  },
  // The promo or referral reduction (MajorD, 23/12): one live per booking at most.
  discounts: {
    where: { side: 'client', releasedAt: null },
    take: 1,
    select: { source: true, kind: true, value: true, code: true, amountCents: true },
  },
  quote: { select: { allergies: true, diet: true, offers: ACCEPTED_OFFER } },
  // Recettes lot 6: where the groceries stand; the detail is at …/groceries.
  groceryRun: {
    select: {
      status: true,
      budgetCents: true,
      holdPlacedAt: true,
      receiptsSubmittedAt: true,
      cancelledAt: true,
      capturedCents: true,
    },
  },
  _count: { select: { bookingMeals: true } },
  // « Sessions régulières »: the rhythm this session belongs to.
  seriesDate: {
    select: {
      series: {
        select: { id: true, everyWeeks: true, startsOn: true },
      },
    },
  },
  // The dishes ride on every row: a list that says "dishes to define" for a booking
  // that has three is wrong, and the names are cheap (a page is at most a few dozen).
  // The recipe stays off the booking (FLOW-02 §8): it is on the recipe sheet.
  bookingMeals: {
    include: { meal: { select: { ...DISH_ALLERGEN_SELECT, name: true } } },
  },
} satisfies Prisma.BookingInclude;

export const RESCHEDULE_VIEW = {
  id: true,
  proposedByRole: true,
  fromStartsAt: true,
  toStartsAt: true,
  status: true,
  kind: true,
  reason: true,
  reasonNote: true,
  expiresAt: true,
  decidedAt: true,
  createdAt: true,
} as const satisfies Prisma.BookingRescheduleSelect;

export type RescheduleRow = Prisma.BookingRescheduleGetPayload<{
  select: typeof RESCHEDULE_VIEW;
}>;

/** A proposal to move a prestation, as both sides and admins see it. */
export const toRescheduleView = (row: RescheduleRow) => ({
  id: row.id,
  proposedBy: row.proposedByRole as 'client' | 'chef' | 'admin',
  from: row.fromStartsAt,
  to: row.toStartsAt,
  status: row.status,
  /** `late`: inside the 48 h before the start (lot 2): 12 h to answer. */
  kind: row.kind as RescheduleKind,
  reason: row.reason as RescheduleReason | null,
  reasonNote: row.reasonNote,
  expiresAt: row.expiresAt,
  decidedAt: row.decidedAt,
  proposedAt: row.createdAt,
});

/**
 * Which moves are still possible (MajorD 17/12): one accepted ordinary move per
 * side, one late move per prestation. The rest (dates, status) is checked when
 * proposing.
 */
export const rescheduleAllowance = (history: readonly RescheduleRow[]) => {
  // The team's moves (`admin`) never use up a side's.
  const accepted = history.filter(
    (row) => row.status === 'accepted' && row.proposedByRole !== 'admin',
  );
  const standardUsed = (side: 'client' | 'chef') =>
    accepted.some((row) => row.kind === 'standard' && row.proposedByRole === side);
  return {
    client: !standardUsed('client'),
    chef: !standardUsed('chef'),
    late: !accepted.some((row) => row.kind === 'late'),
  };
};

const pendingOf = (rows: readonly RescheduleRow[]) => {
  const pending = rows.find((row) => row.status === 'pending');
  return pending ? toRescheduleView(pending) : null;
};

export const BOOKING_DETAIL_INCLUDE = {
  ...BOOKING_LIST_INCLUDE,
  client: {
    select: {
      ...BOOKING_LIST_INCLUDE.client.select,
      clientProfile: {
        select: {
          ...CLIENT_ALLERGY_SELECT,
          dietaryPreferences: true,
          kitchenEquipment: true,
          kitchenEquipmentAt: true,
          kitchenNotes: true,
        },
      },
    },
  },
  photos: { orderBy: { takenAt: 'asc' } },
  // « À prévoir pour la prochaine session »: the notes this prestation took along.
  clientMemos: {
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: { id: true, body: true, createdAt: true },
  },
  // A new time waiting for an answer: one at most.
  // Every move asked for, newest first: the pending one, the history, the limits.
  reschedules: { orderBy: { createdAt: 'desc' }, take: 20, select: RESCHEDULE_VIEW },
  // A late cancellation (CGV art. 16 and 17, MajorD 16/12): what is owed, by whom.
  cancellationCharge: { select: CANCELLATION_CHARGE_VIEW },
  // « Signaler un problème » (MajorD 06/12): the last report, open or settled.
  issues: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: {
      id: true,
      reason: true,
      createdAt: true,
      resolution: true,
      resolvedAt: true,
    },
  },
  // CGV art. 3.2: the client reads who they contract with.
  chefProfile: {
    select: {
      ...CHEF_CESU_INFO_SELECT,
      ...CHEF_LEGAL_SELECT,
      sapProfile: {
        select: { ...CHEF_CESU_INFO_SELECT.sapProfile.select, novaCode: true },
      },
    },
  },
} satisfies Prisma.BookingInclude;

type ListRow = Prisma.BookingGetPayload<{ include: typeof BOOKING_LIST_INCLUDE }>;
type DetailRow = Prisma.BookingGetPayload<{ include: typeof BOOKING_DETAIL_INCLUDE }>;

const unique = (values: string[]) => [...new Set(values)];

/** Recettes lot 1, read live: an allergy declared after booking still counts. */
const checkOf = (booking: ListRow) =>
  allergyCheck(
    booking.client.clientProfile,
    booking.bookingMeals.map(bookedDish),
    booking.quote?.allergies ?? [],
  );

/**
 * What came off the price (MajorD, 23/12). `amountTtc` is the total with the reduction
 * already off; `toPayCents` is what is left of it for a card, a CESU or the immediate
 * advance once the gift cards have paid, and the tax credit is on that part only.
 */
function reductionsOf(booking: ListRow, audience: Audience) {
  const total = booking.amountTtc ?? booking.priceCents;
  const cards = booking.payments.filter((payment) => payment.method === 'carte_cadeau');
  const giftCents = cards.reduce((sum, payment) => sum + payment.amountTtc, 0);
  const toPayCents = total - giftCents;
  return {
    /** Offered by Lab’s Food: the batch cooker's net does not move. */
    reduction: booking.discounts?.[0] ?? null,
    grossTtcCents: total + booking.discountCents,
    ...(audience !== 'chef' && {
      giftCards: cards.map((payment) => ({
        last4: payment.giftCard?.codeLast4 ?? '',
        amountCents: payment.amountTtc,
        balanceCents: payment.giftCard?.balanceCents ?? 0,
      })),
      giftCents,
      toPayCents,
      taxCreditCents: toPayCents - afterTaxCredit(toPayCents),
    }),
  };
}

/** A row of "Mes prestations", of a client's bookings, or of the admin list. */
export function toBookingListItem(
  booking: ListRow,
  audience: Audience,
  rates: EarningsRates | null,
) {
  const paid = booking.payments.filter(coversBooking);
  const check = checkOf(booking);
  const move = booking.reschedules.find((row) => row.status === 'pending');
  return {
    id: booking.id,
    pendingReschedule: move
      ? { kind: move.kind as RescheduleKind, expiresAt: move.expiresAt }
      : null,
    reference: booking.reference,
    status: booking.status,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    bookingDate: booking.bookingDate ? ymd(booking.bookingDate) : null,
    timeSlot: booking.timeSlot,
    persons: booking.persons,
    addressLine: booking.addressLine,
    city: booking.addressCity,
    notes: booking.notes,
    shoppingByClient: booking.shoppingByClient,
    /** The offer's price alone; each supplement apart; `amountTtc` is all of it. */
    priceCents: booking.priceCents,
    /** Extra dishes asked for, beyond what the offer covers: the batch cooker cooks them. */
    extraMeals: booking.extraMeals,
    extraPersonsCents: booking.extraPersonsCents,
    extraMealsCents: booking.extraMealsCents,
    /** Portions beyond those the offer covers, all dishes together. */
    extraPortionsCents: booking.extraPortionsCents,
    shoppingFeeCents: booking.shoppingFeeCents,
    /** Recettes lot 4: « Courses faites », and the receipt total the chef may have typed. */
    groceriesValidatedAt: booking.groceriesValidatedAt,
    groceriesAmountCents: booking.groceriesAmountCents,
    amountTtc: booking.amountTtc,
    amountAfterTax: booking.amountAfterTax,
    ...reductionsOf(booking, audience),
    currency: booking.currency,
    arrivedAt: booking.arrivedAt,
    createdAt: booking.createdAt,
    mealsCount: booking._count.bookingMeals,
    /** The series this session belongs to (`weekday`: 0 is Monday); null for a single one. */
    series: booking.seriesDate
      ? {
          id: booking.seriesDate.series.id,
          everyWeeks: booking.seriesDate.series.everyWeeks,
          weekday: weekdayOf(booking.seriesDate.series.startsOn),
        }
      : null,
    /** `verified` only when nothing is left to check by hand; the reasons say what is. */
    allergyCheck: check.allergyCheck,
    allergyCheckReasons: check.allergyCheckReasons,
    // Recettes lot 3 (LF-0269): computed from `startsAt`, never stored.
    ...menuFreeze(booking),
    meals: booking.bookingMeals.map((line) => ({
      mealId: line.mealId,
      name: line.meal.name,
      portions: line.portions,
      recipeVersion: line.recipeVersion,
      /** Lot 3 (LF-0268): the allergens kept for this prestation; null until pinned. */
      allergensSnapshot: line.pinnedAt ? line.allergensSnapshot : null,
      pinnedAt: line.pinnedAt,
      /** The client accepted the allergy alert of this dish, at that moment. */
      allergyAckAt: line.allergyAckAt,
    })),
    client: {
      id: booking.client.id,
      name:
        audience === 'chef'
          ? shortName(booking.client.fullName)
          : booking.client.fullName,
      avatarUrl: booking.client.avatarUrl,
      /** The client deleted their account: it is archived, read-only (MajorD 08/12). */
      archived: booking.client.deletedAt !== null,
      // An archived account's `email` is an `@deleted.invalid` placeholder.
      ...(audience === 'admin' && {
        email: booking.client.deletedAt
          ? booking.client.archivedEmail
          : booking.client.email,
      }),
    },
    chef: { id: booking.chefProfile.id, displayName: booking.chefProfile.displayName },
    serviceOffer: booking.serviceOffer && {
      id: booking.serviceOffer.id,
      name: booking.serviceOffer.name,
    },
    /** `cb`, `avance_immediate`, `cesu`: a booking can be split between two. */
    // A card intent left `pending` may be abandoned for good: only money that came
    // in, or a CESU or URSSAF answer awaited, says how the booking is paid.
    paymentMethods: unique(
      booking.payments
        .filter((payment) => coversBooking(payment) || payment.method !== 'cb')
        .map((payment) => payment.method),
    ),
    paidCents: paid.reduce((sum, payment) => sum + payment.amountTtc, 0),
    /** Set when the client withdrew online (CGV art. 15): the booking is `cancelled`. */
    withdrawnAt: booking.withdrawnAt,
    /**
     * CGV V1 direct booking (decision of 2026-11-19): the method chosen at booking, the
     * card kept for it, and where the request to the batch cooker stands. Null on a
     * booking of the pay-to-confirm model.
     */
    /**
     * A batch cooker's proposal (MajorD, 15/12): the client accepts it before
     * `acceptBy`, then it is `confirmed` and paid after the session. Null otherwise.
     */
    proposal: booking.proposalAcceptBy
      ? {
          state: proposalState(booking),
          acceptBy: booking.proposalAcceptBy,
          acceptedAt: booking.proposalAcceptedAt,
          /** The client also gives the débours mandate when accepting. */
          chefShops: chefShops(booking.serviceOffer, booking),
        }
      : null,
    request: booking.paymentMethod
      ? {
          paymentMethod: booking.paymentMethod,
          state: requestState(booking),
          /**
           * `state` reads `refused` for a request cancelled before its card was saved:
           * true here says the batch cooker never received it.
           */
          neverSent: neverSent(booking),
          /** Until when the card can be saved; null once saved or closed. */
          cardDeadline:
            requestState(booking) === 'awaiting_card' ? cardDeadline(booking) : null,
          /** The bank's last refusal while no card is saved. Not for the batch cooker. */
          cardFailure:
            audience !== 'chef' && booking.cardFailedAt && !booking.cardSavedAt
              ? {
                  at: booking.cardFailedAt,
                  reason: cardFailureReason(booking.cardFailureCode),
                }
              : null,
          card: booking.cardLast4
            ? { brand: booking.cardBrand, last4: booking.cardLast4 }
            : null,
          requestedAt: booking.requestedAt,
          acceptBy: booking.acceptBy,
          acceptedAt: booking.acceptedAt,
          refusedAt: booking.refusedAt,
          refusalReason: booking.refusalReason,
          /** When the price is charged (7.3); null until accepted. */
          chargeAt: booking.acceptedAt
            ? chargeDueAt(
                booking.paymentMethod,
                booking.acceptedAt,
                booking.startsAt,
                booking.endsAt,
              )
            : null,
          chargedAt: booking.autoChargedAt,
        }
      : null,
    ...(audience !== 'client' &&
      rates &&
      bookingEarnings({ ...booking, offer: booking.quote?.offers[0] ?? null }, rates)),
  };
}

export function toBookingDetail(
  booking: DetailRow,
  audience: Audience,
  rates: EarningsRates | null,
) {
  const profile = booking.client.clientProfile;
  return {
    ...toBookingListItem(booking, audience, rates),
    photos: booking.photos.map((photo) => ({
      id: photo.id,
      url: photo.url,
      caption: photo.caption,
      takenAt: photo.takenAt,
    })),
    reschedule: pendingOf(booking.reschedules),
    rescheduleHistory: booking.reschedules.map(toRescheduleView),
    rescheduleAllowance: rescheduleAllowance(booking.reschedules),
    /** The days a new start may take now (`kind`, `earliest`, `latest`); null: no move. */
    rescheduleWindow: rescheduleWindow({
      status: booking.status,
      currentStart: booking.startsAt,
      now: new Date(),
      // Newest first in the history: the window counts from the oldest.
      accepted: booking.reschedules.filter((row) => row.status === 'accepted').reverse(),
      groceriesBought: booking.groceriesValidatedAt !== null,
    }),
    cancellationCharge: booking.cancellationCharge
      ? toCancellationChargeView(booking.cancellationCharge, audience)
      : null,
    /**
     * Dishes holding one of the client's allergens: to replace (`…/meals/replace`),
     * unless the client booked them knowingly (`acknowledged`).
     */
    allergyConflicts: checkOf(booking).allergyConflicts,
    // Read live: an allergy added after booking must still reach the cook.
    ...(audience !== 'client' && {
      allergies: allergyLabels(profile, booking.quote?.allergies ?? []),
      diets: unique([
        ...(profile?.dietaryPreferences ?? []),
        ...(booking.quote?.diet ?? []),
      ]),
      /** « Votre cuisine »: `equipment` is null while the client never answered. */
      kitchen: {
        equipment: profile ? kitchenView(profile) : null,
        notes: profile?.kitchenNotes ?? null,
      },
      clientNotes: booking.clientMemos.map((memo) => ({
        id: memo.id,
        text: memo.body,
        createdAt: memo.createdAt,
      })),
    }),
    /**
     * The batch cooker's last report (« Signaler un problème »), null when none: the
     * card « Signalement envoyé » while `resolvedAt` is null, a new report allowed after.
     */
    ...(audience !== 'client' && { issue: issueView(booking.issues?.[0]) }),
    // A client paying in CESU first adds the batch cooker on their issuer's portal.
    ...(audience === 'client' && { chefCesu: toChefCesuInfo(booking.chefProfile) }),
    // Recettes lot 4 (LF-0296): when each in-app reminder of the shopping list went out.
    ...(audience === 'admin' && {
      shoppingReminders: {
        chefSendAt: booking.listReminderChefAt,
        clientAnswerAt: booking.listReminderClientAt,
        clientFrozenAt: booking.listFrozenNotifiedAt,
        chefGroceriesAt: booking.groceriesReminderAt,
      },
    }),
    /**
     * Recettes lot 6: the groceries paid apart, null when the batch cooker does not
     * shop or no card was saved yet. `guaranteed` once `holdPlacedAt` is set.
     */
    groceries: booking.groceryRun
      ? {
          status: booking.groceryRun.status,
          budgetCents: booking.groceryRun.budgetCents,
          guaranteed: booking.groceryRun.holdPlacedAt !== null,
          receiptsSubmittedAt: booking.groceryRun.receiptsSubmittedAt,
          capturedCents: booking.groceryRun.capturedCents,
          /** The groceries were cancelled (MajorD 06/12): the red banner of the prestation. */
          cancelledAt: booking.groceryRun.cancelledAt,
        }
      : null,
    /** The boxes ticked and when the contract was concluded (CGV art. 5.1). */
    contract: {
      version: booking.contractVersion,
      cgvAcceptedAt: booking.cgvAcceptedAt,
      deboursMandateAcceptedAt: booking.deboursMandateAcceptedAt,
      earlyExecutionRequestedAt: booking.earlyExecutionRequestedAt,
      concludedAt: booking.concludedAt,
    },
    ...(audience !== 'chef' && {
      chef: {
        id: booking.chefProfile.id,
        displayName: booking.chefProfile.displayName,
        legalIdentity: publicChefLegalIdentity(booking.chefProfile),
      },
      withdrawal: withdrawalView(booking, paidOf(booking), new Date()),
      /** The contract documents, at `GET /me/bookings/{id}/documents/{kind}`. */
      documents: bookingDocuments(booking),
    }),
  };
}

function issueView(issue: DetailRow['issues'][number] | undefined) {
  if (!issue) return null;
  return {
    id: issue.id,
    reason: issue.reason,
    reasonLabel: ISSUE_REASON_LABELS[issue.reason as IssueReason] ?? issue.reason,
    reportedAt: issue.createdAt,
    resolution: issue.resolution,
    resolvedAt: issue.resolvedAt,
  };
}

/** Refunds off: what a withdrawal still has to give back. */
const paidOf = (booking: ListRow) =>
  booking.payments
    .filter(coversBooking)
    .reduce((sum, payment) => sum + keptCents(payment), 0);

/**
 * The « Se rétracter » button (CGV art. 15.2): offered while `open`, until
 * `availableUntil`. Once sent: when, and what remains due and to refund.
 * `null` before the contract is concluded: a pending booking is simply cancelled.
 */
export function withdrawalView(
  booking: WithdrawableBooking & { withdrawalDueCents: number | null },
  paidCents: number,
  now: Date,
) {
  const rule = withdrawalFor(booking, paidCents, now);
  if (booking.withdrawnAt) {
    const due = booking.withdrawalDueCents;
    return {
      open: false,
      refusal: rule.refusal,
      availableUntil: rule.availableUntil,
      submittedAt: booking.withdrawnAt,
      amountDueCents: due,
      // What is left to give back: an admin refunding brings it down.
      refundCents: due === null ? null : Math.max(0, paidCents - due),
    };
  }
  if (!booking.concludedAt) return null;
  return {
    open: rule.refusal === null,
    refusal: rule.refusal,
    availableUntil: rule.availableUntil,
    submittedAt: null,
    amountDueCents: rule.dueCents,
    refundCents: rule.refundCents,
  };
}

/** Every document a booking may list; the download route accepts exactly these. */
export const BOOKING_DOCUMENT_KINDS = [
  'cgv',
  'withdrawal-form',
  'debours-mandate',
  'groceries-statement',
] as const;

export type BookingDocumentKind = (typeof BOOKING_DOCUMENT_KINDS)[number];

/** The documents of a booking's contract, each a PDF the client can download. */
export function bookingDocuments(booking: {
  reference: string | null;
  id: string;
  contractVersion: string | null;
  concludedAt: Date | null;
  deboursMandateAcceptedAt: Date | null;
  /** Lot 6: the relevé de débours exists once the receipts are deposited. */
  groceryRun?: { receiptsSubmittedAt: Date | null; cancelledAt?: Date | null } | null;
}): { kind: BookingDocumentKind; filename: string; revokedAt?: Date }[] {
  const ref = booking.reference ?? booking.id;
  return [
    ...(booking.contractVersion
      ? [
          {
            kind: 'cgv' as const,
            filename: `CGV-LabsFood-v${booking.contractVersion}.pdf`,
          },
        ]
      : []),
    ...(booking.contractVersion || booking.concludedAt
      ? [
          {
            kind: 'withdrawal-form' as const,
            filename: `formulaire-retractation-${ref}.pdf`,
          },
        ]
      : []),
    // Groceries cancelled, on time or late: the mandate is revoked (MajorD 06/12). The
    // client reads « mandat révoqué » instead of a link; the console keeps the PDF.
    ...(booking.deboursMandateAcceptedAt
      ? [
          {
            kind: 'debours-mandate' as const,
            filename: `mandat-debours-${ref}.pdf`,
            ...(booking.groceryRun?.cancelledAt && {
              revokedAt: booking.groceryRun.cancelledAt,
            }),
          },
        ]
      : []),
    ...(booking.groceryRun?.receiptsSubmittedAt
      ? [
          {
            kind: 'groceries-statement' as const,
            filename: `releve-debours-${ref}.pdf`,
          },
        ]
      : []),
  ];
}
