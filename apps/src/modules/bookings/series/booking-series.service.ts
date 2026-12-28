import { ConflictException, Injectable, Logger } from '@nestjs/common';

import { AuditService } from '../../../common/audit/audit.service';
import { DAY_MS, parisToday, ymd } from '../../../common/paris-time';
import { MealStatus, Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AvailabilityService } from '../../calendar/availability.service';
import { suggestMenu } from '../../meal-plans/menu-suggestion';
import { planDishView } from '../../meal-plans/meal-plans.views';
import {
  type BookingSeriesRules,
  bookingSeriesInForce,
} from '../../platform-settings/booking-series';
import { UsersService } from '../../users/users.service';
import { BookingRequestsService } from '../booking-requests.service';
import { BookingsService } from '../bookings.service';
import type { CreatedBooking } from '../bookings.shared';
import type { Audience } from '../bookings.views';
import { overlapAs } from '../domain/booking-overlap';
import {
  confirmBy,
  daysToHold,
  isPaused,
  moveProblem,
  type SeriesActor,
  seriesStart,
} from '../domain/series.rules';
import type { NewBookingDto } from '../dto/bookings.dto';
import type { ConfirmSeriesDateDto, SeriesPreviewQueryDto } from './dto/series.dto';
import { SeriesNotifier } from './series-notifier.service';
import {
  seriesDateClosed,
  seriesDateNotFound,
  seriesDisabled,
  seriesNotFound,
  seriesRefused,
  seriesUnpaid,
} from './series.errors';
import { seriesInclude, type SeriesRow, toSeriesView } from './series.views';

/** Dishes proposed when the offer leaves their number open. */
const DEFAULT_DISHES = 4;
/** The longest pause: past it, stopping and starting again is clearer. */
const MAX_PAUSE_DAYS = 183;
/** A session is late only once the charge after it (and a CESU's 48 h) had its time. */
const UNPAID_AFTER_MS = 2 * DAY_MS;

/** What the next session takes over from the one before. */
const PREVIOUS_SELECT = {
  id: true,
  persons: true,
  extraMeals: true,
  notes: true,
  shoppingByClient: true,
  paymentMethod: true,
  addressLine: true,
  addressCity: true,
  addressPostalCode: true,
  stripeCustomerId: true,
  stripePaymentMethodId: true,
  cardBrand: true,
  cardLast4: true,
  bookingMeals: {
    orderBy: { mealId: 'asc' },
    select: {
      mealId: true,
      portions: true,
      meal: {
        select: {
          name: true,
          description: true,
          imageUrl: true,
          status: true,
          chefProfileId: true,
        },
      },
    },
  },
} as const satisfies Prisma.BookingSelect;
type Previous = Prisma.BookingGetPayload<{ select: typeof PREVIOUS_SELECT }>;

/** What `plan` reads of a series, saved or about to be. */
interface SlotOwner {
  chefProfileId: string;
  startsOn: Date;
  startMinute: number;
  everyWeeks: number;
  pausedUntil: Date | null;
}

interface PlannedDate {
  plannedOn: Date;
  startsAt: Date;
  endsAt: Date;
  free: boolean;
}

/**
 * « Sessions régulières » (MajorD, 27/12/2026): the same slot kept every 1, 2 or 4 weeks.
 * The client confirms each session, with its own boxes, and the batch cooker accepts each
 * one: from there on it is a booking like any other. Holding a slot books nothing.
 *
 * The rules are `domain/series.rules.ts`; what happens with time is `SeriesCron`.
 */
@Injectable()
export class BookingSeriesService {
  private readonly logger = new Logger(BookingSeriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly availability: AvailabilityService,
    private readonly bookings: BookingsService,
    private readonly requests: BookingRequestsService,
    private readonly notifier: SeriesNotifier,
    private readonly audit: AuditService,
  ) {}

  // ── Starting ──────────────────────────────────────────────────────────────

