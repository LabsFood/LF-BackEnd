import { DAY_MS } from '../../../common/paris-time';
import type { PlanDish } from '../domain/dish.rules';
import { de, firstName } from '../domain/french.rules';
import { fillMenu, type Household, type Picked, safeFor } from '../domain/menu.rules';
import { leftOutSentence, likedFirst, refusedBy } from './taste.rules';

/** The menu Artemis prepares by itself on Sunday: what the client liked, one new dish. */

/** A dish published this recently, never cooked for them, is news. */
export const NEW_DAYS = 45;
const MAX_LEFT_OUT = 2;

export type Dated = PlanDish & { publishedAt: Date | null };

export function preparedMenu(
  pool: Dated[],
  count: number,
  context: {
    household: Household;
    recent: Set<string>;
    /** Every dish already cooked for this client. */
    cooked: Set<string>;
    chefName: string;
    now: Date;
  },
): Picked[] {
  const { household, recent, cooked, chefName, now } = context;
  const options = {
    favorites: household.favorites,
    boost: likedFirst(household.tastes),
    recent,
  };
  const isNew = (dish: PlanDish) => {
    const at = (dish as Dated).publishedAt;
    return (
      !cooked.has(dish.id) && !!at && now.getTime() - at.getTime() < NEW_DAYS * DAY_MS
    );
  };
  const known = fillMenu(pool, count > 1 ? count - 1 : count, options);
  if (count < 2) return known;
  const last = fillMenu(pool, count, {
    ...options,
    kept: known.map((picked) => picked.dish),
    boost: (dish) =>
      isNew(dish)
        ? { points: 8, reason: `nouveauté ${de(firstName(chefName))}` }
        : options.boost(dish),
  });
  return [...known, ...last].map((picked) => ({
    ...picked,
    reason: picked.reason ?? `proposé par ${firstName(chefName)}`,
  }));
}

/** The dishes cooked before that a taste now keeps out: said, never silent. */
export function leftOut(
  dishes: PlanDish[],
  household: Household,
  cooked: Set<string>,
): string[] {
  return dishes
    .filter((dish) => cooked.has(dish.id) && safeFor(dish, household))
    .flatMap((dish) => {
      const taste = refusedBy(dish, household.tastes);
      return taste ? [leftOutSentence(dish.name, taste)] : [];
    })
    .slice(0, MAX_LEFT_OUT);
}
