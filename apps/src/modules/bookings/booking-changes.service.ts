import {
  ConflictException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { BookingStatus } from '../../generated/prisma/client';
import { CARD_ONLY_OUTSIDE_FRANCE } from '../../common/commune.rules';
import { cardOnlyForClient } from '../users/french-tax-resident';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import {
  menuFrozen,
  shoppingByClient as shoppingIsTheClients,
} from '../dishes/domain/content.errors';
import { BookingCodesService } from '../codes/booking-codes.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { AlertContext, BookingAlertsService } from './booking-alerts.service';
import { BookingCancellationsService } from './booking-cancellations.service';
import { Audience } from './bookings.views';
import { ARRIVAL_WINDOW_MS, canTransition, GOING_AHEAD } from './domain/booking-status';
import { frozenSince, isMenuFrozen } from './domain/menu-freeze.rules';
import { overlapOrChangedMeanwhile } from './domain/booking-overlap';
import { clearHandSetDates, moveEffects } from './domain/move-effects';
import { RESCHEDULE_NOTICE_MS } from './domain/reschedule.rules';
import {
  coveredPortions,
  OFFER_SUPPLEMENTS_SELECT,
  offerRules,
  reprice,
  shoppingFee,
  supplementRulesInForce,
  supplementsFor,
} from './domain/pricing';
import { AdminUpdateBookingDto, BookingMealDto } from './dto/bookings.dto';
import { BookingAccessService } from './booking-access.service';
import { BookingMenuService } from './booking-menu.service';
import {
  DEFAULT_PORTIONS,
  Caller,
  MONEY_IN,
  notFound,
  invalid,
  assertMealCount,
  schedule,
} from './bookings.shared';

/** The names of the fields a PATCH sent, for the log and the audit; never their values. */
const changedKeys = (dto: object) =>
  Object.entries(dto)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
/**
 * Changes to an existing booking (PATCH): status, move, dishes, supplements, notes.
 */
@Injectable()
export class BookingChangesService {
  private readonly logger = new Logger(BookingChangesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lists: ShoppingListsService,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
    private readonly geo: GeoService,
    private readonly notifications: NotificationsService,
    private readonly alerts: BookingAlertsService,
    private readonly cancellations: BookingCancellationsService,
    private readonly bookingCodes: BookingCodesService,
    private readonly access: BookingAccessService,
    private readonly menu: BookingMenuService,
  ) {}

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
    const caller = await this.access.caller(role, clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.access.scope(caller) },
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
    // An admin confirming a pending booking by hand answers in the batch cooker's place:
    // without these dates the request would still wait for them on every screen, and the
    // price would never be charged after the session.
    const confirmedByTeam =
      admin &&
      moving &&
      booking.status === 'pending' &&
      (status === 'completed' || GOING_AHEAD.includes(status));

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
      await this.menu.assertMeals(booking.chefProfileId, meals);
      acks = await this.menu.assertAllergies(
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
        (await this.menu.householdPortions(booking.clientId, meals));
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
            ...(confirmedByTeam && {
              concludedAt: booking.concludedAt ?? now,
              ...(booking.paymentMethod && { acceptedAt: booking.acceptedAt ?? now }),
            }),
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
    if (confirmedByTeam && booking.paymentMethod) {
      await this.notifications
        .notify(booking.clientId, 'booking.accepted', { type: 'booking', id })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'booking.accepted_not_notified', bookingId: id },
            stackOf(error),
          ),
        );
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
    if (moving && status === 'delivered') await this.menu.askExpressDecision(id);
    if (meals) await this.menu.refreshList(id, booking);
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
    if ([...acks.values()].includes(now))
      await this.menu.recordAllergyAck(caller.userId, id);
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
    return this.access.view(caller, id);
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

  /** Who is told of a cancellation: the side that did not do it, both for an admin. */
  async alertCancelled(by: Caller['role'], id: string, context: AlertContext = { by }) {
    const recipients: ('client' | 'chef')[] =
      by === 'client' ? ['chef'] : by === 'chef' ? ['client'] : ['client', 'chef'];
    for (const recipient of recipients) {
      await this.alerts
        .alert(recipient, 'booking.cancelled', id, context)
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'booking.cancel_alert_failed', bookingId: id, recipient },
            stackOf(error),
          ),
        );
    }
  }
}