  /** The dates a series would hold after a first session at `startsAt`. */
  async preview(query: SeriesPreviewQueryDto, now = new Date()) {
    const rules = await bookingSeriesInForce(this.prisma);
    const offer = await this.offer(query.serviceOfferId);
    const dates = offer
      ? await this.plan(
          this.rhythm(offer.chefProfileId, query),
          offer.durationMinutes,
          rules,
          now,
        )
      : [];
    return {
      enabled: rules.enabled,
      ...delaysOf(rules),
      dates: dates.map((date) => ({
        plannedOn: ymd(date.plannedOn),
        startsAt: date.startsAt,
        endsAt: date.endsAt,
        available: date.free,
      })),
    };
  }

  /** `POST /me/bookings` with `repeat`: the first session, and the slots after it. */
  async start(clerkUserId: string, dto: NewBookingDto, now = new Date()) {
    const { everyWeeks, moved = [] } = dto.repeat!;
    const rules = await bookingSeriesInForce(this.prisma);
    if (!rules.enabled) throw seriesDisabled();
    if (!dto.paymentMethod) {
      throw seriesRefused(
        'SERIES_NEEDS_PAYMENT_METHOD',
        'A series starts with a booking request: send a `paymentMethod`.',
      );
    }
    const offer = await this.offer(dto.serviceOfferId);
    // No offer: `create` answers it, with every other refusal of a booking.
    const dates = offer
      ? await this.plan(
          this.rhythm(offer.chefProfileId, { startsAt: dto.startsAt, everyWeeks }),
          offer.durationMinutes,
          rules,
          now,
          new Map(moved.map((date) => [date.plannedOn, date.startsAt])),
        )
      : [];
    return this.bookings.create('client', clerkUserId, dto, {
      onCreated: async (tx, created) => {
        const { startsOn, startMinute } = this.rhythm(created.chefProfileId, {
          startsAt: created.startsAt,
          everyWeeks,
        });
        const series = await tx.bookingSeries.create({
          data: {
            clientId: created.clientId,
            chefProfileId: created.chefProfileId,
            serviceOfferId: created.serviceOfferId,
            everyWeeks,
            startsOn,
            startMinute,
            dates: {
              create: {
                chefProfileId: created.chefProfileId,
                plannedOn: startsOn,
                startsAt: created.startsAt,
                endsAt: created.endsAt,
                status: 'confirmed',
                bookingId: created.id,
              },
            },
          },
          select: { id: true },
        });
        await this.hold(tx, series.id, created.chefProfileId, dates);
        this.logger.log({
          event: 'series.started',
          seriesId: series.id,
          bookingId: created.id,
          everyWeeks,
          held: dates.filter((date) => date.free).length,
        });
      },
    });
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /** `GET /me/booking-series`: the running series, with what a screen says of the delays. */
  async mine(clerkUserId: string, now = new Date()) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const rules = await bookingSeriesInForce(this.prisma);
    return {
      enabled: rules.enabled,
      ...delaysOf(rules),
      data: await this.views({ clientId, endedAt: null }, 'client', rules, now),
    };
  }

  async forChef(clerkUserId: string, id: string, now = new Date()) {
    const { chefProfileId } = await this.users.chefIdentity(clerkUserId);
    const rules = await bookingSeriesInForce(this.prisma);
    const [view] = await this.views({ id, chefProfileId }, 'chef', rules, now);
    if (!view) throw seriesNotFound();
    return view;
  }

  /** The console's client page: the running series, by the account's id. */
  async ofClient(clientId: string, now = new Date()) {
    const rules = await bookingSeriesInForce(this.prisma);
    return {
      data: await this.views({ clientId, endedAt: null }, 'admin', rules, now),
    };
  }

  /** What the confirmation screen shows: the previous session, and what no longer fits. */
  async dateDetail(clerkUserId: string, dateId: string, now = new Date()) {
    const { series, date, rules, state } = await this.openDate(clerkUserId, dateId, now);
    const previous = await this.previous(series.id);
    return {
      series: toSeriesView(series, 'client', rules, lastOf(previous), now),
      date: {
        id: date.id,
        plannedOn: ymd(date.plannedOn),
        startsAt: date.startsAt,
        endsAt: date.endsAt,
        state,
        confirmBy: confirmBy(date.startsAt, rules),
        proposedByChef: date.proposedByChefAt !== null,
      },
      previous: previous && {
        bookingId: previous.id,
        persons: previous.persons,
        extraMeals: previous.extraMeals,
        notes: previous.notes,
        shoppingByClient: previous.shoppingByClient,
        paymentMethod: previous.paymentMethod,
        addressLine: previous.addressLine,
        addressCity: previous.addressCity,
        addressPostalCode: previous.addressPostalCode,
        card: previous.stripePaymentMethodId
          ? { brand: previous.cardBrand, last4: previous.cardLast4 }
          : null,
        meals: previous.bookingMeals.map(({ mealId, portions, meal }) => ({
          mealId,
          portions,
          name: meal.name,
          description: meal.description,
          imageUrl: meal.imageUrl,
          /** False: no longer published, to replace before confirming. */
          available: canStillCook(meal, series.chefProfileId),
        })),
      },
    };
  }

