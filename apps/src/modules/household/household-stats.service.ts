import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../prisma/prisma.service';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import type { ClientMark } from '../shopping-lists/domain/shopping-list.rules';
import { UsersService } from '../users/users.service';
import { inMonthOf, statsOf } from './domain/stats.rules';
import { AT_HOME, sessionsOf } from './household.queries';

/** « Mes statistiques »: this month, and since the beginning. */
@Injectable()
export class HouseholdStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
  ) {}

  async mine(clerkUserId: string, now = new Date()) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const [bookings, others] = await Promise.all([
      this.prisma.booking.findMany({
        where: { clientId, status: { in: AT_HOME } },
        orderBy: { startsAt: 'asc' },
        select: {
          startsAt: true,
          amountTtc: true,
          amountAfterTax: true,
          shoppingList: { select: { clientMarks: true } },
          bookingMeals: {
            select: {
              mealId: true,
              portions: true,
              eatenAt: true,
              meal: { select: { storage: true } },
              recipe: { select: { storage: true } },
            },
          },
        },
      }),
      sessionsOf(this.prisma, clientId, now, null),
    ]);
    const sessions = bookings.map((booking) => ({
      startsAt: booking.startsAt,
      amountTtc: booking.amountTtc ?? 0,
      amountAfterTax: booking.amountAfterTax ?? booking.amountTtc ?? 0,
      marks: (booking.shoppingList?.clientMarks ?? []) as unknown as ClientMark[],
      dishes: booking.bookingMeals.map((dish) => ({
        mealId: dish.mealId,
        portions: dish.portions,
        eatenAt: dish.eatenAt,
        storage: dish.recipe ? dish.recipe.storage : dish.meal.storage,
      })),
    }));
    const context = { vatRateBps: saleVatRateBps(this.config), others, now };
    return {
      since: bookings[0]?.startsAt ?? null,
      month: statsOf(
        sessions.filter((session) => inMonthOf(session.startsAt, now)),
        context,
      ),
      all: statsOf(sessions, context),
    };
  }
}
