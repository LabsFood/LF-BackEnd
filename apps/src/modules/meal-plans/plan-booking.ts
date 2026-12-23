import type { Prisma } from '../../generated/prisma/client';
import type { ListLine } from '../shopping-lists/domain/shopping-list.rules';
import {
  mergePantry,
  type PantryItem,
  pantryMarks,
  readPantry,
} from './domain/pantry.rules';
import { usualAtHome } from './meal-plans.queries';

type Db = Prisma.TransactionClient;

/**
 * The draft becomes the booking's, in the transaction that writes it. What was ticked
 * from past lists is written down now, as the client saw it. A draft already booked, or
 * of someone else, changes nothing: the booking stands on its own.
 */
export async function takePlanOver(
  tx: Db,
  booking: { id: string; clientId: string; chefProfileId: string },
  mealPlanId: string,
): Promise<boolean> {
  const plan = await tx.mealPlan.findFirst({
    where: {
      id: mealPlanId,
      clientId: booking.clientId,
      chefProfileId: booking.chefProfileId,
      bookingId: null,
    },
    select: { id: true, pantry: true },
  });
  if (!plan) return false;
  const said = readPantry(plan.pantry);
  const usual = (await usualAtHome(tx, booking.clientId)).map((name): PantryItem => ({
    name,
    unit: '',
    have: true,
    qty: null,
    source: 'history',
  }));
  const { count } = await tx.mealPlan.updateMany({
    where: { id: plan.id, bookingId: null },
    data: {
      bookingId: booking.id,
      // Their own word wins over the habit.
      pantry: mergePantry(usual, said) as unknown as Prisma.InputJsonValue,
    },
  });
  return count > 0;
}

/** The « J’ai déjà » the plan prepared for a booking's list; none without a plan. */
export async function preparedMarks(db: Db, bookingId: string, lines: ListLine[]) {
  const plan = await db.mealPlan.findUnique({
    where: { bookingId },
    select: { pantry: true },
  });
  return plan ? pantryMarks(lines, readPantry(plan.pantry)) : [];
}