  /** « Demander un menu à Artemis »: a proposal, written nowhere. */
  async suggest(
    clerkUserId: string,
    dateId: string,
    exclude: string[],
    now = new Date(),
  ) {
    const { series } = await this.openDate(clerkUserId, dateId, now);
    const previous = await this.previous(series.id);
    const picked = await suggestMenu(this.prisma, {
      clientId: series.clientId,
      chefProfileId: series.chefProfileId,
      chefName: series.chefProfile.displayName,
      count:
        series.serviceOffer.mealsIncluded ??
        (previous?.bookingMeals.length || DEFAULT_DISHES),
      exclude,
      now,
    });
    const before = new Set(previous?.bookingMeals.map((meal) => meal.mealId));
    return {
      meals: picked.map(({ dish, reason }) => ({
        ...planDishView(dish as Parameters<typeof planDishView>[0]),
        reason,
        /** Not in the previous session. */
        changed: !before.has(dish.id),
      })),
    };
  }

  // ── One date ──────────────────────────────────────────────────────────────

  /**
   * The client confirms a session: a booking request like any other, at today's price,
   * with its own boxes. What they leave out is taken from the session before, their card
   * included, so the request leaves at once.
   */
  async confirm(
    clerkUserId: string,
    dateId: string,
    { newCard, ...dto }: ConfirmSeriesDateDto,
    now = new Date(),
  ) {
    const { series, date } = await this.openDate(clerkUserId, dateId, now);
    if (date.status !== 'held') throw seriesDateClosed();
    await this.assertPaid(series.id, now);
    const previous = await this.previous(series.id);
    const booking = await this.bookings.create(
      'client',
      clerkUserId,
      {
        ...takenOver(previous),
        ...stripUndefined(dto),
        serviceOfferId: series.serviceOfferId,
        startsAt: date.startsAt,
      },
      {
        seriesDateId: date.id,
        onCreated: (tx, created) => this.claim(tx, date.id, created),
      },
    );
    this.logger.log({
      event: 'series.date_confirmed',
      seriesId: series.id,
      seriesDateId: date.id,
      bookingId: booking.id,
    });
    if (newCard || !previous?.stripeCustomerId || !previous.stripePaymentMethodId) {
      return booking;
    }
    await this.requests.sendWithCard(booking.id, {
      stripeCustomerId: previous.stripeCustomerId,
      stripePaymentMethodId: previous.stripePaymentMethodId,
      cardBrand: previous.cardBrand,
      cardLast4: previous.cardLast4,
    });
    return this.bookings.detailFor('client', clerkUserId, booking.id);
  }

  /** The client takes another time for this date only; the rhythm does not move. */
  async move(clerkUserId: string, dateId: string, startsAt: Date, now = new Date()) {
    const { series, date, rules } = await this.openDate(clerkUserId, dateId, now);
    await this.assertMovable(series, date, startsAt, rules, now);
    const { count } = await this.prisma.bookingSeriesDate
      .updateMany({
        where: { id: date.id, status: { in: ['held', 'unavailable', 'skipped'] } },
        data: {
          startsAt,
          endsAt: endOf(startsAt, series.serviceOffer.durationMinutes),
          status: 'held',
          proposedByChefAt: null,
        },
      })
      .catch(overlapAs('SLOT_UNAVAILABLE'));
    if (count !== 1) throw seriesDateClosed();
    this.logger.log({ event: 'series.date_moved', seriesDateId: date.id });
    return this.mine(clerkUserId, now);
  }

