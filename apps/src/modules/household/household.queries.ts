import { DAY_MS } from '../../common/paris-time';
import { BookingStatus, type Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { FRIDGE_WINDOW_DAYS, type OtherSession } from './domain/fridge.rules';

/** The dishes are home: same rule as the conservation sheet. */
export const AT_HOME: BookingStatus[] = [
  BookingStatus.delivered,
  BookingStatus.completed,
];

/** The pinned recipe's advice wins over the dish as it is today. */
export const DISH_SELECT = {
  mealId: true,
  portions: true,
  eatenAt: true,
  reheatingNote: true,
  storageNote: true,
  meal: { select: { name: true, imageUrl: true, storage: true, reheating: true } },
  recipe: { select: { storage: true, reheating: true } },
} satisfies Prisma.BookingMealSelect;

type DishRow = Prisma.BookingMealGetPayload<{ select: typeof DISH_SELECT }>;

export const storageOf = (dish: Pick<DishRow, 'recipe' | 'meal'>): unknown =>
  dish.recipe ? dish.recipe.storage : dish.meal.storage;

export const reheatingOf = (dish: Pick<DishRow, 'recipe' | 'meal'>): unknown =>
  dish.recipe ? dish.recipe.reheating : dish.meal.reheating;

/** The client's sessions, booked and not cancelled: a new one empties the fridge. */
export async function sessionsOf(
  prisma: PrismaService,
  clientId: string,
  now: Date,
  days: number | null = FRIDGE_WINDOW_DAYS,
): Promise<OtherSession[]> {
  return prisma.booking.findMany({
    where: {
      clientId,
      status: { not: BookingStatus.cancelled },
      ...(days !== null && { startsAt: { gt: new Date(now.getTime() - days * DAY_MS) } }),
    },
    select: { createdAt: true, startsAt: true },
  });
}
