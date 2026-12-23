import { Injectable, NotFoundException } from '@nestjs/common';

import { DAY_MS, ymd } from '../../common/paris-time';
import { PrismaService } from '../../prisma/prisma.service';
import { eatBeforeView, sessionDay } from '../bookings/domain/eat-before.rules';
import { fridgeAlertDaysInForce } from '../platform-settings/fridge-alert';
import { UsersService } from '../users/users.service';
import {
  FRIDGE_WINDOW_DAYS,
  fridgeState,
  lastDay,
  shownGone,
  urgencyOf,
} from './domain/fridge.rules';
import {
  AT_HOME,
  DISH_SELECT,
  reheatingOf,
  sessionsOf,
  storageOf,
} from './household.queries';

type Storage = Record<string, unknown> | null;

const byDate = (a: string | null, b: string | null) =>
  (a ?? '9999').localeCompare(b ?? '9999');

/** « Mon frigo »: what is left to eat, dish by dish, soonest first. */
@Injectable()
export class FridgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  async mine(clerkUserId: string) {
    const { id } = await this.users.ensurePersistedFromClerk(clerkUserId);
    return this.view(id);
  }

  async view(clientId: string, now = new Date()) {
    const [sessions, others, alertDays] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          clientId,
          status: { in: AT_HOME },
          startsAt: { gt: new Date(now.getTime() - FRIDGE_WINDOW_DAYS * DAY_MS) },
        },
        orderBy: { startsAt: 'desc' },
        select: {
          id: true,
          startsAt: true,
          chefProfile: { select: { displayName: true } },
          bookingMeals: { select: DISH_SELECT },
        },
      }),
      sessionsOf(this.prisma, clientId, now),
      fridgeAlertDaysInForce(this.prisma),
    ]);
    const dishes = sessions.flatMap((session) => {
      return session.bookingMeals.map((dish) => {
        const row = {
          startsAt: session.startsAt,
          storage: storageOf(dish),
          eatenAt: dish.eatenAt,
        };
        return { session, dish, row, state: fridgeState(row, others, now) };
      });
    });
    const inFridge = dishes.filter((entry) => entry.state.state === 'in');
    const eaten = dishes.filter((entry) => entry.state.state === 'eaten');
    return {
      left: inFridge.length,
      /** Eaten, of the sessions that still have something in the fridge. */
      eaten: eaten.filter((entry) =>
        inFridge.some((other) => other.session.id === entry.session.id),
      ).length,
      sessions: sessions
        .map((session) => ({
          bookingId: session.id,
          startsAt: session.startsAt,
          day: ymd(sessionDay(session.startsAt)),
          chef: session.chefProfile.displayName,
          dishes: inFridge
            .filter((entry) => entry.session.id === session.id)
            .map(({ dish, row }) => {
              const storage = row.storage as Storage;
              return {
                mealId: dish.mealId,
                name: dish.meal.name,
                imageUrl: dish.meal.imageUrl,
                eatBefore: eatBeforeView(session.startsAt, storage, alertDays),
                urgency: urgencyOf(lastDay(row), now),
                storage: storage && {
                  method: storage.method ?? null,
                  days: storage.days ?? null,
                  container: storage.container ?? null,
                  freezable: storage.freezable ?? null,
                  freezerMonths: storage.freezerMonths ?? null,
                  thawing: storage.thawing ?? null,
                },
                reheating: reheatingOf(dish) ?? null,
                notes: { storage: dish.storageNote, reheating: dish.reheatingNote },
              };
            })
            .sort(
              (a, b) =>
                byDate(a.eatBefore.date, b.eatBefore.date) ||
                a.name.localeCompare(b.name, 'fr'),
            ),
        }))
        .filter((session) => session.dishes.length > 0)
        .sort((a, b) => byDate(a.dishes[0].eatBefore.date, b.dishes[0].eatBefore.date)),
      gone: dishes
        .flatMap(({ session, dish, state }) =>
          state.state !== 'in' && shownGone(state.on, now)
            ? [
                {
                  bookingId: session.id,
                  mealId: dish.mealId,
                  name: dish.meal.name,
                  /** `eaten`, or `removed`: its date was past and nobody marked it. */
                  reason: state.state,
                  on: ymd(state.on),
                  sessionDay: ymd(sessionDay(session.startsAt)),
                },
              ]
            : [],
        )
        .sort((a, b) => b.on.localeCompare(a.on) || a.name.localeCompare(b.name, 'fr')),
    };
  }

  /** « Marquer comme mangé », and its undo. The first mark's date is kept. */
  async mark(clerkUserId: string, bookingId: string, mealId: string, eaten: boolean) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const where = {
      bookingId,
      mealId,
      booking: { clientId, status: { in: AT_HOME } },
    };
    const { count } = await this.prisma.bookingMeal.updateMany({
      where: { ...where, ...(eaten && { eatenAt: null }) },
      data: { eatenAt: eaten ? new Date() : null },
    });
    if (!count && !(eaten && (await this.prisma.bookingMeal.count({ where })))) {
      throw new NotFoundException({
        code: 'FRIDGE_DISH_NOT_FOUND',
        message: 'This dish is not in your fridge.',
      });
    }
    return this.view(clientId);
  }
}