  /** « Passer cette date »: the slot is freed, the next ones stay. */
  async skip(clerkUserId: string, dateId: string, now = new Date()) {
    const { date } = await this.openDate(clerkUserId, dateId, now);
    const { count } = await this.prisma.bookingSeriesDate.updateMany({
      where: { id: date.id, status: { in: ['held', 'unavailable'] } },
      data: { status: 'skipped' },
    });
    if (count !== 1 && date.status !== 'skipped') throw seriesDateClosed();
    this.logger.log({ event: 'series.date_skipped', seriesDateId: date.id });
    return this.mine(clerkUserId, now);
  }

  /**
   * The batch cooker cannot make the session they were asked for and offers another date:
   * the request is closed, nothing is charged, and the new slot is held until the client
   * confirms it, with new boxes, or lets it go.
   */
  async proposeDate(
    clerkUserId: string,
    bookingId: string,
    startsAt: Date,
    now = new Date(),
  ) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const rules = await bookingSeriesInForce(this.prisma);
    const date = await this.prisma.bookingSeriesDate.findFirst({
      where: { bookingId, chefProfileId: chef.chefProfileId, series: { endedAt: null } },
      include: { series: { include: seriesInclude(now) }, booking: true },
    });
    if (!date?.booking) throw seriesDateNotFound();
    const { series, booking } = date;
    await this.assertMovable(series, date, startsAt, rules, now, booking.id);
    await this.prisma
      .$transaction(async (tx) => {
        const closed = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: 'pending',
            requestedAt: { not: null },
            acceptedAt: null,
            refusedAt: null,
          },
          data: {
            status: 'cancelled',
            refusedAt: now,
            refusalReason: 'Une autre date vous est proposée.',
          },
        });
        if (closed.count !== 1) {
          throw new ConflictException({
            code: 'NOT_A_REQUEST',
            message: 'This booking is not a request waiting for its batch cooker.',
          });
        }
        await tx.bookingSeriesDate.update({
          where: { id: date.id },
          data: {
            startsAt,
            endsAt: endOf(startsAt, series.serviceOffer.durationMinutes),
            status: 'held',
            bookingId: null,
            askedAt: now,
            remindedAt: null,
            proposedByChefAt: now,
          },
        });
      })
      .catch(overlapAs('SLOT_UNAVAILABLE'));
    await this.audit.record({
      actorType: 'chef',
      actorUserId: chef.userId,
      action: 'booking.other_date_proposed',
      subjectType: 'booking',
      subjectId: booking.id,
      metadata: { seriesId: series.id, startsAt: startsAt.toISOString() },
    });
    await this.notifier.dateProposed(
      series,
      { id: date.id, startsAt },
      booking.startsAt,
      confirmBy(startsAt, rules),
    );
    return this.bookings.detailFor('chef', clerkUserId, booking.id);
  }

  // ── The whole series ──────────────────────────────────────────────────────

  /** No slot is held before `until` (`YYYY-MM-DD`); what is confirmed stays. */
  async pause(actor: Actor, id: string, until: string, now = new Date()) {
    const day = new Date(`${until}T00:00:00.000Z`);
    const today = parisToday(now);
    if (
      Number.isNaN(day.getTime()) ||
      day <= today ||
      day.getTime() > today.getTime() + MAX_PAUSE_DAYS * DAY_MS
    ) {
      throw seriesRefused(
        'SERIES_PAUSE_INVALID',
        `The day of return is after today, ${MAX_PAUSE_DAYS} days ahead at most.`,
      );
    }
    const { series, userId } = await this.running(actor, id, now);
    await this.prisma.$transaction([
      this.prisma.bookingSeries.update({
        where: { id: series.id },
        data: { pausedUntil: day },
      }),
      // Deleted, not marked: they come back if the client returns sooner.
      this.prisma.bookingSeriesDate.deleteMany({
        where: {
          seriesId: series.id,
          status: { in: ['held', 'unavailable'] },
          plannedOn: { lt: day },
          startsAt: { gt: now },
        },
      }),
    ]);
    await this.record(actor.role, userId, 'booking_series.paused', series.id, { until });
    await this.notifier.pauseChanged(series, true);
    return this.view(actor.role, series.id, now);
  }

  async resume(actor: Actor, id: string, now = new Date()) {
    const { series, userId } = await this.running(actor, id, now);
    if (isPaused(series, now)) {
      await this.prisma.bookingSeries.update({
        where: { id: series.id },
        data: { pausedUntil: null },
      });
      await this.fill({ ...series, pausedUntil: null }, now);
      await this.record(actor.role, userId, 'booking_series.resumed', series.id);
      await this.notifier.pauseChanged(series, false);
    }
    return this.view(actor.role, series.id, now);
  }

  /** The held slots are freed at once, at no cost; what is confirmed stays. */
  async stop(actor: Actor, id: string, now = new Date()) {
    const { series, userId } = await this.running(actor, id, now);
    await this.end(series, actor.role, userId, now);
    return this.view(actor.role, series.id, now);
  }

  async end(series: SeriesRow, by: SeriesActor, userId: string | null, now: Date) {
    const ended = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.bookingSeries.updateMany({
        where: { id: series.id, endedAt: null },
        data: { endedAt: now, endedBy: by },
      });
      if (count !== 1) return false;
      await tx.bookingSeriesDate.updateMany({
        where: { seriesId: series.id, status: { in: ['held', 'unavailable'] } },
        data: { status: 'released' },
      });
      return true;
    });
    if (!ended) return;
    await this.record(by, userId, 'booking_series.ended', series.id);
    // Abandoned before the first card was saved: nobody ever heard of it.
    if (by !== 'system') await this.notifier.ended(series, by);
  }

  /**
   * Holds the dates still missing up to the horizon. Nothing when the offer or the batch
   * cooker is no longer there: the series waits for them.
   */
  async fill(series: SeriesRow, now: Date): Promise<number> {
    if (series.endedAt || series.client.deletedAt || !offerStands(series)) return 0;
    const rules = await bookingSeriesInForce(this.prisma);
    const known = await this.prisma.bookingSeriesDate.findMany({
      where: {
        seriesId: series.id,
        plannedOn: { in: daysToHold(series, rules, now) },
      },
      select: { plannedOn: true },
    });
    const missing = await this.plan(
      series,
      series.serviceOffer.durationMinutes,
      rules,
      now,
      new Map(),
      new Set(known.map((date) => ymd(date.plannedOn))),
    );
    if (missing.length) {
      await this.hold(this.prisma, series.id, series.chefProfileId, missing);
    }
    return missing.length;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private rhythm(
    chefProfileId: string,
    first: { startsAt: Date; everyWeeks: number },
  ): SlotOwner {
    const startsOn = parisToday(first.startsAt);
    const midnight = seriesStart({ startsOn, startMinute: 0, everyWeeks: 1 }, startsOn);
    return {
      chefProfileId,
      startsOn,
      startMinute: Math.round((first.startsAt.getTime() - midnight.getTime()) / 60_000),
      everyWeeks: first.everyWeeks,
      pausedUntil: null,
    };
  }

  private offer(id: string) {
    return this.prisma.serviceOffer.findFirst({
      where: { id, isActive: true, chefProfile: { isActive: true, isVerified: true } },
      select: { chefProfileId: true, durationMinutes: true },
    });
  }

  /** The dates to hold, each with whether the batch cooker is free. */
  private async plan(
    series: SlotOwner,
    durationMinutes: number,
    rules: BookingSeriesRules,
    now: Date,
    moved: Map<string, Date> = new Map(),
    known: Set<string> = new Set(),
  ): Promise<PlannedDate[]> {
    const days = daysToHold(series, rules, now);
    if ([...moved.keys()].some((day) => !days.some((d) => ymd(d) === day))) {
      throw seriesRefused(
        'SERIES_DATE_UNKNOWN',
        'A moved date is not one of the series.',
      );
    }
    return Promise.all(
      days
        .filter((day) => !known.has(ymd(day)))
        .map(async (plannedOn) => {
          const other = moved.get(ymd(plannedOn));
          const startsAt = other ?? seriesStart(series, plannedOn);
          const problem = other && moveProblem(plannedOn, other, rules, now);
          if (problem) throw seriesRefused(problem, 'This date cannot be held.');
          const endsAt = endOf(startsAt, durationMinutes);
          const free = await this.availability.isFree(
            series.chefProfileId,
            startsAt,
            endsAt,
          );
          return { plannedOn, startsAt, endsAt, free };
        }),
    );
  }

  /**
   * Writes the dates. A slot taken for another client in the same instant is refused by
   * the database (`ON CONFLICT DO NOTHING` covers the exclusion constraint too) and falls
   * to the second insert, as not available.
   */
  private async hold(
    db: Prisma.TransactionClient,
    seriesId: string,
    chefProfileId: string,
    dates: PlannedDate[],
  ) {
    const rows = (status: 'held' | 'unavailable', from: PlannedDate[]) =>
      from.map(({ plannedOn, startsAt, endsAt }) => ({
        seriesId,
        chefProfileId,
        plannedOn,
        startsAt,
        endsAt,
        status,
      }));
    await db.bookingSeriesDate.createMany({
      data: rows(
        'held',
        dates.filter((date) => date.free),
      ),
      skipDuplicates: true,
    });
    await db.bookingSeriesDate.createMany({
      data: rows('unavailable', dates),
      skipDuplicates: true,
    });
  }

  private async claim(
    tx: Prisma.TransactionClient,
    dateId: string,
    created: CreatedBooking,
  ) {
    const { count } = await tx.bookingSeriesDate.updateMany({
      where: { id: dateId, status: 'held', series: { endedAt: null } },
      data: { status: 'confirmed', bookingId: created.id },
    });
    if (count !== 1) throw seriesDateClosed();
  }

  private async assertMovable(
    series: SeriesRow,
    date: { id: string; plannedOn: Date },
    startsAt: Date,
    rules: BookingSeriesRules,
    now: Date,
    bookingId?: string,
  ) {
    const problem = moveProblem(date.plannedOn, startsAt, rules, now);
    if (problem) throw seriesRefused(problem, 'This date cannot be held.');
    await this.availability.assertBookable(
      series.chefProfileId,
      startsAt,
      endOf(startsAt, series.serviceOffer.durationMinutes),
      { seriesDateId: date.id, bookingId },
    );
  }

  /** The client's own date, of a running series, that can still be confirmed. */
  private async openDate(clerkUserId: string, dateId: string, now: Date) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const date = await this.prisma.bookingSeriesDate.findFirst({
      where: { id: dateId, series: { clientId } },
      include: { series: { include: seriesInclude(now) } },
    });
    if (!date) throw seriesDateNotFound();
    const rules = await bookingSeriesInForce(this.prisma);
    const { series } = date;
    const open =
      ['held', 'unavailable', 'skipped'].includes(date.status) &&
      !series.endedAt &&
      confirmBy(date.startsAt, rules) > now;
    if (!open) throw seriesDateClosed();
    return {
      date,
      series,
      rules,
      state: date.status as 'held' | 'unavailable' | 'skipped',
    };
  }

  private async running(actor: Actor, id: string, now: Date) {
    const { where, userId } = await this.scope(actor);
    const series = await this.prisma.bookingSeries.findFirst({
      where: { id, ...where },
      include: seriesInclude(now),
    });
    if (!series) throw seriesNotFound();
    if (series.endedAt) {
      throw new ConflictException({
        code: 'SERIES_ENDED',
        message: 'This series is over.',
      });
    }
    return { series, userId };
  }

  private async scope({ role, clerkUserId }: Actor) {
    if (role === 'chef') {
      const chef = await this.users.chefIdentity(clerkUserId);
      return { userId: chef.userId, where: { chefProfileId: chef.chefProfileId } };
    }
    const user =
      (await this.users.findByClerkId(clerkUserId)) ??
      (await this.users.ensurePersistedFromClerk(clerkUserId));
    return { userId: user.id, where: role === 'client' ? { clientId: user.id } : {} };
  }

  /** The last session sent to the batch cooker, or the only one there is. */
  private async previous(seriesId: string): Promise<Previous | null> {
    const find = (sent: boolean) =>
      this.prisma.booking.findFirst({
        where: {
          seriesDate: { seriesId },
          ...(sent && { requestedAt: { not: null } }),
        },
        orderBy: { startsAt: 'desc' },
        select: PREVIOUS_SELECT,
      });
    return (await find(true)) ?? find(false);
  }

  /** A session over for two days and not paid: settle it before booking another. */
  private async assertPaid(seriesId: string, now: Date) {
    const over = await this.prisma.booking.findMany({
      where: {
        seriesDate: { seriesId },
        status: { notIn: ['pending', 'cancelled', 'disputed'] },
        endsAt: { lt: new Date(now.getTime() - UNPAID_AFTER_MS) },
      },
      orderBy: { startsAt: 'desc' },
      take: 6,
      select: {
        id: true,
        amountTtc: true,
        priceCents: true,
        payments: {
          where: {
            purpose: 'service',
            // A CESU or URSSAF answer awaited is on its way; a card intent is not.
            OR: [{ status: 'succeeded' }, { status: 'pending', method: { not: 'cb' } }],
          },
          select: { amountTtc: true },
        },
      },
    });
    const unpaid = over.find(
      (booking) =>
        booking.payments.reduce((sum, payment) => sum + payment.amountTtc, 0) <
        (booking.amountTtc ?? booking.priceCents),
    );
    if (unpaid) throw seriesUnpaid(unpaid.id);
  }

  private async views(
    where: Prisma.BookingSeriesWhereInput,
    audience: Audience,
    rules: BookingSeriesRules,
    now: Date,
  ) {
    const rows = await this.prisma.bookingSeries.findMany({
      where,
      include: seriesInclude(now),
      orderBy: { createdAt: 'asc' },
    });
    return Promise.all(
      rows.map(async (row) =>
        toSeriesView(row, audience, rules, lastOf(await this.previous(row.id)), now),
      ),
    );
  }

  private async view(audience: Audience, id: string, now: Date) {
    const rules = await bookingSeriesInForce(this.prisma);
    const [view] = await this.views({ id }, audience, rules, now);
    return view;
  }

  private record(
    by: SeriesActor,
    userId: string | null,
    action: string,
    seriesId: string,
    metadata: Record<string, string> = {},
  ) {
    this.logger.log({ event: action, seriesId, by });
    return this.audit.record({
      actorType: by,
      ...(userId && { actorUserId: userId }),
      action,
      subjectType: 'booking_series',
      subjectId: seriesId,
      metadata,
    });
  }
}

