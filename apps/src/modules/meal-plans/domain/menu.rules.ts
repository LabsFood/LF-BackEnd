import {
  type ClientAllergies,
  checkable,
  conflicts,
} from '../../allergies/domain/allergies.rules';
import { fridgeDaysOf } from '../../bookings/domain/eat-before.rules';
import { toLine } from '../../dishes/domain/recipes.rules';
import { type DietCode, suitsDiets } from './diets.rules';
import {
  dishHas,
  dishText,
  ingredientNames,
  isHot,
  minutesOf,
  type PlanDish,
} from './dish.rules';
import { refusedBy, type Taste } from '../memory/taste.rules';
import { foldWord, mentions, tokens } from './words.rules';

/**
 * How a week's menu is filled, from one batch cooker's published dishes. Pure and
 * deterministic: Artemis only reads what the client writes; which dish is allowed,
 * and which one is picked, is decided here.
 */

/** What the household is: read once from the profile. */
export interface Household {
  allergies: ClientAllergies | null;
  diets: DietCode[];
  /** Words to keep out of a dish: dislikes, « sans-bœuf ». */
  avoid: string[];
  favorites: string[];
  /** 1 (mild) to 5 (hot); null: not said. */
  spiceLevel: number | null;
  /** What Artemis remembers of them (« Ce qu'Artemis retient »). */
  tastes: Taste[];
}

/** What one request asks on top of the household. */
export interface DishWish {
  diets?: DietCode[];
  include?: string[];
  exclude?: string[];
  /** Allergens named in the request, refused whatever the profile says. */
  allergens?: string[];
  maxMinutes?: number | null;
  mild?: boolean;
  forKids?: boolean;
}

export const MAX_PLAN_ITEMS = 20;

/**
 * Whether this dish may ever be proposed to the household. Fail-closed: allergens not
 * verified, a client who never answered the allergy question, or a dish whose own
 * words name an allergy the 14 do not cover, and the dish is out.
 */
export function safeFor(dish: PlanDish, household: Household, extra: string[] = []) {
  const { allergies } = household;
  if (!allergies?.allergiesDeclaredAt || !dish.allergensVerifiedAt) return false;
  const { codes, text } = checkable(allergies, extra);
  if (conflicts(codes, [dish]).length) return false;
  const own = [dishText(dish), ...dish.customAllergens].join(' ');
  return !text.some((word) => mentions(own, word));
}

/** What the household likes and refuses, allergies apart. */
export const pleases = (dish: PlanDish, household: Household) =>
  suitsDiets(dish, household.diets) &&
  !household.avoid.some((word) => dishHas(dish, word)) &&
  !(household.spiceLevel !== null && household.spiceLevel <= 1 && isHot(dish)) &&
  !refusedBy(dish, household.tastes);

export const fitsWish = (dish: PlanDish, wish: DishWish) =>
  suitsDiets(dish, wish.diets ?? []) &&
  (wish.include ?? []).every((word) => dishHas(dish, word)) &&
  !(wish.exclude ?? []).some((word) => dishHas(dish, word)) &&
  !(wish.allergens ?? []).some((code) => dish.allergens.includes(code)) &&
  (wish.maxMinutes == null || minutesOf(dish) <= wish.maxMinutes) &&
  !(wish.mild && isHot(dish)) &&
  (!wish.forKids || dish.profiles.includes('kids') || !isHot(dish));

/** The dishes a menu can hold, for this household and this wish. */
export const candidates = (
  dishes: PlanDish[],
  household: Household,
  wish: DishWish = {},
) =>
  dishes.filter(
    (dish) =>
      safeFor(dish, household) && pleases(dish, household) && fitsWish(dish, wish),
  );

const fridgeDays = (dish: Pick<PlanDish, 'storage'>) => fridgeDaysOf(dish.storage) ?? 99;

/** The main thing on the plate, to vary a menu: first ingredient that is not a base. */
const BASES = new Set(['oignon', 'ail', 'huile', 'sel', 'poivre', 'eau', 'beurre']);
const mainOf = (dish: PlanDish) =>
  ingredientNames(dish)
    .map((name) => tokens(name)[0])
    .find((word) => word && !BASES.has(word)) ?? foldWord(dish.name);

