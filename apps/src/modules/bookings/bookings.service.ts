import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SentryCron } from '@sentry/nestjs';

import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest } from '../../common/logging/request-context';
import { buildPaginationMeta, resolvePageBounds } from '../../common/dto/pagination.dto';
import { parisHhmm, parisToday } from '../../common/paris-time';
import { BookingStatus, MealStatus, Prisma } from '../../generated/prisma/client';
import { CARD_ONLY_OUTSIDE_FRANCE } from '../../common/commune.rules';
import { cardOnlyForClient } from '../users/french-tax-resident';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  alertedDishes,
  bookedDish,
  CLIENT_ALLERGY_SELECT,
  checkable,
  conflicts,
  DISH_ALLERGEN_SELECT,
  menuRefusal,
} from '../allergies/domain/allergies.rules';
import { AvailabilityService } from '../calendar/availability.service';
import { changedMeanwhile } from '../dishes/dishes.service';
import {
  menuFrozen,
  shoppingByClient as shoppingIsTheClients,
} from '../dishes/domain/content.errors';
import { householdPortions } from '../dishes/domain/recipes.rules';

/** A dish booked for a client without a household on file. */
const DEFAULT_PORTIONS = 4;
import { OFFERED_METHODS_SELECT, offeredMethods } from '../payments/chef-cesu-info';
import { rateInForce } from '../payments/commission-policy';
import { BookingCodesService } from '../codes/booking-codes.service';
import { chefCommissionInForce } from '../platform-settings/chef-tier-grid';
import { assertNoCommissionBlock } from '../payments/commission-standing';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { COVERING_PAYMENT } from '../payments/payment-settlement';
import { passMemosOn } from '../household/pass-memos';
import { NotificationsService } from '../notifications/notifications.service';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { takePlanOver } from '../meal-plans/plan-booking';
import { UsersService } from '../users/users.service';
import { BookingAlertsService } from './booking-alerts.service';
import { BookingCancellationsService } from './booking-cancellations.service';
import { BookingsMailer } from './bookings.mailer';
import {
  Audience,
  BOOKING_DETAIL_INCLUDE,
  BOOKING_LIST_INCLUDE,
  toBookingDetail,
  toBookingListItem,
} from './bookings.views';
import { ARRIVAL_WINDOW_MS, canTransition } from './domain/booking-status';
import { contractConsentRequired } from './domain/contract.errors';
import type { EarningsRates } from './domain/earnings';
import { frozenSince, isMenuFrozen } from './domain/menu-freeze.rules';
import { overlapAs, overlapOrChangedMeanwhile } from './domain/booking-overlap';
import { clearHandSetDates, moveEffects } from './domain/move-effects';
import { RESCHEDULE_NOTICE_MS } from './domain/reschedule.rules';
import { mealCountProblem } from './domain/meal-count.rules';
import { proposalAcceptBy as proposalDeadline } from './domain/proposal.rules';
import {
  acceptedConsents,
  chefShops,
  consentsAuditMetadata,
  contractGaps,
  mandateProof,
  mergeConsents,
  type ContractState,
} from './domain/contract.rules';
import {
  ACCEPT_WINDOW_MS,
  CARD_WAIT_MS,
  methodProblem,
  type ChosenMethod,
  type MethodProblem,
  REQUEST_STATES,
  type RequestState,
  requestStateWhere,
} from './domain/booking-request.rules';
import {
  bookingAmounts,
  coveredPortions,
  OFFER_SUPPLEMENTS_SELECT,
  offerRules,
  reprice,
  shoppingFee,
  supplementRulesInForce,
  supplementsFor,
} from './domain/pricing';
import {
  AdminBookingsQueryDto,
  AdminUpdateBookingDto,
  BookingMealDto,
  ContractConsentsDto,
  ReplaceMealDto,
  NewBookingDto,
} from './dto/bookings.dto';

type Caller =
  | { role: 'client'; userId: string }
  | { role: 'chef'; userId: string; chefProfileId: string }
  | { role: 'admin'; userId: string };

/** A booking being written, as `onCreated` reads it inside the same transaction. */
export interface CreatedBooking {
  id: string;
  clientId: string;
  chefProfileId: string;
  serviceOfferId: string;
  startsAt: Date;
  endsAt: Date;
}

/** `BookingSeriesService`: the held slot this confirms, what to write with the row. */
interface CreateOptions {
  seriesDateId?: string;
  onCreated?: (tx: Prisma.TransactionClient, created: CreatedBooking) => Promise<void>;
}

const HOUR_MS = 60 * 60 * 1000;
/** An unpaid `pending` booking holds its slot this long… */
export const HOLD_MS = 72 * HOUR_MS;
/** …and both sides are reminded when this much has passed. */
export const REMIND_AFTER_MS = 48 * HOUR_MS;

/**
 * Money that came in, or is on its way: a settled payment, or a CESU declaration or
 * an URSSAF request waiting for its answer. A card intent left `pending` is not:
 * an abandoned one stays `pending` for ever (`coveredAmount`).
 */
const MONEY_IN = {
  // The prestation's money: a courses hold (lot 6) is released with the booking.
  purpose: 'service',
  OR: [
    ...COVERING_PAYMENT.OR,
    { status: 'pending', method: { in: ['cesu', 'avance_immediate'] } },
  ],
} satisfies Prisma.PaymentWhereInput;

const UNPAID_HOLD = {
  status: 'pending',
  // A CGV V1 request waits for the batch cooker, not for a payment.
  paymentMethod: null,
  // A batch cooker's proposal waits for the client's answer, not for a payment.
  proposalAcceptBy: null,
  payments: { none: MONEY_IN },
} satisfies Prisma.BookingWhereInput;

/** Addressed to the client, in French: the screen shows them as written. */
const METHOD_PROBLEM_MESSAGES: Record<MethodProblem, string> = {
  METHOD_NOT_OFFERED: 'Ce batch cooker n’accepte pas ce moyen de paiement.',
  CARD_NOT_AVAILABLE:
    'Ce batch cooker ne peut pas encore recevoir de paiement : réservation impossible pour le moment.',
  URSSAF_LINK_REFUSED: 'L’URSSAF a refusé le rattachement à ce batch cooker.',
  URSSAF_LINK_NONE:
    'L’avance immédiate demande un rattachement à ce batch cooker, à faire une fois avant de réserver.',
  URSSAF_DOSSIER_MISSING:
    'L’avance immédiate demande d’abord votre dossier URSSAF (identité, coordonnées bancaires).',
};

const notFound = () =>
  new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });

const invalid = (message: string, code = 'VALIDATION_FAILED') =>
  new UnprocessableEntityException({ code, message });

/**
 * The dishes against the offer's fixed count (`MEAL_COUNT_MISMATCH`, naming the
 * count, or `EXTRA_MEALS_NOT_OFFERED`); nothing to check on an offer without one.
 */
const assertMealCount = (
  mealsIncluded: number | null,
  chosen: number,
  extraMeals: number,
) => {
  const problem = mealCountProblem(mealsIncluded, chosen, extraMeals);
  if (problem === 'EXTRA_MEALS_NOT_OFFERED') {
    throw invalid('This offer is a fixed number of dishes: no extra dish.', problem);
  }
  if (problem) {
    throw new UnprocessableEntityException({
      code: problem,
      message: `This offer includes ${mealsIncluded} dishes: choose exactly that many.`,
      mealsIncluded,
    });
  }
};

/** The names of the fields a PATCH sent, for the log and the audit; never their values. */
const changedKeys = (dto: object) =>
  Object.entries(dto)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** What `bookings` stores of a prestation's time, as the agenda reads it. */
export const schedule = (startsAt: Date, endsAt: Date) => ({
  startsAt,
  endsAt,
  bookingDate: parisToday(startsAt),
  timeSlot: `${parisHhmm(startsAt)}-${parisHhmm(endsAt)}`,
});

/**
 * Bookings, by audience: a client's own (`/me/bookings`), a batch cooker's
 * prestations (`/chef/bookings`), every booking (`/admin/bookings`). The audience's
 * filter is applied last to every query, so a booking outside it is a 404.
 *
 * A booking is created `pending` and priced here. A CGV V1 request (`paymentMethod`
 * set) is confirmed by the batch cooker's acceptance (`BookingRequestsService`); an
 * older one by its payment (`settlePayment`), unpaid holding the slot 72 h
 * (`expireUnpaid`). Never by a PATCH except an admin's.
 */
