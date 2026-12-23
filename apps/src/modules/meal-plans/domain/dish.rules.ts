import type { DishAllergens } from '../../allergies/domain/allergies.rules';
import { toLine } from '../../dishes/domain/recipes.rules';
import { type DishDiets, suitsDiet } from './diets.rules';
import { mentions, tokens } from './words.rules';

/** What a dish says of itself: its words, its time, what it is made of. */

export interface PlanDish extends DishAllergens, DishDiets {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  country: string | null;
  customAllergens: string[];
  profiles: string[];
  ingredients: unknown;
  storage: unknown;
  portions: number;
  prepTime: number;
  cookTime: number | null;
  isFeatured: boolean;
}

export const minutesOf = (dish: Pick<PlanDish, 'prepTime' | 'cookTime'>) =>
  dish.prepTime + (dish.cookTime ?? 0);

export const ingredientNames = (dish: Pick<PlanDish, 'ingredients'>): string[] =>
  (Array.isArray(dish.ingredients) ? dish.ingredients : []).flatMap((raw) => {
    const line = toLine(raw);
    return line ? [line.name] : [];
  });

/** Everything a dish says of itself, to look a word up in. */
export const dishText = (dish: PlanDish) =>
  [dish.name, dish.description ?? '', dish.country ?? '', ...ingredientNames(dish)].join(
    ' ',
  );

const HOT = [
  'piment',
  'pimente',
  'chili',
  'epice fort',
  'harissa',
  'sriracha',
  'cayenne',
];

/** Hot: a chili in it, by name or by ingredient. */
export const isHot = (dish: PlanDish) => {
  const words = new Set(tokens(dishText(dish)));
  return HOT.some((word) => tokens(word).every((w) => words.has(w)));
};

const FISH = 'poisson';
const GREENS = [
  'brocoli',
  'courgette',
  'epinard',
  'blette',
  'poireau',
  'haricots verts',
  'petits pois',
  'chou vert',
  'chou kale',
  'asperge',
  'fenouil',
];
/** Words that name a family: « du poisson » finds a salmon. */
const FAMILY: Record<string, (dish: PlanDish) => boolean> = {
  [FISH]: (dish) => dish.allergens.includes('fish'),
  viande: (dish) =>
    ['boeuf', 'veau', 'agneau', 'porc', 'poulet', 'dinde', 'canard', 'viande'].some((w) =>
      mentions(dishText(dish), w),
    ),
  volaille: (dish) =>
    ['poulet', 'dinde', 'canard', 'pintade', 'volaille'].some((w) =>
      mentions(dishText(dish), w),
    ),
  legume: (dish) => suitsDiet(dish, 'vegetarian'),
  'legume vert': (dish) => GREENS.some((w) => mentions(dishText(dish), w)),
  soupe: (dish) => dish.category === 'soup' || mentions(dish.name, 'soupe'),
  dessert: (dish) => dish.category === 'dessert',
  entree: (dish) => dish.category === 'starter',
};

/** « Légumes », « poisson »: a word that covers many products. */
export const isFamily = (word: string) => tokens(word).join(' ') in FAMILY;

export function dishHas(dish: PlanDish, word: string): boolean {
  if (mentions(dishText(dish), word)) return true;
  const key = tokens(word).join(' ');
  return FAMILY[key]?.(dish) ?? false;
}
