import { parisToday } from '../../../common/paris-time';
import type { ClientMark } from '../../shopping-lists/domain/shopping-list.rules';
import { eatenInTime, fridgeState, type OtherSession } from './fridge.rules';

/**
 * « Mes statistiques » (MajorD, 22/12): time and money, anti-waste, well-being. Only
 * what is measured: sessions that took place, dishes marked in Mon frigo, products
 * ticked « J'ai déjà ». No « kg avoided », nobody can prove one.
 */

/** Said on the screen as an estimate. */
export const HOURS_PER_SESSION = 2;

export interface StatSession {
  startsAt: Date;
  amountTtc: number;
  amountAfterTax: number;
  marks: ClientMark[];
  dishes: { mealId: string; portions: number; storage: unknown; eatenAt: Date | null }[];
}

/** Grams of one unit; a millilitre counts as a gram. A piece has no known weight. */
const GRAMS: Record<string, number> = {
  g: 1,
  kg: 1000,
  ml: 1,
  cl: 10,
  l: 1000,
  tsp: 5,
  tbsp: 15,
};

/** What was already at home and was cooked, by weight; the pieces are counted apart. */
export function savedProducts(marks: ClientMark[]) {
  let grams = 0;
  let pieces = 0;
  for (const mark of marks) {
    const had = mark.alreadyHave ? mark.qty : (mark.haveQty ?? 0);
    if (!(had > 0)) continue;
    const unit = GRAMS[mark.unit];
    if (unit) grams += had * unit;
    else pieces += 1;
  }
  return { grams: Math.round(grams), pieces };
}

/** Same month, on the Paris calendar. */
export function inMonthOf(at: Date, now: Date): boolean {
  const [a, b] = [parisToday(at), parisToday(now)];
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
}

export function statsOf(
  sessions: StatSession[],
  context: { vatRateBps: number; others: OtherSession[]; now: Date },
) {
  const { vatRateBps, others, now } = context;
  const dishes = sessions.flatMap((session) =>
    session.dishes.map((dish) => ({ ...dish, startsAt: session.startsAt })),
  );
  const meals = dishes.reduce((sum, dish) => sum + dish.portions, 0);
  // A dish still in the fridge is not late: it is not counted yet.
  const settled = dishes.filter((dish) => fridgeState(dish, others, now).state !== 'in');
  // Nobody marked anything: « 0 sur 12 » would accuse someone who does not use it.
  const marked = settled.some((dish) => dish.eatenAt);
  const afterTax = sessions.reduce((sum, session) => sum + session.amountAfterTax, 0);
  const perMeal = meals > 0 && afterTax > 0 ? Math.round(afterTax / meals) : null;
  const perMealHt =
    perMeal === null ? null : Math.round(perMeal / (1 + vatRateBps / 10_000));
  return {
    sessions: sessions.length,
    hoursSaved: sessions.length * HOURS_PER_SESSION,
    taxCreditCents: sessions.reduce(
      (sum, session) => sum + Math.max(0, session.amountTtc - session.amountAfterTax),
      0,
    ),
    /** After the tax credit, groceries apart. */
    mealPrice:
      perMeal === null
        ? null
        : {
            ttcCents: perMeal,
            htCents: perMealHt!,
            vatCents: perMeal - perMealHt!,
            vatRateBps,
          },
    eatenInTime: marked
      ? { count: settled.filter(eatenInTime).length, total: settled.length }
      : null,
    savedProducts: savedProducts(sessions.flatMap((session) => session.marks)),
    homemadeMeals: Math.round(meals),
    differentRecipes: new Set(dishes.map((dish) => dish.mealId)).size,
  };
}
