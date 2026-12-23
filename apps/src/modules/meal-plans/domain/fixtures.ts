import type { ClientAllergies } from '../../allergies/domain/allergies.rules';
import type { PlanDish } from './dish.rules';
import type { Household } from './menu.rules';

/** Test dishes and households. Used by specs only. */

const line = (name: string, qty: number, unit: string, aisle = 'fruits-legumes') => ({
  name,
  qty,
  unit,
  aisle,
});

export const dish = (over: Partial<PlanDish> & { name: string }): PlanDish => ({
  id: over.name,
  description: null,
  category: 'main',
  country: null,
  allergens: [],
  allergensNone: true,
  allergensVerifiedAt: new Date('2026-12-01T09:00:00Z'),
  customAllergens: [],
  dietaryTags: [],
  declaredDiets: [],
  classification: null,
  profiles: [],
  ingredients: [],
  storage: null,
  portions: 4,
  prepTime: 20,
  cookTime: 30,
  isFeatured: false,
  ...over,
});

export const DISHES = {
  poulet: dish({
    name: 'Poulet basquaise',
    ingredients: [
      line('Poulet', 800, 'g', 'boucherie'),
      line('Poivrons', 3, 'piece'),
      line('Tomates', 400, 'g'),
      line('Riz basmati', 300, 'g', 'epicerie-salee'),
    ],
    storage: { days: 3 },
  }),
  satay: dish({
    name: 'Poulet satay',
    allergens: ['peanuts'],
    allergensNone: false,
    ingredients: [
      line('Poulet', 700, 'g', 'boucherie'),
      line('Beurre de cacahuète', 100, 'g', 'epicerie-salee'),
    ],
  }),
  dal: dish({
    name: 'Dal de lentilles corail',
    dietaryTags: ['vegan', 'vegetarian'],
    country: 'Inde',
    prepTime: 10,
    cookTime: 15,
    ingredients: [
      line('Lentilles corail', 300, 'g', 'epicerie-salee'),
      line('Lait de coco', 400, 'ml', 'conserves'),
      line('Épinards frais', 300, 'g'),
    ],
    storage: { days: 4 },
  }),
  saumon: dish({
    name: 'Saumon, riz et brocoli',
    allergens: ['fish'],
    allergensNone: false,
    ingredients: [
      line('Saumon', 600, 'g', 'poissonnerie'),
      line('Brocoli', 1, 'piece'),
      line('Riz basmati', 300, 'g', 'epicerie-salee'),
    ],
    storage: { days: 2 },
  }),
  gratin: dish({
    name: 'Gratin de courge',
    allergens: ['milk'],
    allergensNone: false,
    dietaryTags: ['vegetarian'],
    ingredients: [line('Courge', 1, 'kg'), line('Crème', 200, 'ml', 'cremerie')],
  }),
  chili: dish({
    name: 'Chili sin carne',
    dietaryTags: ['vegan'],
    ingredients: [
      line('Haricots rouges', 400, 'g', 'conserves'),
      line('Piment', 1, 'piece', 'epices'),
    ],
  }),
  unverified: dish({ name: 'Boulettes maison', allergensVerifiedAt: null }),
};

export const ALL_DISHES = Object.values(DISHES);

export const allergies = (over: Partial<ClientAllergies> = {}): ClientAllergies => ({
  allergies: [],
  customAllergies: [],
  allergiesNone: true,
  allergiesDeclaredAt: new Date('2026-12-01T08:00:00Z'),
  ...over,
});

export const household = (over: Partial<Household> = {}): Household => ({
  allergies: allergies(),
  diets: [],
  avoid: [],
  favorites: [],
  spiceLevel: null,
  tastes: [],
  ...over,
});