export interface Picked {
  dish: PlanDish;
  reason: string | null;
}

/** Extra points a caller gives a dish, with the words that say why. */
export type Boost = (dish: PlanDish) => { points: number; reason: string | null };

const none: Boost = () => ({ points: 0, reason: null });

/**
 * Fills a menu up to `count`, keeping `kept`. A main course first, then the favourites,
 * what the caller boosts and what the batch cooker puts forward; two dishes on the same
 * main ingredient or from the same country only when nothing else is left. Same input,
 * same menu.
 */
export function fillMenu(
  pool: PlanDish[],
  count: number,
  options: {
    kept?: PlanDish[];
    favorites?: string[];
    boost?: Boost;
    /** Dishes cooked lately: proposed last. */
    recent?: Set<string>;
  } = {},
): Picked[] {
  const { kept = [], favorites = [], boost = none, recent = new Set() } = options;
  const left = pool.filter((dish) => !kept.some((k) => k.id === dish.id));
  const chosen: PlanDish[] = [...kept];
  const picked: Picked[] = [];
  while (chosen.length < count && left.length) {
    const mains = new Set(chosen.map(mainOf));
    const countries = new Set(chosen.map((dish) => dish.country).filter(Boolean));
    const scored = left.map((dish) => {
      const extra = boost(dish);
      const favourite = favorites.find((word) => dishHas(dish, word));
      const score =
        extra.points +
        (dish.category === null || dish.category === 'main' ? 6 : 0) +
        (favourite ? 4 : 0) +
        (dish.isFeatured ? 1 : 0) -
        (mains.has(mainOf(dish)) ? 5 : 0) -
        (dish.country && countries.has(dish.country) ? 2 : 0) -
        (recent.has(dish.id) ? 3 : 0);
      return {
        dish,
        score,
        reason: extra.reason ?? (favourite ? `Vous aimez : ${favourite}` : null),
      };
    });
    scored.sort(
      (a, b) => b.score - a.score || a.dish.name.localeCompare(b.dish.name, 'fr'),
    );
    const best = scored[0];
    chosen.push(best.dish);
    picked.push({ dish: best.dish, reason: best.reason });
    left.splice(left.indexOf(best.dish), 1);
  }
  return picked;
}

/** Shortest keeping first: what spoils soonest is eaten soonest. */
export const byKeeping = <T extends { dish: PlanDish }>(picked: T[]): T[] =>
  [...picked].sort((a, b) => fridgeDays(a.dish) - fridgeDays(b.dish));

const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const SPREAD: Record<number, number[]> = {
  1: [0],
  2: [0, 3],
  3: [0, 2, 4],
  4: [0, 2, 3, 4],
  5: [0, 1, 2, 3, 4],
  6: [0, 1, 2, 3, 4, 5],
};

/** The day a dish is for: spread over the week; none beyond seven dishes. */
export function dayOf(position: number, count: number): string | null {
  if (count > 7) return null;
  return DAYS[(SPREAD[count] ?? [0, 1, 2, 3, 4, 5, 6])[position]] ?? null;
}

/** The dish of a day (« mercredi »), in a menu of `count`; null: no dish that day. */
export function positionOf(day: string, count: number): number | null {
  const wanted = foldWord(day);
  for (let position = 0; position < count; position += 1) {
    if (dayOf(position, count) === wanted) return position;
  }
  return null;
}

/** The names that say what the dish is made of: no quantity, no base, three at most. */
const NOT_SHOWN = new Set(['epices', 'non-alimentaire']);
export function mainIngredients(dish: Pick<PlanDish, 'ingredients'>, max = 3): string[] {
  const names: string[] = [];
  for (const raw of Array.isArray(dish.ingredients) ? dish.ingredients : []) {
    const line = toLine(raw);
    const hidden = (raw as { hiddenFromClient?: unknown } | null)?.hiddenFromClient;
    if (!line || line.optional || hidden === true || NOT_SHOWN.has(line.aisle)) continue;
    if (line.unit === 'to_taste' || BASES.has(tokens(line.name)[0] ?? '')) continue;
    if (!names.includes(line.name)) names.push(line.name);
    if (names.length === max) break;
  }
  return names;
}