@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly lists: ShoppingListsService,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
    private readonly mailer: BookingsMailer,
    private readonly config: ConfigService,
    private readonly geo: GeoService,
    private readonly notifications: NotificationsService,
    private readonly alerts: BookingAlertsService,
    private readonly cancellations: BookingCancellationsService,
    private readonly bookingCodes: BookingCodesService,
  ) {}

  // ── By audience ───────────────────────────────────────────────────────────

  async listFor(role: Audience, clerkUserId: string, query: AdminBookingsQueryDto = {}) {
    const caller = await this.caller(role, clerkUserId);
    const bounds = resolvePageBounds(query);
    const where: Prisma.BookingWhereInput = {
      ...(query.status && { status: query.status }),
      ...((query.from || query.to) && {
        startsAt: {
          ...(query.from && { gte: query.from }),
          ...(query.to && { lt: query.to }),
        },
      }),
      ...(query.clientId && { clientId: query.clientId }),
      ...(query.chefId && { chefProfileId: query.chefId }),
      ...this.scope(caller),
      // Apart, under AND: the request filter has its own `status`, and the search its own OR.
      AND: [
        ...(query.request ? [requestStateWhere(query.request)] : []),
        ...(query.q ? [bookingSearchWhere(query.q)] : []),
        ...(query.series
          ? [{ seriesDate: query.series === 'regular' ? { isNot: null } : { is: null } }]
          : []),
        ...(query.reschedule
          ? [
              {
                reschedules: {
                  some: {
                    status: 'pending',
                    ...(query.reschedule === 'late' && { kind: 'late' }),
                  },
                },
              },
            ]
          : []),
      ],
    };
    // The agenda reads forward; a client and the back office want the latest first.
    const order = query.order ?? (role === 'chef' ? 'asc' : 'desc');
    const [rows, total, rates] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: BOOKING_LIST_INCLUDE,
        orderBy: [{ startsAt: order }, { id: order }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.booking.count({ where }),
      this.rates(role),
    ]);
    return {
      data: rows.map((row) => toBookingListItem(row, role, rates)),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /**
   * `GET /admin/bookings/counts`: how many bookings in each status and each request
   * state, over the whole base, so each choice of the console's filters shows its count.
   */
  async adminCounts() {
    // The total is the sum of the statuses: one pass over the table instead of two.
    const [byStatus, byRequest] = await Promise.all([
      this.prisma.booking.groupBy({ by: ['status'], _count: { _all: true } }),
      Promise.all(
        REQUEST_STATES.map((state) =>
          this.prisma.booking.count({ where: requestStateWhere(state) }),
        ),
      ),
    ]);
    const status = Object.fromEntries(
      Object.values(BookingStatus).map((s) => [s, 0]),
    ) as Record<BookingStatus, number>;
    for (const g of byStatus) status[g.status] = g._count._all;
    const total = byStatus.reduce((sum, g) => sum + g._count._all, 0);
    const request = Object.fromEntries(
      REQUEST_STATES.map((state, i) => [state, byRequest[i]]),
    ) as Record<RequestState, number>;
    return { total, status, request };
  }

  async detailFor(role: Audience, clerkUserId: string, id: string) {
    return this.view(await this.caller(role, clerkUserId), id);
  }

  /**
   * A `pending` booking, priced here from the service offer. A batch cooker books for a client they already know;
   * the client accepts by paying.
   *
   * Sent twice with the same `requestId` (the answer was lost on the way), it answers the
   * booking already created: otherwise the first one refuses the second its own slot.
   */
  async create(
    role: Audience,
    clerkUserId: string,
    dto: NewBookingDto & { clientId?: string },
    opts: CreateOptions = {},
  ) {
    const caller = await this.caller(role, clerkUserId);
    const already = await this.alreadyCreated(caller, dto.requestId);
    if (already) return already;
    try {
      return await this.createOnce(caller, dto, opts);
    } catch (error) {
      // The two sent at the same time: the second is refused once the first is written.
      const first = await this.alreadyCreated(caller, dto.requestId);
      if (first) return first;
      throw error;
    }
  }

  private async alreadyCreated(caller: Caller, requestId: string | undefined) {
    if (!requestId) return null;
    const booking = await this.prisma.booking.findFirst({
      where: { requestId, ...this.scope(caller) },
      select: { id: true },
    });
    return booking && this.view(caller, booking.id);
  }

  private async createOnce(
    caller: Caller,
    dto: NewBookingDto & { clientId?: string },
    opts: CreateOptions,
  ) {
    const now = new Date();
    if (dto.startsAt.getTime() <= now.getTime()) {
      throw invalid('`startsAt` must be in the future.');
    }

    const offer = await this.prisma.serviceOffer.findFirst({
      where: {
        id: dto.serviceOfferId,
        isActive: true,
        chefProfile: { isActive: true, isVerified: true },
        ...(caller.role === 'chef' && { chefProfileId: caller.chefProfileId }),
      },
      select: {
        id: true,
        chefProfileId: true,
        durationMinutes: true,
        priceCents: true,
        currency: true,
        shoppingIncluded: true,
        shoppingFeeCents: true,
        mealsIncluded: true,
        ...OFFER_SUPPLEMENTS_SELECT,
        chefProfile: { select: { userId: true } },
      },
    });
    if (!offer) {
      throw new NotFoundException({
        code: 'OFFER_NOT_FOUND',
        message: 'Offer not found.',
      });
    }

    const clientId = caller.role === 'client' ? caller.userId : dto.clientId!;
    if (caller.role !== 'client') {
      await this.assertClient(
        clientId,
        caller.role === 'chef' ? offer.chefProfileId : null,
      );
    }
    if (offer.chefProfile.userId === clientId) {
      throw new ConflictException({
        code: 'SAME_PERSON',
        message: 'A batch cooker cannot book themselves.',
      });
    }
    // An uncollected commission stops a batch cooker taking on new work.
    await assertNoCommissionBlock(
      this.prisma,
      offer.chefProfileId,
      this.config.get<number>('payments.commissionDebitMaxAttempts', 3),
    );
    assertMealCount(offer.mealsIncluded, dto.meals?.length ?? 0, dto.extraMeals ?? 0);
    const rules = offerRules(offer, await supplementRulesInForce(this.prisma));
    // An offer without the shopping leaves it to the client, whatever the caller sent:
    // otherwise neither side would do it, and the client's list would wait for a send.
    const shoppingByClient = (dto.shoppingByClient ?? false) || !offer.shoppingIncluded;
    let portions = DEFAULT_PORTIONS;
    let acks = new Map<string, Date>();
    if (dto.meals?.length) {
      await this.assertMeals(offer.chefProfileId, dto.meals);
      acks = await this.assertAllergies(
        clientId,
        dto.meals.map((meal) => meal.mealId),
        [],
        { fresh: caller.role === 'client' ? dto.acknowledgedMealIds : undefined, now },
      );
      portions =
        coveredPortions(dto.persons, rules) ??
        (await this.householdPortions(clientId, dto.meals));
    }
    await this.geo.assertCommune(dto.addressPostalCode, dto.addressCity, 'addressCity');
    await this.geo.checkStreet(dto.addressLine, dto.addressPostalCode, 'addressLine');
    const address = await this.bookingAddress(clientId, dto);

    // CGV V1 5.1 (decision of 2026-11-19): a client who names the method makes a
    // request the batch cooker accepts; nothing is charged before the session.
    const paymentMethod = caller.role === 'client' ? (dto.paymentMethod ?? null) : null;
    if (paymentMethod) {
      // Monaco (98000): card only (MajorD, 2026-12-02), unless the client declared
      // being fiscally attached to France (06/12).
      if (
        paymentMethod !== 'cb' &&
        (await cardOnlyForClient(this.prisma, address.addressPostalCode, clientId))
      ) {
        throw new UnprocessableEntityException(CARD_ONLY_OUTSIDE_FRANCE);
      }
      await this.assertPaymentMethod(offer.chefProfileId, clientId, paymentMethod);
    }

    // CGV art. 5.1: the client's boxes come with the booking. A batch cooker or an
    // admin cannot tick them: the client does, before paying (`assertPayable`).
    const consents: ContractState = acceptedConsents(
      caller.role === 'client' ? dto.consents : undefined,
      now,
    );
    if (caller.role === 'client') {
      const missing = contractGaps(consents, {
        chefShops: chefShops(offer, { shoppingByClient }),
        startsAt: dto.startsAt,
        // Concluded at the latest when the hold ends (paid) or the batch cooker's delay
        // runs out (request): the 14 days start no later.
        latestConclusion: new Date(
          now.getTime() + (paymentMethod ? CARD_WAIT_MS + ACCEPT_WINDOW_MS : HOLD_MS),
        ),
        bookedAt: now,
      });
      if (missing.length) throw contractConsentRequired(missing, 'booking');
    }

    const endsAt = new Date(dto.startsAt.getTime() + offer.durationMinutes * 60_000);
    // A batch cooker proposes (MajorD, 15/12): the client accepts before it is confirmed.
    const proposalAcceptBy =
      caller.role === 'chef' && !paymentMethod
        ? proposalDeadline(now, dto.startsAt)
        : null;
    if (caller.role === 'chef' && !paymentMethod && !proposalAcceptBy) {
      throw new UnprocessableEntityException({
        code: 'PROPOSAL_TOO_LATE',
        message: 'A proposal is made 24 hours before the start at least.',
      });
    }
    // An admin books on support's word: the override is audited below.
    if (caller.role !== 'admin') {
      await this.availability.assertBookable(offer.chefProfileId, dto.startsAt, endsAt, {
        seriesDateId: opts.seriesDateId,
      });
    }

    // The offer's price, then each supplement on its own line.
    const amounts = bookingAmounts(
      offer.priceCents,
      supplementsFor(
        {
          persons: dto.persons,
          portions: (dto.meals ?? []).map((meal) => meal.portions ?? portions),
          extraMeals: dto.extraMeals ?? 0,
          shoppingFeeCents: shoppingFee(offer, shoppingByClient),
          formule: false,
        },
        rules,
      ),
    );
    // The rate of the batch cooker's tier, kept on the booking so the net they are shown
    // is the net they get. Null outside the grid: the platform commission, as before.
    const commission = await chefCommissionInForce(this.prisma, offer.chefProfileId, {
      clientId,
      now,
    });
    // A wrong code is counted here; the transaction reads it again before using it.
    if (caller.role === 'client') {
      await this.bookingCodes.check(
        {
          clientId,
          chefProfileId: offer.chefProfileId,
          addressCity: address.addressCity ?? null,
          grossTtcCents: amounts.amountTtc,
        },
        dto.promoCode,
      );
    }
    // The database refuses an overlap the check above could not see (same instant).
    const { id } = await this.withReference(now, (reference) =>
      this.prisma.$transaction(async (tx) => {
        const created = await tx.booking.create({
          data: {
            reference,
            requestId: dto.requestId ?? null,
            clientId,
            chefProfileId: offer.chefProfileId,
            serviceOfferId: offer.id,
            ...schedule(dto.startsAt, endsAt),
            persons: dto.persons ?? null,
            ...address,
            notes: dto.notes ?? null,
            shoppingByClient,
            status: 'pending',
            paymentMethod,
            proposalAcceptBy,
            extraMeals: dto.extraMeals ?? 0,
            ...amounts,
            commissionBps: commission.fromGrid ? commission.commissionBps : null,
            currency: offer.currency,
            ...consents,
            ...mandateProof(consents.deboursMandateAcceptedAt !== null, currentRequest()),
            ...(dto.meals?.length && {
              bookingMeals: {
                create: dto.meals.map((meal) => ({
                  mealId: meal.mealId,
                  portions: meal.portions ?? portions,
                  ...(acks.has(meal.mealId) && { allergyAckAt: acks.get(meal.mealId) }),
                })),
              },
            }),
          },
          select: { id: true },
        });
        // Recettes lot 3 (LF-0268): the menu is written, so each dish is pinned now,
        // version and allergens, in the same transaction.
        if (dto.meals?.length) await this.lists.pinRecipes(created.id, { db: tx });
        // Promo code, gift card, and what the batch cooker is let off (MajorD, 23/12).
        await this.bookingCodes.onCreated(
          tx,
          created.id,
          caller.role === 'client'
            ? {
                promoCode: dto.promoCode,
                skipWaiting: dto.skipReduction,
                // Without a method the booking waits for its payment to be confirmed: a
                // gift card, which settles after the session, would leave it waiting.
                useGiftCard: dto.useGiftCard && paymentMethod !== null,
              }
            : null,
        );
        if (caller.role === 'client') await passMemosOn(tx, clientId, created.id);
        if (dto.mealPlanId && caller.role === 'client') {
          await takePlanOver(
            tx,
            { id: created.id, clientId, chefProfileId: offer.chefProfileId },
            dto.mealPlanId,
          );
        }
        await opts.onCreated?.(tx, {
          id: created.id,
          clientId,
          chefProfileId: offer.chefProfileId,
          serviceOfferId: offer.id,
          startsAt: dto.startsAt,
          endsAt,
        });
        return created;
      }),
    ).catch(overlapAs('SLOT_UNAVAILABLE'));

    this.logger.log({
      event: 'booking.created',
      bookingId: id,
      chefProfileId: offer.chefProfileId,
      by: caller.role,
      meals: dto.meals?.length ?? 0,
      paymentMethod,
      amountTtc: amounts.amountTtc,
      extraPersonsCents: amounts.extraPersonsCents,
      extraMealsCents: amounts.extraMealsCents,
      extraPortionsCents: amounts.extraPortionsCents,
      shoppingFeeCents: amounts.shoppingFeeCents,
      ms: Date.now() - now.getTime(),
    });
    if (consents.contractVersion) await this.recordConsents(caller.userId, id, consents);
    if (acks.size) await this.recordAllergyAck(caller.userId, id);
    if (proposalAcceptBy) {
      try {
        await this.notifications.notify(clientId, 'booking.proposed', {
          type: 'booking',
          id,
        });
      } catch (error) {
        this.logger.error(
          { event: 'booking.proposal_notice_failed', bookingId: id },
          stackOf(error),
        );
      }
    }
    if (caller.role === 'admin') {
      await this.audit.record({
        actorType: 'admin',
        actorUserId: caller.userId,
        action: 'booking.created',
        subjectType: 'booking',
        subjectId: id,
        metadata: {
          clientId,
          chefProfileId: offer.chefProfileId,
          availabilitySkipped: true,
        },
      });
    }
    return this.view(caller, id);
  }

  /**
   * Details, while `pending` and only by the client (or an admin, any time), and
   * the status, as `canTransition` allows. A batch cooker's DTO carries the
   * status only: a batch cooker who wants another time cancels and books again.
   */
  async update(
    role: Audience,
    clerkUserId: string,
    id: string,
    dto: AdminUpdateBookingDto & {
      acknowledgedCancellationCents?: number;
      seriousReason?: string;
    },
    /** `chefSetMeals`: the batch cooker sets the dishes, on a confirmed one too. */
    opts: { chefMeals?: boolean } = {},
  ) {
    const caller = await this.caller(role, clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.scope(caller) },
      include: {
        serviceOffer: {
          select: {
            durationMinutes: true,
            shoppingIncluded: true,
            shoppingFeeCents: true,
            mealsIncluded: true,
            ...OFFER_SUPPLEMENTS_SELECT,
          },
        },
        quote: { select: { allergies: true } },
        chefProfile: { select: { userId: true } },
        bookingMeals: {
          select: {
            mealId: true,
            portions: true,
            allergyAckAt: true,
            allergensSnapshot: true,
          },
        },
      },
    });
    if (!booking) throw notFound();

    const admin = caller.role === 'admin';
    const now = new Date();
    const {
      status,
      meals,
      startsAt,
      acknowledgedMealIds,
      acknowledgedCancellationCents,
      cancelledOnBehalfOf,
      cancellationFeeWaivedReason,
      seriousReason,
      rescheduleReason,
      rescheduleReasonNote,
      ...fields
    } = dto;
    const changesDetails =
      meals !== undefined ||
      startsAt !== undefined ||
      Object.values(fields).some((value) => value !== undefined);
    // MajorD 17/12: the batch cooker sets the dishes of a confirmed prestation too.
    const chefMealsOpen = opts.chefMeals === true && booking.status === 'confirmed';
    if (changesDetails && !admin && booking.status !== 'pending' && !chefMealsOpen) {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'Only a pending booking can be changed. Cancel it, or ask Lab’s Food.',
      });
    }

    // The town must be a commune of the postcode; the half not sent is the one booked.
    if (fields.addressCity !== undefined || fields.addressPostalCode !== undefined) {
      await this.geo.assertCommune(
        fields.addressPostalCode ?? booking.addressPostalCode,
        fields.addressCity ?? booking.addressCity,
        'addressCity',
      );
      // A request made for France with the advance or CESU cannot move to Monaco.
      if (
        booking.paymentMethod &&
        booking.paymentMethod !== 'cb' &&
        (await cardOnlyForClient(
          this.prisma,
          fields.addressPostalCode ?? booking.addressPostalCode,
          booking.clientId,
        ))
      ) {
        throw new UnprocessableEntityException(CARD_ONLY_OUTSIDE_FRANCE);
      }
    }

    // Recettes lot 3 (LF-0269, R40): 72 hours before the start the dishes no longer
    // change. A Lab's Food admin may still, for support, and it is recorded below.
    const frozenMenuEdit = meals !== undefined && isMenuFrozen(booking, now);
    if (meals !== undefined || fields.extraMeals !== undefined) {
      assertMealCount(
        booking.serviceOffer.mealsIncluded,
        meals?.length ?? 0,
        fields.extraMeals ?? booking.extraMeals,
      );
    }
    if (frozenMenuEdit && !admin) throw menuFrozen(frozenSince(booking));

    const moving = status !== undefined && status !== booking.status;
    if (moving) await this.assertMove(caller, booking, status, now);
    // CGV art. 16 (MajorD 16/12, 17/12): a late cancellation by the client owes a
    // share of the price; the screen confirms the amount it showed. The batch cooker
    // never owes the client anything. An admin cancelling for the client applies the
    // client's terms; on Lab’s Food's own call, nothing is owed.
    const cancellingSide =
      caller.role === 'admin' ? (cancelledOnBehalfOf ?? 'admin') : caller.role;
    const lateTerms =
      moving && status === 'cancelled'
        ? this.cancellations.termsOf(booking, cancellingSide, now)
        : null;
    if (lateTerms && caller.role === 'client') {
      this.cancellations.assertAcknowledged(
        booking,
        lateTerms,
        acknowledgedCancellationCents,
      );
    }
    let lateChargeId: string | null = null;

    let when: ReturnType<typeof schedule> | undefined;
    if (startsAt) {
      if (!admin && startsAt.getTime() <= now.getTime()) {
        throw invalid('`startsAt` must be in the future.');
      }
      const endsAt = new Date(
        startsAt.getTime() + booking.serviceOffer.durationMinutes * 60_000,
      );
      if (!admin) {
        await this.availability.assertBookable(booking.chefProfileId, startsAt, endsAt, {
          bookingId: id,
        });
      }
      when = schedule(startsAt, endsAt);
    }
    // The team moves a prestation as often as needed (MajorD 17/12): recorded like
    // an accepted move, with the same effects, outside both sides' allowance.
    const teamMove =
      admin &&
      when !== undefined &&
      startsAt!.getTime() !== booking.startsAt.getTime() &&
      ['pending', 'confirmed'].includes(booking.status) &&
      !(moving && status === 'cancelled');
    // Moved by the team at any hour, but never over another prestation.
    if (teamMove) {
      await this.availability.assertNoOtherBooking(
        booking.chefProfileId,
        startsAt!,
        new Date(startsAt!.getTime() + booking.serviceOffer.durationMinutes * 60_000),
        id,
      );
    }
    const persons = fields.persons !== undefined ? fields.persons : booking.persons;
    const rules = offerRules(
      booking.serviceOffer,
      await supplementRulesInForce(this.prisma),
    );
    let portions = DEFAULT_PORTIONS;
    let acks = new Map<string, Date>();
    if (meals?.length) {
      await this.assertMeals(booking.chefProfileId, meals);
      acks = await this.assertAllergies(
        booking.clientId,
        meals.map((meal) => meal.mealId),
        booking.quote?.allergies ?? [],
        {
          fresh: caller.role === 'client' ? acknowledgedMealIds : undefined,
          kept: booking.bookingMeals,
          now,
        },
      );
      portions =
        coveredPortions(persons, rules) ??
        (await this.householdPortions(booking.clientId, meals));
    }
    // Each supplement follows only what changed: the base price, and any line the
    // client did not touch, stay as booked.
    if (fields.shoppingByClient === false && !booking.serviceOffer.shoppingIncluded) {
      fields.shoppingByClient = true;
    }
    const shoppingSwitched =
      fields.shoppingByClient !== undefined &&
      fields.shoppingByClient !== booking.shoppingByClient;
    const personsChanged = persons !== booking.persons;
    let repriced: ReturnType<typeof reprice> | undefined;
    const extraMeals = fields.extraMeals ?? booking.extraMeals;
    const extraMealsChanged = extraMeals !== booking.extraMeals;
    // A batch cooker changing the dishes never moves the price (MajorD 17/12).
    if (
      !opts.chefMeals &&
      (shoppingSwitched || personsChanged || extraMealsChanged || meals !== undefined)
    ) {
      const next = supplementsFor(
        {
          persons,
          portions: meals
            ? meals.map((meal) => meal.portions ?? portions)
            : booking.bookingMeals.map((line) => line.portions),
          extraMeals,
          shoppingFeeCents: shoppingFee(
            booking.serviceOffer,
            fields.shoppingByClient ?? false,
          ),
          formule: Boolean(booking.formuleId),
        },
        rules,
      );
      repriced = reprice(booking, {
        extraPersonsCents: personsChanged
          ? next.extraPersonsCents
          : booking.extraPersonsCents,
        extraMealsCents: extraMealsChanged
          ? next.extraMealsCents
          : booking.extraMealsCents,
        // The people bring portions with them, so either change moves this line.
        extraPortionsCents:
          personsChanged || meals !== undefined
            ? next.extraPortionsCents
            : booking.extraPortionsCents,
        shoppingFeeCents: shoppingSwitched
          ? next.shoppingFeeCents
          : booking.shoppingFeeCents,
      });
    }

    const keptPortions = new Map(
      booking.bookingMeals.map((line) => [line.mealId, line.portions]),
    );
    await this.prisma
      .$transaction(async (tx) => {
        if (meals) {
          await tx.bookingMeal.deleteMany({ where: { bookingId: id } });
          await tx.bookingMeal.createMany({
            data: meals.map((meal) => ({
              bookingId: id,
              mealId: meal.mealId,
              // A dish kept keeps the portions the batch cooker set in the shopping
              // list (MajorD 17/12), unless the persons change with it.
              portions:
                meal.portions ??
                (personsChanged ? undefined : keptPortions.get(meal.mealId)) ??
                portions,
              ...(acks.has(meal.mealId) && { allergyAckAt: acks.get(meal.mealId) }),
            })),
          });
          // Recettes lot 3 (LF-0268): the new menu is pinned, version and allergens.
          await this.lists.pinRecipes(id, { db: tx });
        }
        // Only from the status read above: a payment or an admin acting meanwhile
        // is reloaded, never overwritten.
        await tx.booking.update({
          where: { id, status: booking.status },
          data: {
            ...fields,
            // An admin's explicit amounts win over the recomputed ones.
            ...(repriced && {
              extraPersonsCents: repriced.extraPersonsCents,
              extraMealsCents: repriced.extraMealsCents,
              extraPortionsCents: repriced.extraPortionsCents,
              shoppingFeeCents: repriced.shoppingFeeCents,
              amountTtc: fields.amountTtc ?? repriced.amountTtc,
              amountAfterTax: fields.amountAfterTax ?? repriced.amountAfterTax,
            }),
            ...when,
            ...(teamMove && moveEffects(booking, now)),
            ...(moving && { status }),
            ...(moving &&
              status === 'cooking' &&
              !booking.arrivedAt && { arrivedAt: now }),
          },
        });
        if (repriced || fields.amountTtc !== undefined) {
          await this.bookingCodes.onRepriced(tx, id, {
            fixed: fields.amountTtc !== undefined,
          });
        }
        if (teamMove) {
          await clearHandSetDates(tx, id);
          // A proposal still waiting is overtaken by the team's choice.
          await tx.bookingReschedule.updateMany({
            where: { bookingId: id, status: 'pending' },
            data: { status: 'expired', decidedAt: now },
          });
          await tx.bookingReschedule.create({
            data: {
              bookingId: id,
              proposedByRole: 'admin',
              proposedByUserId: caller.userId,
              fromStartsAt: booking.startsAt,
              toStartsAt: startsAt!,
              status: 'accepted',
              kind:
                booking.startsAt.getTime() - now.getTime() > RESCHEDULE_NOTICE_MS
                  ? 'standard'
                  : 'late',
              reason: rescheduleReason ?? 'other',
              reasonNote: rescheduleReasonNote ?? null,
              expiresAt: now,
              decidedAt: now,
            },
          });
        }
        if (lateTerms) {
          lateChargeId = await this.cancellations.record(
            tx,
            id,
            lateTerms,
            caller.userId,
            now,
            {
              waivedReason:
                caller.role === 'admin' ? cancellationFeeWaivedReason : undefined,
              claimedReason: caller.role === 'client' ? seriousReason : undefined,
            },
          );
        }
      })
      .catch(overlapOrChangedMeanwhile);

    this.logger.log({
      event: moving && status === 'cancelled' ? 'booking.cancelled' : 'booking.updated',
      bookingId: id,
      chefProfileId: booking.chefProfileId,
      by: caller.role,
      from: booking.status,
      to: moving ? status : booking.status,
      fields: changedKeys(dto),
      ...(repriced && { repricedAmountTtc: fields.amountTtc ?? repriced.amountTtc }),
      ms: Date.now() - now.getTime(),
    });
    // A cancelled prestation: the other side must not miss it (MajorD 06/12).
    if (moving && status === 'cancelled') {
      await this.bookingCodes.onCancelled(id);
      await this.alertCancelled(caller.role, id);
    }
    if (lateChargeId) await this.cancellations.afterCancel(lateChargeId);
    if (teamMove) {
      for (const userId of [booking.clientId, booking.chefProfile.userId]) {
        await this.notifications
          .notify(userId, 'booking.rescheduled_by_team', { type: 'booking', id })
          .catch((error: unknown) =>
            this.logger.error(
              { event: 'booking.team_move_not_notified', bookingId: id },
              stackOf(error),
            ),
          );
      }
    }
    // Recettes lot 3 (LF-0272): the dishes are home, the conservation sheet is ready.
    if (moving && status === 'delivered') {
      await this.notifications
        .notify(booking.clientId, 'conservation.ready', { type: 'booking', id })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'booking.conservation_not_notified', bookingId: id },
            stackOf(error),
          ),
        );
    }
    // Custom requests (15/11): the express dishes cooked here can now be kept or dropped.
    if (moving && status === 'delivered') await this.askExpressDecision(id);
    if (meals) await this.refreshList(id, booking);
    // MajorD 17/12: the client is told when the batch cooker changes the dishes.
    if (opts.chefMeals) {
      await this.notifications
        .notify(booking.clientId, 'booking.meals_changed', { type: 'booking', id })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'booking.meals_changed_not_notified', bookingId: id },
            stackOf(error),
          ),
        );
    }
    if ([...acks.values()].includes(now)) await this.recordAllergyAck(caller.userId, id);
    if (admin) {
      await this.audit.record({
        actorType: 'admin',
        actorUserId: caller.userId,
        action: 'booking.updated',
        subjectType: 'booking',
        subjectId: id,
        metadata: {
          from: booking.status,
          to: moving ? status : booking.status,
          fields: changedKeys(dto),
          // Recettes lot 3: the admin changed the dishes of a frozen menu.
          ...(frozenMenuEdit && { menuFrozenOverride: true }),
        },
      });
    }
    return this.view(caller, id);
  }

  /**
   * `PUT /chef/bookings/{id}/meals` (MajorD, 17/12): the batch cooker sets the dishes
   * of a pending or confirmed prestation, until the menu freezes, through the same
   * checks as the client (published dishes of theirs, the offer's count, allergies:
   * a conflict or an unverified dish only the client accepts). The price does not
   * move; the client is notified.
   */
  chefSetMeals(clerkUserId: string, id: string, meals: BookingMealDto[]) {
    return this.update(
      'chef',
      clerkUserId,
      id,
      { meals: meals.map(({ mealId }) => ({ mealId })) },
      { chefMeals: true },
    );
  }

  /**
   * R41: an allergy declared after the menu was validated puts a dish in conflict.
   * The client swaps that dish for another, whatever the status (a frozen menu
   * included, lot 3); only a dish in conflict, and only for a safe one. Since MajorD
   * 06/12 the batch cooker no longer does it: it is the client's booking. They suggest
   * a dish in the thread, and are alerted when the client has chosen.
   */
  async replaceConflictingMeal(
    role: Audience,
    clerkUserId: string,
    id: string,
    dto: ReplaceMealDto,
  ) {
    const caller = await this.caller(role, clerkUserId);
    if (caller.role === 'chef') {
      throw new ForbiddenException({
        code: 'CLIENT_CHOOSES_DISH',
        message:
          'The client chooses the replacing dish: suggest one in the conversation.',
      });
    }
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.scope(caller) },
      select: {
        status: true,
        clientId: true,
        startsAt: true,
        concludedAt: true,
        createdAt: true,
        chefProfileId: true,
        quote: { select: { allergies: true } },
        bookingMeals: {
          select: {
            portions: true,
            meal: { select: { ...DISH_ALLERGEN_SELECT, name: true } },
          },
        },
      },
    });
    if (!booking) throw notFound();
    if (['cancelled', 'completed', 'delivered'].includes(booking.status)) {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'This prestation is over: its dishes no longer change.',
      });
    }
    const client = await this.prisma.clientProfile.findUnique({
      where: { userId: booking.clientId },
      select: CLIENT_ALLERGY_SELECT,
    });
    const extra = booking.quote?.allergies ?? [];
    const dishes = booking.bookingMeals.map((row) => row.meal);
    const clashing = client ? conflicts(checkable(client, extra).codes, dishes) : [];
    const from = booking.bookingMeals.find((row) => row.meal.id === dto.from);
    if (!from || !clashing.some((c) => c.mealId === dto.from)) {
      throw invalid(
        'Only a dish in conflict with the client’s allergies is replaced here.',
      );
    }
    if (dishes.some((dish) => dish.id === dto.to)) {
      throw invalid('This dish is already on the menu.');
    }
    await this.assertMeals(booking.chefProfileId, [{ mealId: dto.to }]);
    // The new dish alone: another dish still in conflict is replaced in its own turn.
    await this.assertAllergies(booking.clientId, [dto.to], extra);

    // Allowed on a frozen menu (lot 1, R41): only the dish in conflict moves, and the
    // new one is pinned at once (lot 3, LF-0268).
    await this.prisma.$transaction(async (tx) => {
      await tx.bookingMeal.delete({
        where: { bookingId_mealId: { bookingId: id, mealId: dto.from } },
      });
      await tx.bookingMeal.create({
        data: { bookingId: id, mealId: dto.to, portions: from.portions },
      });
      await this.lists.pinRecipes(id, { db: tx });
    });
    this.logger.log({
      event: 'booking.allergy_meal_replaced',
      bookingId: id,
      chefProfileId: booking.chefProfileId,
      by: caller.role,
    });
    await this.refreshList(id, booking);
    // The batch cooker shops and cooks this menu: they hear of it at once (MajorD 06/12).
    const to = await this.prisma.meal.findUnique({
      where: { id: dto.to },
      select: { name: true },
    });
    await this.alerts
      .alert('chef', 'booking.meal_replaced', id, {
        by: caller.role === 'admin' ? 'admin' : 'client',
        mealFrom: from.meal.name,
        mealTo: to?.name,
      })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'booking.meal_alert_failed', bookingId: id },
          stackOf(error),
        ),
      );
    return this.view(caller, id);
  }

  /** Who is told of a cancellation: the side that did not do it, both for an admin. */
  private async alertCancelled(by: Caller['role'], id: string) {
    const recipients: ('client' | 'chef')[] =
      by === 'client' ? ['chef'] : by === 'chef' ? ['client'] : ['client', 'chef'];
    for (const recipient of recipients) {
      await this.alerts
        .alert(recipient, 'booking.cancelled', id, { by })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'booking.cancel_alert_failed', bookingId: id, recipient },
            stackOf(error),
          ),
        );
    }
  }

  /**
   * Recettes lot 4 (LF-0283): after a change of dishes the shopping list is
   * recomputed, and sent again to a client who already had one, who is told.
   * Best-effort: the menu is written, a list that failed is rebuilt on next use.
   */
  /**
   * Once delivered, the batch cooker is asked to keep or drop the express dishes
   * written for the custom request of this prestation (decision of 15/11). In the
   * application only. Best-effort: the delivery stands either way.
   */
  private async askExpressDecision(id: string) {
    try {
      const pending = await this.prisma.bookingMeal.count({
        where: {
          bookingId: id,
          meal: { expressQuoteId: { not: null }, expressDecision: null },
        },
      });
      if (pending === 0) return;
      const chef = await this.prisma.booking.findUnique({
        where: { id },
        select: { chefProfile: { select: { userId: true } } },
      });
      if (!chef?.chefProfile) return;
      await this.notifications.notify(chef.chefProfile.userId, 'express_dish.decide', {
        type: 'booking',
        id,
      });
    } catch (error) {
      this.logger.error(
        { event: 'booking.express_decision_not_asked', bookingId: id },
        stackOf(error),
      );
    }
  }

  private async refreshList(
    id: string,
    booking: {
      clientId: string;
      startsAt: Date;
      concludedAt: Date | null;
      createdAt: Date;
    },
  ) {
    try {
      const version = await this.lists.refreshAfterMenuChange(
        id,
        shoppingDeadline(booking),
      );
      if (version === null) return;
      this.logger.log({
        event: 'shopping_list.resent_after_menu_change',
        bookingId: id,
        version,
      });
      await this.notifications.notify(booking.clientId, 'shopping_list.updated', {
        type: 'booking',
        id,
      });
      await this.lists.announce(id, [booking.clientId]);
    } catch (error) {
      this.logger.error(
        { event: 'booking.shopping_list_not_rebuilt', bookingId: id },
        stackOf(error),
      );
    }
  }

  /**
   * CGV V1 5.1: the method must be one this batch cooker takes, and the card payable
   * with them, since every request saves one (7.2). The advance also needs the client
   * enrolled with this cook at URSSAF, a link under review being enough.
   */
  private async assertPaymentMethod(
    chefProfileId: string,
    clientId: string,
    method: ChosenMethod,
  ) {
    const chef = await this.prisma.chefProfile.findUniqueOrThrow({
      where: { id: chefProfileId },
      select: OFFERED_METHODS_SELECT,
    });
    const urssafMode = this.config.get<string>('urssaf.gateway', 'disabled');
    const offered = offeredMethods(chef, urssafMode);
    const link =
      method === 'avance_immediate'
        ? await this.prisma.urssafLink.findUnique({
            where: { clientId_chefProfileId: { clientId, chefProfileId } },
            select: { status: true },
          })
        : null;
    const dossierMissing =
      method === 'avance_immediate' &&
      urssafMode === 'manual' &&
      link?.status !== 'active' &&
      (await this.prisma.urssafClientDossier.count({ where: { userId: clientId } })) ===
        0;
    const problem = methodProblem(
      method,
      offered,
      (link?.status as 'pending' | 'active' | 'refused' | undefined) ?? null,
      dossierMissing,
    );
    if (problem) {
      this.logger.warn({
        event: 'booking.method_refused',
        chefProfileId,
        method,
        problem,
      });
      throw new UnprocessableEntityException({
        code: problem,
        message: METHOD_PROBLEM_MESSAGES[problem],
      });
    }
  }

  // ── The 72 h hold ─────────────────────────────────────────────────────────

  /**
   * An unpaid `pending` booking holds the batch cooker's slot 72 h. At 48 h both
   * sides are reminded, once; at 72 h it is cancelled and the slot freed. Safe on
   * several replicas: the reminder is claimed through `holdReminderSentAt`, the
   * cancellation only touches a booking still unpaid and `pending`.
   */
  @Cron(CronExpression.EVERY_HOUR, { name: 'bookings-unpaid-hold' })
  @SentryCron('bookings-unpaid-hold', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async expireUnpaid(
    now: Date = new Date(),
  ): Promise<{ reminded: number; expired: number }> {
    const started = Date.now();
    try {
      const expireBefore = new Date(now.getTime() - HOLD_MS);
      const due = await this.prisma.booking.findMany({
        where: {
          ...UNPAID_HOLD,
          holdReminderSentAt: null,
          createdAt: { lte: new Date(now.getTime() - REMIND_AFTER_MS), gt: expireBefore },
        },
        select: {
          id: true,
          reference: true,
          startsAt: true,
          createdAt: true,
          amountTtc: true,
          priceCents: true,
          client: { select: { email: true, fullName: true } },
          chefProfile: {
            select: {
              displayName: true,
              user: { select: { email: true, fullName: true } },
            },
          },
        },
      });
      let reminded = 0;
      for (const booking of due) {
        const claimed = await this.prisma.booking.updateMany({
          where: { id: booking.id, holdReminderSentAt: null },
          data: { holdReminderSentAt: now },
        });
        if (claimed.count !== 1) continue;
        reminded += 1;
        this.logger.log({ event: 'booking.hold_reminded', bookingId: booking.id });
        await this.mailer.holdReminder({
          reference: booking.reference,
          startsAt: booking.startsAt,
          freedAt: new Date(booking.createdAt.getTime() + HOLD_MS),
          amountTtcCents: booking.amountTtc ?? booking.priceCents,
          client: booking.client,
          chef: {
            ...booking.chefProfile.user,
            displayName: booking.chefProfile.displayName,
          },
        });
      }

      const stale = await this.prisma.booking.findMany({
        where: { ...UNPAID_HOLD, createdAt: { lte: expireBefore } },
        select: { id: true },
      });
      let expired = 0;
      for (const { id } of stale) {
        const done = await this.prisma.booking.updateMany({
          where: { id, ...UNPAID_HOLD },
          data: { status: 'cancelled' },
        });
        if (done.count !== 1) continue;
        expired += 1;
        this.logger.log({ event: 'booking.expired', bookingId: id });
        await this.audit.record({
          actorType: 'system',
          action: 'booking.expired',
          subjectType: 'booking',
          subjectId: id,
          metadata: { reason: 'unpaid 72 h after booking' },
        });
      }

      const proposals = await this.expireProposals(now);

      this.logger.log({
        event: 'job.unpaid_holds',
        reminded,
        expired,
        proposals,
        ms: Date.now() - started,
      });
      return { reminded, expired };
    } catch (error) {
      this.logger.error({ event: 'job.unpaid_holds_failed' }, stackOf(error));
      return { reminded: 0, expired: 0 };
    }
  }

  /**
   * The client ticks the booking boxes on a `pending` booking: one a batch cooker or
   * an admin made for them, or one whose time or shopping changed since. Boxes
   * already ticked stay as they were; every box still needed must be ticked now.
   */
  async consent(clerkUserId: string, id: string, dto: ContractConsentsDto) {
    const caller = await this.caller('client', clerkUserId);
    const now = new Date();
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.scope(caller) },
      select: {
        status: true,
        startsAt: true,
        createdAt: true,
        shoppingByClient: true,
        contractVersion: true,
        cgvAcceptedAt: true,
        deboursMandateAcceptedAt: true,
        earlyExecutionRequestedAt: true,
        serviceOffer: { select: { shoppingIncluded: true } },
      },
    });
    if (!booking) throw notFound();
    if (booking.status !== 'pending') {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'Only a pending booking takes the booking boxes.',
      });
    }

    const consents = mergeConsents(booking, acceptedConsents(dto, now));
    const missing = contractGaps(consents, {
      chefShops: chefShops(booking.serviceOffer, booking),
      startsAt: booking.startsAt,
      latestConclusion: new Date(
        Math.max(now.getTime(), booking.createdAt.getTime() + HOLD_MS),
      ),
      bookedAt: booking.createdAt,
    });
    if (missing.length) throw contractConsentRequired(missing, 'booking');

    await this.prisma.booking
      .update({
        where: { id, status: 'pending' },
        data: {
          ...consents,
          ...mandateProof(
            !booking.deboursMandateAcceptedAt &&
              consents.deboursMandateAcceptedAt !== null,
            currentRequest(),
          ),
        },
      })
      .catch(changedMeanwhile);
    if (consents.contractVersion) await this.recordConsents(caller.userId, id, consents);
    return this.view(caller, id);
  }

  // ── A batch cooker's proposal (MajorD, 15/12) ────────────────────────────

  /**
   * The client accepts a proposal: the booking is `confirmed` and paid after the
   * session, like an accepted offer. The booking boxes it needs are ticked here,
   * in the same call; the contract is concluded now.
   */
  async acceptProposal(clerkUserId: string, id: string, dto: ContractConsentsDto) {
    const caller = await this.caller('client', clerkUserId);
    const now = new Date();
    const booking = await this.openProposal(caller, id, now);

    const consents = mergeConsents(booking, acceptedConsents(dto, now));
    const missing = contractGaps(consents, {
      chefShops: chefShops(booking.serviceOffer, booking),
      startsAt: booking.startsAt,
      latestConclusion: now,
      bookedAt: booking.createdAt,
    });
    if (missing.length) throw contractConsentRequired(missing, 'booking');

    await this.prisma
      .$transaction(async (tx) => {
        await tx.booking.update({
          where: { id, status: 'pending', proposalAcceptedAt: null },
          data: {
            ...consents,
            ...mandateProof(
              !booking.deboursMandateAcceptedAt &&
                consents.deboursMandateAcceptedAt !== null,
              currentRequest(),
            ),
            status: 'confirmed',
            proposalAcceptedAt: now,
            concludedAt: now,
          },
        });
        await passMemosOn(tx, caller.userId, id);
      })
      .catch(changedMeanwhile);
    if (consents.contractVersion) await this.recordConsents(caller.userId, id, consents);
    await this.audit.record({
      actorType: 'client',
      actorUserId: caller.userId,
      action: 'booking.proposal_accepted',
      subjectType: 'booking',
      subjectId: id,
    });
    await this.tellChef(booking.chefProfile.userId, 'booking.proposal_accepted', id);
    return this.view(caller, id);
  }

  /** The client turns a proposal down: the booking is cancelled, the slot freed. */
  async declineProposal(clerkUserId: string, id: string) {
    const caller = await this.caller('client', clerkUserId);
    const booking = await this.openProposal(caller, id, new Date());
    await this.prisma.booking
      .update({
        where: { id, status: 'pending', proposalAcceptedAt: null },
        data: { status: 'cancelled' },
      })
      .catch(changedMeanwhile);
    await this.audit.record({
      actorType: 'client',
      actorUserId: caller.userId,
      action: 'booking.proposal_declined',
      subjectType: 'booking',
      subjectId: id,
    });
    await this.tellChef(booking.chefProfile.userId, 'booking.proposal_declined', id);
    return this.view(caller, id);
  }

  /** A proposal of the caller's that still waits for an answer, else the reason why not. */
  private async openProposal(caller: Caller, id: string, now: Date) {
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.scope(caller) },
      select: {
        status: true,
        startsAt: true,
        createdAt: true,
        shoppingByClient: true,
        contractVersion: true,
        cgvAcceptedAt: true,
        deboursMandateAcceptedAt: true,
        earlyExecutionRequestedAt: true,
        proposalAcceptBy: true,
        proposalAcceptedAt: true,
        serviceOffer: { select: { shoppingIncluded: true } },
        chefProfile: { select: { userId: true } },
      },
    });
    if (!booking) throw notFound();
    if (
      !booking.proposalAcceptBy ||
      booking.proposalAcceptedAt ||
      booking.status !== 'pending'
    ) {
      throw new ConflictException({
        code: 'NOT_A_PROPOSAL',
        message: 'This booking does not wait for an answer.',
      });
    }
    if (booking.proposalAcceptBy.getTime() <= now.getTime()) {
      throw new ConflictException({
        code: 'PROPOSAL_EXPIRED',
        message: 'The time to answer this proposal has passed.',
      });
    }
    return booking;
  }

  /** In-app only, best-effort: the answer is recorded whatever happens here. */
  private async tellChef(userId: string, type: string, bookingId: string) {
    try {
      await this.notifications.notify(userId, type, { type: 'booking', id: bookingId });
    } catch (error) {
      this.logger.error(
        { event: 'booking.proposal_notice_failed', bookingId },
        stackOf(error),
      );
    }
  }

  /**
   * Proposals nobody answered in time fall: cancelled, slot freed, the batch cooker
   * told. Hourly with the unpaid holds; safe on several replicas (the update is the claim).
   */
  async expireProposals(now: Date = new Date()): Promise<number> {
    const stale = await this.prisma.booking.findMany({
      where: {
        status: 'pending',
        proposalAcceptedAt: null,
        proposalAcceptBy: { lte: now },
      },
      select: { id: true, chefProfile: { select: { userId: true } } },
    });
    let expired = 0;
    for (const booking of stale) {
      const done = await this.prisma.booking.updateMany({
        where: { id: booking.id, status: 'pending', proposalAcceptedAt: null },
        data: { status: 'cancelled' },
      });
      if (done.count !== 1) continue;
      expired += 1;
      await this.audit.record({
        actorType: 'system',
        action: 'booking.proposal_expired',
        subjectType: 'booking',
        subjectId: booking.id,
      });
      await this.tellChef(
        booking.chefProfile.userId,
        'booking.proposal_expired',
        booking.id,
      );
    }
    return expired;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** The proof of the boxes ticked: who, when, under which version and texts. */
  private async recordConsents(
    userId: string,
    bookingId: string,
    consents: ContractState,
  ) {
    this.logger.log({
      event: 'booking.consents_recorded',
      bookingId,
      version: consents.contractVersion,
      cgv: Boolean(consents.cgvAcceptedAt),
      deboursMandate: Boolean(consents.deboursMandateAcceptedAt),
      earlyExecution: Boolean(consents.earlyExecutionRequestedAt),
    });
    await this.audit.record({
      actorType: 'client',
      actorUserId: userId,
      action: 'booking.consents',
      subjectType: 'booking',
      subjectId: bookingId,
      metadata: consentsAuditMetadata(consents),
    });
  }

  private async caller(role: Audience, clerkUserId: string): Promise<Caller> {
    if (role === 'chef') {
      return { role, ...(await this.users.chefIdentity(clerkUserId)) };
    }
    const user =
      role === 'admin'
        ? await this.users.findByClerkId(clerkUserId)
        : await this.users.ensurePersistedFromClerk(clerkUserId);
    if (!user) throw new NotFoundException('Account not found.');
    return { role, userId: user.id };
  }

  /** The audience's filter, spread last into every `where`. */
  private scope(caller: Caller): Prisma.BookingWhereInput {
    if (caller.role === 'client') return { clientId: caller.userId };
    if (caller.role === 'chef') return { chefProfileId: caller.chefProfileId };
    return {};
  }

  private async view(caller: Caller, id: string) {
    const [booking, rates] = await Promise.all([
      this.prisma.booking.findFirst({
        where: { id, ...this.scope(caller) },
        include: BOOKING_DETAIL_INCLUDE,
      }),
      this.rates(caller.role),
    ]);
    if (!booking) throw notFound();
    return toBookingDetail(booking, caller.role, rates);
  }

  /** The rate a booking's next payment would be charged, for the net shown. */
  private async rates(role: Audience): Promise<EarningsRates | null> {
    if (role === 'client') return null;
    return {
      saleVatRateBps: saleVatRateBps(this.config),
      rateBps: await rateInForce(
        this.prisma,
        this.config.get<number>('payments.commissionRateBps', 1500),
      ),
      vatRateBps: this.config.get<number>('payments.commissionVatRateBps', 2000),
    };
  }

  private async assertMove(
    caller: Caller,
    booking: {
      id: string;
      status: BookingStatus;
      startsAt: Date;
      endsAt: Date;
      shoppingByClient: boolean;
    },
    to: BookingStatus,
    now: Date,
  ) {
    if (!canTransition(caller.role, booking.status, to)) {
      throw new ConflictException({
        code: 'INVALID_TRANSITION',
        message: `A ${booking.status} booking cannot become ${to} that way.`,
      });
    }
    if (caller.role === 'admin') return;
    // Nothing to shop for: the step would tell the client their own shopping is under way.
    if (to === 'shopping' && booking.shoppingByClient) throw shoppingIsTheClients();
    // The day has come and gone (MajorD 06/12): no shopping once the session has
    // started, no arrival once it is over. The batch cooker reports what happened.
    if (
      (to === 'shopping' && now.getTime() >= booking.startsAt.getTime()) ||
      (to === 'cooking' && now.getTime() >= booking.endsAt.getTime())
    ) {
      throw new ConflictException({
        code: 'SESSION_DATE_PASSED',
        message:
          'The date of this prestation has passed: report what happened to Lab’s Food.',
      });
    }

    if (to === 'cancelled') {
      if (booking.status === 'confirmed' && booking.startsAt.getTime() <= now.getTime()) {
        throw new ConflictException({
          code: 'BOOKING_STARTED',
          message: 'This prestation has started: ask Lab’s Food to cancel it.',
        });
      }
      const paid = await this.prisma.payment.count({
        where: { bookingId: booking.id, ...MONEY_IN },
      });
      if (paid > 0) {
        // ponytail: no refund flow; an admin cancels and refunds by hand in Stripe
        // (see payments.service.ts). Build both when refunds are more than rare.
        throw new ConflictException({
          code: 'BOOKING_PAID',
          message:
            'A payment was made or is on its way: Lab’s Food cancels this booking.',
        });
      }
    }
    if (
      to === 'cooking' &&
      now.getTime() < booking.startsAt.getTime() - ARRIVAL_WINDOW_MS
    ) {
      throw new ConflictException({
        code: 'TOO_EARLY',
        message: 'The arrival can be recorded from 2 hours before the start.',
      });
    }
  }

  /** A batch cooker books for a client they already know: a booking or a thread. */
  private async assertClient(clientId: string, chefProfileId: string | null) {
    const clientNotFound = () =>
      new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: 'Client not found.' });
    const client = await this.prisma.user.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true },
    });
    if (!client) throw clientNotFound();
    if (!chefProfileId) return;
    const [bookings, threads] = await Promise.all([
      this.prisma.booking.count({
        where: { clientId, chefProfileId, status: { not: 'cancelled' } },
      }),
      this.prisma.conversation.count({ where: { clientId, chefProfileId } }),
    ]);
    if (!bookings && !threads) throw clientNotFound();
  }

  /**
   * Recettes lot 1: no menu until the client declared their allergies. A dish whose
   * allergens are not verified, or that holds one of the client's, is refused until
   * the client accepts it (`fresh`, decision of 29/11) or already did (`kept`). For
   * every caller, admins included: it is the client's health, not a permission.
   * Answers when each alerted dish was accepted.
   */
  private async assertAllergies(
    clientId: string,
    mealIds: string[],
    extra: string[],
    accepted: {
      fresh?: string[];
      kept?: {
        mealId: string;
        allergyAckAt: Date | null;
        allergensSnapshot: string[];
      }[];
      now?: Date;
    } = {},
  ): Promise<Map<string, Date>> {
    const [client, rows] = await Promise.all([
      this.prisma.clientProfile.findUnique({
        where: { userId: clientId },
        select: CLIENT_ALLERGY_SELECT,
      }),
      this.prisma.meal.findMany({
        where: { id: { in: mealIds } },
        select: DISH_ALLERGEN_SELECT,
      }),
    ]);
    const now = accepted.now ?? new Date();
    const kept = new Map(accepted.kept?.map((line) => [line.mealId, line]));
    const dishes = rows.map((dish) => {
      const line = kept.get(dish.id);
      if (accepted.fresh?.includes(dish.id)) {
        return { ...dish, ack: { at: now, allergens: dish.allergens } };
      }
      return line?.allergyAckAt ? bookedDish({ ...line, meal: dish }) : dish;
    });
    const refusal = menuRefusal(client, dishes, extra);
    if (refusal) throw refusal;
    const alerted = new Set(client ? alertedDishes(client, dishes, extra) : []);
    return new Map(
      dishes.flatMap((dish): [string, Date][] =>
        'ack' in dish && dish.ack && alerted.has(dish.id) ? [[dish.id, dish.ack.at]] : [],
      ),
    );
  }

  /** The proof that the client was warned. Never the dish nor the allergen: health data. */
  private recordAllergyAck(userId: string, bookingId: string) {
    return this.audit.record({
      actorType: 'client',
      actorUserId: userId,
      action: 'booking.allergy_acknowledged',
      subjectType: 'booking',
      subjectId: bookingId,
    });
  }

  /**
   * Portions for a dish booked without any (Recettes §9.1, BLK-27): the client's
   * household, a child as half a portion. Read only when a dish needs it.
   */
  /**
   * Where the session happens: the address given, or else the client's own. A batch
   * cooker booking for a known client no longer types it (2026-11-19).
   */
  private async bookingAddress(
    clientId: string,
    dto: Pick<NewBookingDto, 'addressLine' | 'addressCity' | 'addressPostalCode'>,
  ) {
    if (dto.addressLine || dto.addressCity || dto.addressPostalCode) {
      return {
        addressLine: dto.addressLine ?? null,
        addressCity: dto.addressCity ?? null,
        addressPostalCode: dto.addressPostalCode ?? null,
      };
    }
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: { addressStreet: true, addressCity: true, addressPostalCode: true },
    });
    return {
      addressLine: profile?.addressStreet ?? null,
      addressCity: profile?.addressCity ?? null,
      addressPostalCode: profile?.addressPostalCode ?? null,
    };
  }

  private async householdPortions(clientId: string, meals: BookingMealDto[]) {
    if (meals.every((meal) => meal.portions != null)) return DEFAULT_PORTIONS;
    const household = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: { householdAdults: true, householdKids: true },
    });
    return household
      ? householdPortions(household.householdAdults, household.householdKids)
      : DEFAULT_PORTIONS;
  }

  /** The batch cooker's published dishes, or Lab's Food's own. */
  private async assertMeals(chefProfileId: string, meals: BookingMealDto[]) {
    const found = await this.prisma.meal.count({
      where: {
        id: { in: meals.map((meal) => meal.mealId) },
        status: MealStatus.published,
        OR: [{ chefProfileId }, { chefProfileId: null, offeredToChefProfileId: null }],
      },
    });
    if (found !== meals.length) {
      throw invalid(
        'Each dish must be a published dish of this batch cooker or of Lab’s Food.',
        'MEAL_UNAVAILABLE',
      );
    }
  }

  /**
   * `LF-<year>-NNNN`, the next number of the year. Custom requests number theirs
   * `LF-SM-…` and are not counted.
   *
   * ponytail: count + 1, retried on a collision. Switch to a per-year sequence if
   * bookings ever contend for numbers.
   */
  private async withReference<T>(at: Date, create: (reference: string) => Promise<T>) {
    const prefix = `LF-${parisToday(at).getUTCFullYear()}-`;
    for (let attempt = 0; ; attempt += 1) {
      const taken = await this.prisma.booking.count({
        where: { reference: { startsWith: prefix } },
      });
      try {
        return await create(`${prefix}${String(taken + 1 + attempt).padStart(4, '0')}`);
      } catch (error) {
        if (attempt >= 4 || !isUniqueViolation(error)) throw error;
      }
    }
  }
}

/** The console's search: reference, client name or email, batch cooker's name, town. */
export function bookingSearchWhere(q: string): Prisma.BookingWhereInput {
  const contains = { contains: q.trim(), mode: 'insensitive' as const };
  return {
    OR: [
      { reference: contains },
      { addressCity: contains },
      { client: { fullName: contains } },
      { client: { email: contains } },
      { chefProfile: { displayName: contains } },
    ],
  };
}
