import { foldWord, tokens } from '../../meal-plans/domain/words.rules';
import { dishHas } from '../../meal-plans/domain/dish.rules';
import {
  type DishWish,
  fillMenu,
  fitsWish,
  type Household,
  pleases,
  safeFor,
} from '../../meal-plans/domain/menu.rules';
import {
  findAllergens,
  hasWish,
  type MenuRequest,
} from '../../meal-plans/domain/request.rules';
import type { PlanDish } from '../../meal-plans/domain/dish.rules';
import { touchesHealth } from '../../meal-plans/memory/taste.rules';

/**
 * « Offre préparée avec vos plats »: which of the batch cooker's own dishes answer a
 * request. The model only reads the wishes; the dishes, the allergies and the price
 * reference come from here. Nothing is sent: the batch cooker ticks, prices and sends.
 */

export const MAX_DRAFT_DISHES = 10;
const MAX_EXPRESS = 3;
const MAX_NAME = 40;

/** What of the request a model may read: never a sentence on an allergy or health. */
export const readableBrief = (text: string): string =>
  text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !touchesHealth(sentence))
    .join('\n');

export interface DraftDish {
  id: string;
  name: string;
  /** The wish it answers, in the client's words; null: chosen to complete. */
  answers: string | null;
}

export interface OfferDishes {
  dishes: DraftDish[];
  /** Wishes no published dish answers: an express dish to write, or not. */
  express: string[];
  /** Dishes that answer a wish and are kept out for an allergy: said, never hidden. */
  withheld: string[];
}

export interface DraftRequest {
  count: number;
  household: Household;
  /** The allergies written in the request itself. */
  allergies: string[];
  /** Everything the client wrote, for the allergens they name there. */
  text: string;
  /** Null: the model did not answer; the menu is then made without the wishes. */
  wishes: MenuRequest | null;
}

/**
 * The client may not have answered the allergy question yet. The draft is then made on
 * what the request says, and the batch cooker is told so: it is a draft, and nothing is
 * accepted before the client answers.
 */
export function offerDishes(all: PlanDish[], request: DraftRequest): OfferDishes {
  const found = findAllergens(request.text);
  const { allergies } = request.household;
  const household: Household = {
    ...request.household,
    allergies: {
      allergies: allergies?.allergies ?? [],
      customAllergies: allergies?.customAllergies ?? [],
      allergiesNone: allergies?.allergiesNone ?? false,
      allergiesDeclaredAt: allergies?.allergiesDeclaredAt ?? new Date(0),
    },
  };
  const named: DishWish = { allergens: [...found.codes, ...found.tasteOnly] };
  const whole = request.wishes?.whole.want ?? {};
  const safe = all.filter(
    (dish) =>
      safeFor(dish, household, [...request.allergies, ...found.custom]) &&
      fitsWish(dish, named),
  );
  const unsafe = all.filter((dish) => !safe.includes(dish));
  const pool = safe.filter((dish) => pleases(dish, household) && fitsWish(dish, whole));

  const count = Math.min(MAX_DRAFT_DISHES, Math.max(1, request.count));
  const chosen: { dish: PlanDish; answers: string | null }[] = [];
  const express: string[] = [];
  const withheld: string[] = [];
  const wishes = [
    ...(request.wishes?.wishes ?? []),
    // « Ajoutez un dessert » reads as a change of menu: here it is a wish like another.
    ...(request.wishes?.changes ?? [])
      .filter((change) => change.action !== 'remove' && hasWish(change.want))
      .map((change) => ({
        text: change.dish ?? (change.want.include ?? []).join(' '),
        want: change.want,
      })),
  ].filter((wish) => wish.text.trim());
  for (const wish of wishes) {
    if (chosen.length + express.length >= count) break;
    const words = tokens(wish.text);
    const answers = (dish: PlanDish) =>
      hasWish(wish.want)
        ? fitsWish(dish, wish.want)
        : words.some((word) => dishHas(dish, word));
    if (chosen.some(({ dish }) => answers(dish))) continue;
    const best = (dishes: PlanDish[]) =>
      dishes.find((dish) => {
        const name = tokens(dish.name);
        return words.length > 0 && words.every((word) => name.includes(word));
      }) ?? dishes.find(answers);
    const next = best(pool.filter((dish) => !chosen.some((c) => c.dish === dish)));
    const kept = next ? undefined : best(unsafe);
    if (next) chosen.push({ dish: next, answers: wish.text });
    else if (kept) withheld.push(kept.name);
    else {
      // « Repas de famille » names no dish: nothing to write from it.
      const food = wish.want.include ?? [];
      const name = wish.text.length <= MAX_NAME ? wish.text : food.join(', ');
      const known = express.some((one) => foldWord(one) === foldWord(name));
      if (food.length && !known && !touchesHealth(name) && express.length < MAX_EXPRESS) {
        express.push(name);
      }
    }
  }
  const filled = fillMenu(pool, count - express.length, {
    kept: chosen.map(({ dish }) => dish),
    favorites: household.favorites,
  });
  return {
    dishes: [...chosen, ...filled.map(({ dish }) => ({ dish, answers: null }))].map(
      ({ dish, answers }) => ({ id: dish.id, name: dish.name, answers }),
    ),
    express,
    withheld: [...new Set(withheld)],
  };
}

export interface PastOffer {
  clientPriceCents: number;
  vatRateBps: number | null;
  on: Date;
  persons: number;
  mealsCount: number;
  accepted: boolean;
}

/**
 * « Demande proche en nov. : 165 € TTC »: the batch cooker's own last offer for nearly
 * the same request, one a client accepted first. Never another batch cooker's, never a
 * price to follow: it is theirs to set.
 */
export function closestOffer(
  past: PastOffer[],
  request: { persons: number; mealsCount: number },
): PastOffer | null {
  const near = past
    .filter(
      (offer) =>
        Math.abs(offer.persons - request.persons) <= 1 &&
        Math.abs(offer.mealsCount - request.mealsCount) <= 1,
    )
    .sort(
      (a, b) =>
        Number(b.accepted) - Number(a.accepted) || b.on.getTime() - a.on.getTime(),
    );
  return near[0] ?? null;
}
