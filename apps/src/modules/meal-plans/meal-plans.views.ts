import { allergyLabels, checkable } from '../allergies/domain/allergies.rules';
import {
  bookingAmounts,
  type OfferRules,
  offerRules,
  shoppingFee,
  type SupplementRules,
  supplementsFor,
} from '../bookings/domain/pricing';
import { htOf } from '../payments/payouts/net-price';
import { DAY_MS, parisToday, weekdayOf, ymd } from '../../common/paris-time';
import {
  dishEstimate,
  menuEstimate,
  type PastRun,
  withinBudget,
} from './domain/estimate.rules';
import { fridgeUse, fromPantry } from './domain/fridge.rules';
import { minutesOf } from './domain/dish.rules';
import {
  dayOf,
  type Household,
  mainIngredients,
  pleases,
  safeFor,
} from './domain/menu.rules';
import { readPantry } from './domain/pantry.rules';
import type { PlanMeal, PlanRow } from './meal-plans.queries';

/** Why a dish cannot stay in the menu as it is. */
export type DishProblem = 'unavailable' | 'allergens_unverified' | 'allergen_conflict';

export function dishProblem(dish: PlanMeal, household: Household): DishProblem | null {
  if (dish.status !== 'published') return 'unavailable';
  if (!dish.allergensVerifiedAt) return 'allergens_unverified';
  // Never answered: nothing is known to conflict, the plan says `declared: false`.
  if (!household.allergies?.allergiesDeclaredAt) return null;
  return safeFor(dish, household) ? null : 'allergen_conflict';
}

/** A dish as the client reads it: no quantity, no step. */
export const planDishView = (
  dish: PlanMeal,
  estimate: ReturnType<typeof dishEstimate> = null,
) => ({
  id: dish.id,
  name: dish.name,
  description: dish.description,
  imageUrl: dish.imageUrl,
  category: dish.category,
  country: dish.country,
  mainIngredients: mainIngredients(dish),
  allergens: dish.allergens,
  totalMinutes: minutesOf(dish),
  /** What its groceries usually cost, from real receipts; null without enough. */
  groceriesEstimate: estimate,
});

/** The amounts of the menu as `POST /me/bookings` will price it. */
export function planPrice(plan: PlanRow, platform: SupplementRules, vatRateBps: number) {
  const offer = plan.serviceOffer;
  const rules: OfferRules = offerRules(offer, platform);
  const amounts = bookingAmounts(
    offer.priceCents,
    supplementsFor(
      {
        persons: plan.persons,
        portions: plan.items.map(() => plan.persons),
        extraMeals: 0,
        shoppingFeeCents: shoppingFee(offer, false),
        formule: false,
      },
      rules,
    ),
  );
  const htCents = htOf(amounts.amountTtc, vatRateBps);
  return {
    currency: offer.currency,
    htCents,
    vatRateBps,
    vatCents: amounts.amountTtc - htCents,
    ttcCents: amounts.amountTtc,
    afterTaxCreditCents: amounts.amountAfterTax,
    /** Inside the total, when the batch cooker shops. */
    shoppingFeeCents: amounts.shoppingFeeCents,
    extraPersonsCents: amounts.extraPersonsCents,
  };
}

/** The Monday the menu is for: next week's, or today's when it is a Monday. */
export function menuWeekStart(now: Date): string {
  const today = parisToday(now);
  const toMonday = (7 - weekdayOf(today)) % 7;
  return ymd(new Date(today.getTime() + toMonday * DAY_MS));
}

export function toPlanView(
  plan: PlanRow,
  context: {
    household: Household;
    uncheckedPreferences: string[];
    platform: SupplementRules;
    vatRateBps: number;
    runs: PastRun[];
    now: Date;
  },
) {
  const { household, runs } = context;
  const offer = plan.serviceOffer;
  const count = plan.items.length;
  const expected = offer.mealsIncluded;
  const missing = expected === null ? 0 : Math.max(0, expected - count);
  const items = plan.items.map((item, position) => ({
    id: item.id,
    position,
    day: dayOf(position, Math.max(count, expected ?? 0)),
    reason: item.reason,
    problem: dishProblem(item.meal, household),
    /** Outside the household's diets or dislikes: the client put it there knowingly. */
    offTaste: !pleases(item.meal, household),
    dish: planDishView(
      item.meal,
      offer.shoppingIncluded ? dishEstimate(runs, item.meal.id, plan.persons) : null,
    ),
  }));
  const declared = !!household.allergies?.allergiesDeclaredAt;
  const available =
    offer.isActive && plan.chefProfile.isActive && plan.chefProfile.isVerified;
  const groceriesEstimate = offer.shoppingIncluded
    ? menuEstimate(
        runs,
        plan.items.map((item) => item.meal.id),
        plan.persons,
      )
    : null;
  const fridge = fromPantry(readPantry(plan.pantry));
  return {
    id: plan.id,
    weekStart: menuWeekStart(context.now),
    persons: plan.persons,
    chef: {
      id: plan.chefProfile.id,
      displayName: plan.chefProfile.displayName,
      city: plan.chefProfile.city,
      avatarUrl: plan.chefProfile.user.avatarUrl,
      available,
    },
    offer: {
      id: offer.id,
      name: offer.name,
      mealsIncluded: expected,
      shoppingIncluded: offer.shoppingIncluded,
      durationMinutes: offer.durationMinutes,
    },
    items,
    missing,
    allergies: {
      declared,
      labels: allergyLabels(household.allergies),
      /** In the client's words, checked by name only: the batch cooker reads them. */
      toCheckWithChef: household.allergies ? checkable(household.allergies).text : [],
      respected: declared && items.every((item) => item.problem === null),
    },
    uncheckedPreferences: context.uncheckedPreferences,
    price: planPrice(plan, context.platform, context.vatRateBps),
    groceriesEstimate,
    groceriesBudget:
      plan.groceriesBudgetCents === null
        ? null
        : {
            maxCents: plan.groceriesBudgetCents,
            fits: withinBudget(groceriesEstimate, plan.groceriesBudgetCents),
          },
    /** What the client said is in their fridge, and what the menu leaves of it. */
    fridge: fridge.length
      ? fridgeUse(
          plan.items.map((item) => item.meal),
          fridge,
          plan.persons,
        ).map(({ item, state, left }) => ({ ...item, state, left }))
      : null,
    /** Everything is there to go on to the booking; it checks it all again. */
    ready:
      available &&
      declared &&
      count > 0 &&
      missing === 0 &&
      items.every((item) => item.problem === null),
    /** Prepared by Artemis on its own (Sunday): when, and what it left out. */
    prepared: plan.preparedAt ? { at: plan.preparedAt, leftOut: plan.leftOut } : null,
    updatedAt: plan.updatedAt,
  };
}
