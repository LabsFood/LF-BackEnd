import type { DishWish } from '../domain/menu.rules';
import type { FridgeItem } from '../domain/request.rules';
import type { householdOf, PlanMeal, PlanRow } from '../meal-plans.queries';
import type { planDishView } from '../meal-plans.views';

/** One dish swapped, as the bubble shows it. */
export interface ShownChange {
  day: string | null;
  before: string | null;
  dish: ReturnType<typeof planDishView>;
}

/** Asked before it is done: the client's click sends `swaps` back as they are. */
export interface Proposal {
  swaps: { itemId: string; mealId: string }[];
  accept: string;
  decline: string;
  /** What Artemis says when the client declines. */
  declined: string[];
}

/** A whole menu, shown before it replaces anything. */
export interface MenuDraft {
  kind: 'wishes' | 'fridge';
  dishes: { mealId: string; name: string; why: string }[];
  /** Every product of the fridge is used up. */
  allUsed: boolean;
}

/** Red card: nothing goes in the profile before the client confirms. */
export interface AllergyCard {
  codes: string[];
  custom: string[];
  labels: string[];
  /** Dishes of the menu that hold it. */
  dishes: string[];
  /** The text to accept with it: health data is never stored without. */
  consent: { version: string; text: string };
  /** The message asked for something else: send it again once this is answered. */
  more: boolean;
}

/** One bubble. `**` marks the words in bold. Nothing of it is stored. */
export interface AssistantReply {
  paragraphs: string[];
  changes: ShownChange[];
  allergy: AllergyCard | null;
  proposal: Proposal | null;
  menu: MenuDraft | null;
  /** A fridge read on a photo, for the client to check before anything is done. */
  fridge: FridgeItem[] | null;
  /** An allergen left out as a taste: one click makes it an allergy. */
  maybeAllergy: { codes: string[]; labels: string[] } | null;
  planChanged: boolean;
}

export const blankReply = (): AssistantReply => ({
  paragraphs: [],
  changes: [],
  allergy: null,
  proposal: null,
  menu: null,
  fridge: null,
  maybeAllergy: null,
  planChanged: false,
});

/** Everything an answer is made from, read once. */
export interface Context {
  clientId: string;
  plan: PlanRow;
  household: Awaited<ReturnType<typeof householdOf>>['household'];
  /** Every dish the household can be offered, best first. */
  pool: PlanMeal[];
  recent: Set<string>;
  /** The batch cooker's first name. */
  chef: string;
}

export const mergeWishes = (a: DishWish, b: DishWish): DishWish => ({
  diets: [...new Set([...(a.diets ?? []), ...(b.diets ?? [])])],
  include: a.include ?? [],
  exclude: [...(a.exclude ?? []), ...(b.exclude ?? [])],
  allergens: [...(a.allergens ?? []), ...(b.allergens ?? [])],
  maxMinutes: a.maxMinutes ?? b.maxMinutes ?? null,
  mild: !!a.mild || !!b.mild,
  forKids: !!a.forKids || !!b.forKids,
});
