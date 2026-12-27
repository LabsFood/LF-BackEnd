import type { Prisma } from '../../generated/prisma/client';
import { byKeeping, candidates, type Picked } from './domain/menu.rules';
import { cookedLately, householdOf, publishedDishesOf } from './meal-plans.queries';
import { type Dated, preparedMenu } from './memory/prepared-menu.rules';

/**
 * « Demander un menu à Artemis » for one session: the same rules as the menu of the week
 * (what the client can eat, what they liked, one new dish), chosen by code, written
 * nowhere. `exclude`: the dishes of the proposals they just turned down, kept out as long
 * as enough others are left.
 */
export async function suggestMenu(
  db: Prisma.TransactionClient,
  input: {
    clientId: string;
    chefProfileId: string;
    chefName: string;
    count: number;
    exclude: string[];
    now: Date;
  },
): Promise<Picked[]> {
  const [{ household }, dishes, recent, past] = await Promise.all([
    householdOf(db, input.clientId),
    publishedDishesOf(db, input.chefProfileId),
    cookedLately(db, input.clientId),
    db.bookingMeal.findMany({
      where: {
        booking: {
          clientId: input.clientId,
          status: { in: ['delivered', 'completed'] },
        },
      },
      select: { mealId: true },
      distinct: ['mealId'],
    }),
  ]);
  const pool = candidates(dishes, household) as Dated[];
  const others = pool.filter((dish) => !input.exclude.includes(dish.id));
  return byKeeping(
    preparedMenu(others.length >= input.count ? others : pool, input.count, {
      household,
      recent,
      cooked: new Set(past.map((row) => row.mealId)),
      chefName: input.chefName,
      now: input.now,
    }),
  );
}
