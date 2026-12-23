import { BookingStatus, MealStatus, type Prisma } from '../../generated/prisma/client';
import {
  CLIENT_ALLERGY_SELECT,
  DISH_ALLERGEN_SELECT,
} from '../allergies/domain/allergies.rules';
import { OFFER_SUPPLEMENTS_SELECT } from '../bookings/domain/pricing';
import type { ClientMark } from '../shopping-lists/domain/shopping-list.rules';
import { readPreferences } from './domain/diets.rules';
import type { PastRun } from './domain/estimate.rules';
import type { Household } from './domain/menu.rules';
import { type PastList, usuallyAtHome } from './domain/pantry.rules';
import type { Taste, TasteKind, TasteSource } from './memory/taste.rules';

type Db = Prisma.TransactionClient;

/** What the planner reads of a dish. Never its steps. */
export const PLAN_DISH_SELECT = {
  ...DISH_ALLERGEN_SELECT,
  name: true,
  description: true,
  category: true,
  country: true,
  imageUrl: true,
  customAllergens: true,
  dietaryTags: true,
  declaredDiets: true,
  classification: true,
  profiles: true,
  ingredients: true,
  storage: true,
  portions: true,
  prepTime: true,
  cookTime: true,
  isFeatured: true,
  publishedAt: true,
  status: true,
} as const satisfies Prisma.MealSelect;

export const PLAN_INCLUDE = {
  items: {
    orderBy: { position: 'asc' },
    include: { meal: { select: PLAN_DISH_SELECT } },
  },
  chefProfile: {
    select: {
      id: true,
      userId: true,
      displayName: true,
      city: true,
      isActive: true,
      isVerified: true,
      pantryStaples: true,
      user: { select: { avatarUrl: true } },
    },
  },
  serviceOffer: {
    select: {
      id: true,
      name: true,
      isActive: true,
      priceCents: true,
      currency: true,
      durationMinutes: true,
      mealsIncluded: true,
      shoppingIncluded: true,
      shoppingFeeCents: true,
      ...OFFER_SUPPLEMENTS_SELECT,
    },
  },
} as const satisfies Prisma.MealPlanInclude;

export type PlanRow = Prisma.MealPlanGetPayload<{ include: typeof PLAN_INCLUDE }>;
export type PlanMeal = PlanRow['items'][number]['meal'];

/** A batch cooker's published dishes, the express ones apart: what a menu is made of. */
export const publishedDishesOf = (db: Db, chefProfileId: string): Promise<PlanMeal[]> =>
  db.meal.findMany({
    where: { chefProfileId, status: MealStatus.published },
    orderBy: { name: 'asc' },
    select: PLAN_DISH_SELECT,
  });

/** What Artemis remembers of the client, the most recent first. */
export async function tastesOf(db: Db, clientId: string): Promise<Taste[]> {
  const notes = await db.clientTasteNote.findMany({
    where: { clientId, forgottenAt: null },
    orderBy: [{ notedOn: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      source: true,
      kind: true,
      label: true,
      mealId: true,
      phrase: true,
      rating: true,
      notedOn: true,
      meal: { select: { name: true } },
      chefProfile: { select: { displayName: true } },
    },
  });
  return notes.map(({ chefProfile, meal, source, kind, ...note }) => ({
    ...note,
    source: source as TasteSource,
    kind: kind as TasteKind,
    dishName: meal?.name ?? null,
    chefName: chefProfile?.displayName ?? null,
  }));
}

/** The household as the rules read it, plus what the screens say of it. */
export async function householdOf(db: Db, clientId: string) {
  const tastes = await tastesOf(db, clientId);
  const profile = await db.clientProfile.findUnique({
    where: { userId: clientId },
    select: {
      ...CLIENT_ALLERGY_SELECT,
      dietaryPreferences: true,
      dislikes: true,
      favorites: true,
      spiceLevel: true,
      householdAdults: true,
      householdKids: true,
    },
  });
  const { diets, avoid, unchecked } = readPreferences(profile?.dietaryPreferences ?? []);
  const household: Household = {
    allergies: profile,
    diets,
    avoid: [...avoid, ...(profile?.dislikes ?? [])],
    favorites: profile?.favorites ?? [],
    spiceLevel: profile?.spiceLevel ?? null,
    tastes,
  };
  return {
    household,
    preferences: profile?.dietaryPreferences ?? [],
    uncheckedPreferences: unchecked,
    persons: Math.max(
      1,
      Math.ceil((profile?.householdAdults ?? 1) + (profile?.householdKids ?? 0) / 2),
    ),
  };
}

const PAST_LISTS = 8;

/** The client's last shopping lists, to know what is always in their kitchen. */
export async function usualAtHome(db: Db, clientId: string): Promise<string[]> {
  const lists = await db.shoppingList.findMany({
    where: {
      version: { gt: 0 },
      booking: { clientId, status: { not: BookingStatus.cancelled } },
    },
    orderBy: { sentAt: 'desc' },
    take: PAST_LISTS,
    select: { sentLines: true, clientMarks: true },
  });
  return usuallyAtHome(
    lists.map((list): PastList => ({
      lines: (list.sentLines ?? []) as unknown as { name: string }[],
      marks: (list.clientMarks ?? []) as unknown as ClientMark[],
    })),
  );
}

const PAST_RUNS = 30;

/** The batch cooker's past sessions with their real receipts. */
export async function pastRunsOf(db: Db, chefProfileId: string): Promise<PastRun[]> {
  const runs = await db.groceryRun.findMany({
    where: { receiptsTotalCents: { gt: 0 }, booking: { chefProfileId } },
    orderBy: { receiptsSubmittedAt: 'desc' },
    take: PAST_RUNS,
    select: {
      receiptsTotalCents: true,
      booking: { select: { bookingMeals: { select: { mealId: true, portions: true } } } },
    },
  });
  return runs.map((run) => ({
    receiptsCents: run.receiptsTotalCents ?? 0,
    portions: run.booking.bookingMeals.reduce((sum, meal) => sum + meal.portions, 0),
    mealIds: run.booking.bookingMeals.map((meal) => meal.mealId),
  }));
}

/** The dishes of the client's last two sessions: proposed last. */
export async function cookedLately(db: Db, clientId: string): Promise<Set<string>> {
  const bookings = await db.booking.findMany({
    where: { clientId, status: { in: ['delivered', 'completed'] } },
    orderBy: { startsAt: 'desc' },
    take: 2,
    select: { bookingMeals: { select: { mealId: true } } },
  });
  return new Set(bookings.flatMap((b) => b.bookingMeals.map((meal) => meal.mealId)));
}