export interface Actor {
  role: Audience;
  clerkUserId: string;
}

/** The offer can still be booked, and its batch cooker is at work. */
export const offerStands = ({ serviceOffer, chefProfile }: SeriesRow) =>
  serviceOffer.isActive &&
  chefProfile.isActive &&
  chefProfile.isVerified &&
  !chefProfile.pausedAt;

const endOf = (startsAt: Date, minutes: number) =>
  new Date(startsAt.getTime() + minutes * 60_000);

const delaysOf = ({ horizonWeeks, confirmDays, releaseDays }: BookingSeriesRules) => ({
  horizonWeeks,
  confirmDays,
  releaseDays,
});

const lastOf = (previous: Previous | null) =>
  previous && { persons: previous.persons, mealsCount: previous.bookingMeals.length };

const canStillCook = (
  meal: { status: MealStatus; chefProfileId: string | null },
  chefProfileId: string,
) =>
  meal.status === MealStatus.published &&
  (meal.chefProfileId === null || meal.chefProfileId === chefProfileId);

const stripUndefined = <T extends object>(value: T) =>
  Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as Partial<T>;

/** The previous session as the body of a new booking; the boxes are never taken over. */
function takenOver(previous: Previous | null): Partial<NewBookingDto> {
  if (!previous) return {};
  const { paymentMethod } = previous;
  return {
    persons: previous.persons ?? undefined,
    extraMeals: previous.extraMeals,
    notes: previous.notes ?? undefined,
    shoppingByClient: previous.shoppingByClient,
    paymentMethod:
      paymentMethod && paymentMethod !== 'carte_cadeau' ? paymentMethod : undefined,
    addressLine: previous.addressLine ?? undefined,
    addressCity: previous.addressCity ?? undefined,
    addressPostalCode: previous.addressPostalCode ?? undefined,
    meals: previous.bookingMeals.map(({ mealId, portions }) => ({ mealId, portions })),
  };
}
