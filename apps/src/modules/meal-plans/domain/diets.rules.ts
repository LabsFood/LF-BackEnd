import type { Classification } from '../../dishes/domain/classification.rules';

/**
 * What a household does not eat, read against a dish. The profile keeps its
 * preferences as words (« Sans-porc »); a dish says what it suits as codes. A
 * preference the platform cannot check is reported, never ignored in silence.
 */

const fold = (word: string) =>
  word
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export type DietCode =
  | 'vegetarian'
  | 'vegan'
  | 'pescetarian'
  | 'no-pork'
  | 'halal'
  | 'kosher'
  | 'gluten-free'
  | 'lactose-free'
  | 'nut-free';

const BY_WORD: Record<string, DietCode> = {
  vegetarien: 'vegetarian',
  vegetarienne: 'vegetarian',
  vegetarian: 'vegetarian',
  vegan: 'vegan',
  vegane: 'vegan',
  vegetalien: 'vegan',
  vegetalienne: 'vegan',
  pescetarien: 'pescetarian',
  pescetarian: 'pescetarian',
  'sans porc': 'no-pork',
  'no pork': 'no-pork',
  halal: 'halal',
  casher: 'kosher',
  kasher: 'kosher',
  kosher: 'kosher',
  'sans gluten': 'gluten-free',
  'gluten free': 'gluten-free',
  'sans lactose': 'lactose-free',
  'lactose free': 'lactose-free',
  'sans fruits a coque': 'nut-free',
  'nut free': 'nut-free',
};

/** A dish that suits one of these suits the diet too. */
const IMPLIED_BY: Record<DietCode, DietCode[]> = {
  vegan: ['vegan'],
  vegetarian: ['vegetarian', 'vegan'],
  pescetarian: ['pescetarian', 'vegetarian', 'vegan'],
  'no-pork': ['no-pork', 'halal', 'kosher', 'pescetarian', 'vegetarian', 'vegan'],
  halal: ['halal'],
  kosher: ['kosher'],
  'gluten-free': ['gluten-free'],
  'lactose-free': ['lactose-free'],
  'nut-free': ['nut-free'],
};

/** The allergen that breaks a diet, whatever the dish claims. */
const BROKEN_BY: Partial<Record<DietCode, string>> = {
  'gluten-free': 'gluten',
  'lactose-free': 'milk',
  'nut-free': 'nuts',
};

export interface DishDiets {
  dietaryTags: string[];
  declaredDiets: string[];
  classification: unknown;
  allergens: string[];
}

/** The household's preferences, sorted: checkable diets, words to avoid, the rest. */
export function readPreferences(preferences: string[]) {
  const diets = new Set<DietCode>();
  const avoid: string[] = [];
  const unchecked: string[] = [];
  for (const raw of preferences) {
    const word = fold(raw);
    if (!word) continue;
    const code = BY_WORD[word];
    if (code) diets.add(code);
    // « Sans-bœuf »: no diet says so, the ingredients do.
    else if (word.startsWith('sans ')) avoid.push(word.slice('sans '.length));
    else unchecked.push(raw.trim());
  }
  return { diets: [...diets], avoid, unchecked };
}

export const dietFromWord = (word: string): DietCode | null =>
  BY_WORD[fold(word)] ?? null;

export function suitsDiet(dish: DishDiets, diet: DietCode): boolean {
  const broken = BROKEN_BY[diet];
  if (broken && dish.allergens.includes(broken)) return false;
  const claimed = new Set([
    ...dish.dietaryTags,
    ...dish.declaredDiets,
    ...((dish.classification as Classification | null)?.diets ?? []),
  ]);
  return IMPLIED_BY[diet].some((code) => claimed.has(code));
}

export const suitsDiets = (dish: DishDiets, diets: DietCode[]) =>
  diets.every((diet) => suitsDiet(dish, diet));

export const DIET_WORDS: Record<DietCode, string> = {
  vegetarian: 'végétarien',
  vegan: 'végétalien',
  pescetarian: 'pescétarien',
  'no-pork': 'sans porc',
  halal: 'halal',
  kosher: 'casher',
  'gluten-free': 'sans gluten',
  'lactose-free': 'sans lactose',
  'nut-free': 'sans fruits à coque',
};
