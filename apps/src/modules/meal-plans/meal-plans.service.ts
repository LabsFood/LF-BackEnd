import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BookingStatus, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { menuRefusal } from '../allergies/domain/allergies.rules';
import { mealCountProblem } from '../bookings/domain/meal-count.rules';
import { supplementRulesInForce } from '../bookings/domain/pricing';
import {
  aggregate,
  fold,
  groupByAisle,
  type Line,
  roundLines,
  scale,
} from '../dishes/domain/recipes.rules';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { aislesInForce } from '../platform-settings/recipe-lists';
import { UsersService } from '../users/users.service';
import { swapsForBudget } from './domain/estimate.rules';
import {
  byKeeping,
  candidates,
  fillMenu,
  type Household,
  MAX_PLAN_ITEMS,
  type Picked,
} from './domain/menu.rules';
import {
  mergePantry,
  type PantryItem,
  readPantry,
  withPantry,
} from './domain/pantry.rules';
import {
  dishUnavailable,
  noMealPlan,
  noOtherDish,
  offerNotFound,
  planFull,
  planItemNotFound,
} from './meal-plans.errors';
import {
  cookedLately,
  householdOf,
  pastRunsOf,
  PLAN_INCLUDE,
  type PlanMeal,
  type PlanRow,
  publishedDishesOf,
  usualAtHome,
} from './meal-plans.queries';
import { planDishView, toPlanView } from './meal-plans.views';
import { likedFirst } from './memory/taste.rules';

/** Dishes in a menu when the offer leaves the count open. */
const DEFAULT_DISHES = 4;
/** Other dishes shown to replace one. */
const MAX_ALTERNATIVES = 12;

type Db = Prisma.TransactionClient;

export interface PlanUpdate {
  persons?: number;
  groceriesBudgetCents?: number | null;
}

export interface NewPlan {
  serviceOfferId: string;
  persons?: number;
  /** The dishes the client already chose; the rest is filled in. */
  mealIds?: string[];
}

/**
 * « Votre menu de la semaine »: one draft per client, filled from the dishes of the
 * batch cooker they chose, with what the household can and wants to eat. Nothing is
 * booked here: `POST /me/bookings` checks everything again and takes the plan over.
 */
@Injectable()
export class MealPlansService {
  private readonly logger = new Logger(MealPlansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
  ) {}

  /** The draft, or where to start: the batch cooker of the last session. */
  async current(clerkUserId: string) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.draft(clientId);
    return {
      plan: plan ? await this.view(plan, clientId) : null,
      lastSession: await this.lastSession(clientId),
    };
  }

  /** A new draft in place of the old one: another batch cooker, another offer. */
  async start(clerkUserId: string, input: NewPlan) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.startFor(clientId, input);
    return this.view(plan, clientId);
  }

  async startFor(
    clientId: string,
    input: NewPlan,
    /** Artemis prepares it by itself: how it is filled, and what it left out. */
    prepared?: {
      fill: (
        pool: PlanMeal[],
        count: number,
        recent: Set<string>,
        household: Household,
      ) => Picked[];
      leftOut: (dishes: PlanMeal[], household: Household) => string[];
    },
  ): Promise<PlanRow> {
    const offer = await this.prisma.serviceOffer.findFirst({
      where: {
        id: input.serviceOfferId,
        isActive: true,
        chefProfile: { isActive: true, isVerified: true },
      },
      select: { id: true, chefProfileId: true, mealsIncluded: true },
    });
    if (!offer) throw offerNotFound();
    const [{ household, persons }, dishes, recent, previous] = await Promise.all([
      householdOf(this.prisma, clientId),
      publishedDishesOf(this.prisma, offer.chefProfileId),
      cookedLately(this.prisma, clientId),
      this.prisma.mealPlan.findFirst({
        where: { clientId, bookingId: null },
        select: {
          persons: true,
          pantry: true,
          chefProfileId: true,
          groceriesBudgetCents: true,
        },
      }),
    ]);
    const chosen = (input.mealIds ?? []).map((id) => dishes.find((d) => d.id === id));
    if (chosen.some((dish) => !dish)) throw dishUnavailable();
    const kept = chosen as PlanMeal[];
    // The dishes the client names are checked as a booking would: refused, not dropped.
    const refusal = kept.length ? menuRefusal(household.allergies, kept) : null;
    if (refusal) throw refusal;
    const count = offer.mealsIncluded ?? Math.max(kept.length, DEFAULT_DISHES);
    if (kept.length > count) throw planFull(count);

    const pool = candidates(dishes, household);
    const picked = prepared
      ? prepared.fill(pool as PlanMeal[], count, recent, household)
      : fillMenu(pool, count, {
          kept,
          favorites: household.favorites,
          boost: likedFirst(household.tastes),
          recent,
        });
    const items = byKeeping([...kept.map((dish) => ({ dish, reason: null })), ...picked]);

    const plan = await this.locked(clientId, async (tx) => {
      await tx.mealPlan.deleteMany({ where: { clientId, bookingId: null } });
      return tx.mealPlan.create({
        data: {
          clientId,
          chefProfileId: offer.chefProfileId,
          serviceOfferId: offer.id,
          persons: input.persons ?? previous?.persons ?? persons,
          ...(prepared && {
            preparedAt: new Date(),
            leftOut: prepared.leftOut(dishes, household),
          }),
          groceriesBudgetCents:
            previous?.chefProfileId === offer.chefProfileId
              ? previous.groceriesBudgetCents
              : null,
          // What is in the kitchen does not change with the batch cooker, but it does
          // from one week to the next.
          pantry: (prepared ? [] : (previous?.pantry ?? [])) as Prisma.InputJsonValue,
          items: {
            create: items.map(({ dish, reason }, position) => ({
              mealId: dish.id,
              position,
              reason: reason?.slice(0, 160) ?? null,
            })),
          },
        },
        include: PLAN_INCLUDE,
      });
    });
    this.logger.log({
      event: 'meal_plan.started',
      planId: plan.id,
      chefProfileId: offer.chefProfileId,
      dishes: items.length,
    });
    return plan;
  }

  /**
   * The people, the groceries budget. A budget swaps the dearest dishes for others that
   * hold in it, as far as the batch cooker's real receipts can tell.
   */
  async update(clerkUserId: string, data: PlanUpdate) {
    return this.updateFor(await this.clientId(clerkUserId), data);
  }

  async updateFor(clientId: string, data: PlanUpdate) {
    await this.write(clientId, async (tx, plan) => {
      await tx.mealPlan.update({ where: { id: plan.id }, data });
    });
    const plan = await this.required(clientId);
    const budget = plan.groceriesBudgetCents;
    const fitted = budget === null ? null : await this.fitBudget(plan, clientId, budget);
    if (fitted?.swaps.length) {
      return this.swap(
        clientId,
        fitted.swaps.map((swap) => ({ itemId: swap.itemId, mealId: swap.in.id })),
      );
    }
    return this.view(plan, clientId);
  }

  /** The swaps that bring the groceries under the budget; null without an estimate. */
  async fitBudget(plan: PlanRow, clientId: string, budgetCents: number) {
    if (!plan.serviceOffer.shoppingIncluded) return null;
    const [runs, pool] = await Promise.all([
      pastRunsOf(this.prisma, plan.chefProfileId),
      this.others(plan, clientId),
    ]);
    const found = swapsForBudget(
      runs,
      plan.items.map((item) => item.meal),
      pool,
      plan.persons,
      budgetCents,
    );
    return (
      found && {
        fits: found.fits,
        swaps: found.swaps.map((swap) => ({
          itemId: plan.items.find((item) => item.mealId === swap.out.id)!.id,
          out: swap.out,
          in: swap.in,
        })),
      }
    );
  }

  /** Several dishes at once, all or none: what Artemis proposed and the client took. */
  async swapFor(clerkUserId: string, swaps: { itemId: string; mealId: string }[]) {
    return this.swap(await this.clientId(clerkUserId), swaps);
  }

  async swap(clientId: string, swaps: { itemId: string; mealId: string }[]) {
    const plan = await this.required(clientId);
    const [{ household }, dishes] = await Promise.all([
      householdOf(this.prisma, clientId),
      publishedDishesOf(this.prisma, plan.chefProfileId),
    ]);
    const wanted = swaps.map(({ mealId }) => dishes.find((dish) => dish.id === mealId));
    if (wanted.some((dish) => !dish)) throw dishUnavailable();
    const refusal = menuRefusal(household.allergies, wanted as PlanMeal[]);
    if (refusal) throw refusal;
    return this.change(clientId, async (tx, live) => {
      const next = live.items.map(
        (item) => swaps.find((swap) => swap.itemId === item.id)?.mealId ?? item.mealId,
      );
      if (swaps.some((swap) => !live.items.some((item) => item.id === swap.itemId))) {
        throw planItemNotFound();
      }
      if (new Set(next).size !== next.length) throw dishUnavailable();
      // Out then in: two dishes trading places never meet the unique index.
      const ids = swaps.map((swap) => swap.itemId);
      await tx.mealPlanItem.deleteMany({ where: { id: { in: ids } } });
      await tx.mealPlanItem.createMany({
        data: live.items
          .filter((item) => ids.includes(item.id))
          .map((item) => ({
            id: item.id,
            planId: live.id,
            position: item.position,
            mealId: swaps.find((swap) => swap.itemId === item.id)!.mealId,
          })),
      });
    });
  }

  /** What could take this dish's place: the same batch cooker, the same household. */
  async alternatives(clerkUserId: string, itemId?: string) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.required(clientId);
    if (itemId && !plan.items.some((item) => item.id === itemId)) {
      throw planItemNotFound();
    }
    const others = await this.others(plan, clientId);
    return { data: others.slice(0, MAX_ALTERNATIVES).map((dish) => planDishView(dish)) };
  }

  /** One dish for another: the one named, or the best one left. */
  async replace(clerkUserId: string, itemId: string, mealId?: string) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.required(clientId);
    const item = plan.items.find((i) => i.id === itemId);
    if (!item) throw planItemNotFound();
    const dish = await this.pick(plan, clientId, mealId, itemId);
    return this.change(clientId, async (tx) => {
      // The dish may have been replaced meanwhile (a double click): then nothing moves.
      const { count } = await tx.mealPlanItem.updateMany({
        where: { id: itemId, planId: plan.id, mealId: item.mealId },
        data: { mealId: dish.id, reason: null },
      });
      if (!count) throw planItemNotFound();
    });
  }

  async add(clerkUserId: string, mealId?: string) {
    return this.addFor(await this.clientId(clerkUserId), mealId);
  }

  async addFor(clientId: string, mealId?: string) {
    const plan = await this.required(clientId);
    const max = plan.serviceOffer.mealsIncluded ?? MAX_PLAN_ITEMS;
    if (plan.items.length >= max) throw planFull(max);
    const dish = await this.pick(plan, clientId, mealId);
    return this.change(clientId, async (tx, live) => {
      if (live.items.length >= max) throw planFull(max);
      await tx.mealPlanItem.create({
        data: { planId: live.id, mealId: dish.id, position: live.items.length },
      });
    });
  }

  async remove(clerkUserId: string, itemId: string) {
    return this.removeFor(await this.clientId(clerkUserId), itemId);
  }

  async removeFor(clientId: string, itemId: string) {
    return this.change(clientId, async (tx, plan) => {
      if (!plan.items.some((item) => item.id === itemId)) throw planItemNotFound();
      await tx.mealPlanItem.delete({ where: { id: itemId } });
      const left = plan.items.filter((item) => item.id !== itemId);
      for (const [position, item] of left.entries()) {
        if (item.position === position) continue;
        await tx.mealPlanItem.update({ where: { id: item.id }, data: { position } });
      }
    });
  }

  /**
   * The groceries of the menu, before anything is booked: the recipes scaled to the
   * people and added up, never dish by dish (a recipe stays the batch cooker's).
   */
  async groceries(clerkUserId: string) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.required(clientId);
    return this.groceriesView(plan, clientId);
  }

  async setPantry(clerkUserId: string, items: PantryItem[]) {
    const clientId = await this.clientId(clerkUserId);
    const plan = await this.savePantry(clientId, items);
    return this.groceriesView(plan, clientId);
  }

  /** `newFridge`: these are the whole fridge, what it held before is gone. */
  async savePantry(
    clientId: string,
    items: PantryItem[],
    newFridge = false,
  ): Promise<PlanRow> {
    await this.write(clientId, async (tx, plan) => {
      const stored = readPantry(plan.pantry).filter(
        (item) => !newFridge || item.source !== 'fridge',
      );
      const pantry = mergePantry(stored, items);
      await tx.mealPlan.update({
        where: { id: plan.id },
        data: { pantry: pantry as unknown as Prisma.InputJsonValue },
      });
    });
    return this.required(clientId);
  }

  async clientId(clerkUserId: string): Promise<string> {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    return user.id;
  }

  async required(clientId: string): Promise<PlanRow> {
    const plan = await this.draft(clientId);
    if (!plan) throw noMealPlan();
    return plan;
  }

  draft(clientId: string, db: Db = this.prisma): Promise<PlanRow | null> {
    return db.mealPlan.findFirst({
      where: { clientId, bookingId: null },
      include: PLAN_INCLUDE,
    });
  }

  async view(plan: PlanRow, clientId: string) {
    const [{ household, uncheckedPreferences }, platform, runs] = await Promise.all([
      householdOf(this.prisma, clientId),
      supplementRulesInForce(this.prisma),
      plan.serviceOffer.shoppingIncluded
        ? pastRunsOf(this.prisma, plan.chefProfileId)
        : Promise.resolve([]),
    ]);
    return toPlanView(plan, {
      household,
      uncheckedPreferences,
      platform,
      vatRateBps: saleVatRateBps(this.config),
      runs,
      now: new Date(),
    });
  }

  /** Every line of the menu's groceries, rounded once, the batch cooker's own marked. */
  linesOf(plan: PlanRow, dishes = plan.items.map((item) => item.meal)): Line[] {
    const staples = new Set(plan.chefProfile.pantryStaples.map(fold));
    return roundLines(
      aggregate(
        dishes.flatMap((dish) => scale(dish.ingredients, dish.portions, plan.persons)),
      ),
    ).map((line) =>
      staples.has(fold(line.name)) ? { ...line, providedByChef: true } : line,
    );
  }

  private async groceriesView(plan: PlanRow, clientId: string) {
    const [aisles, usual, view] = await Promise.all([
      aislesInForce(this.prisma),
      usualAtHome(this.prisma, clientId),
      this.view(plan, clientId),
    ]);
    const lines = withPantry(this.linesOf(plan), readPantry(plan.pantry), usual);
    const label = new Map(aisles.map((aisle) => [aisle.code, aisle.label]));
    return {
      plan: view,
      groups: groupByAisle(
        lines.filter((line) => !line.providedByChef),
        aisles.map((aisle) => aisle.code),
      ).map((group) => ({
        ...group,
        label: label.get(group.aisle) ?? 'Autres produits',
      })),
      providedByChef: lines
        .filter((line) => line.providedByChef)
        .map(({ name, qty, unit }) => ({ name, qty, unit })),
      /** Ticked for the client from their past lists: they can untick them. */
      fromHistory: lines.filter((line) => line.haveFrom === 'history').length,
    };
  }

  /** The batch cooker's dishes that suit the household and are not in the menu. */
  async others(plan: PlanRow, clientId: string): Promise<PlanMeal[]> {
    const [{ household }, dishes, recent] = await Promise.all([
      householdOf(this.prisma, clientId),
      publishedDishesOf(this.prisma, plan.chefProfileId),
      cookedLately(this.prisma, clientId),
    ]);
    const taken = new Set(plan.items.map((item) => item.mealId));
    const pool = candidates(
      dishes.filter((dish) => !taken.has(dish.id)),
      household,
    );
    return fillMenu(pool, pool.length, {
      favorites: household.favorites,
      boost: likedFirst(household.tastes),
      recent,
    }).map((picked) => picked.dish as PlanMeal);
  }

  private async pick(
    plan: PlanRow,
    clientId: string,
    mealId?: string,
    replacing?: string,
  ): Promise<PlanMeal> {
    if (!mealId) {
      const [best] = await this.others(plan, clientId);
      if (!best) throw noOtherDish();
      return best;
    }
    const taken = plan.items.some(
      (item) => item.mealId === mealId && item.id !== replacing,
    );
    const [{ household }, dishes] = await Promise.all([
      householdOf(this.prisma, clientId),
      publishedDishesOf(this.prisma, plan.chefProfileId),
    ]);
    const dish = dishes.find((d) => d.id === mealId);
    if (!dish || taken) throw dishUnavailable();
    const refusal = menuRefusal(household.allergies, [dish]);
    if (refusal) throw refusal;
    return dish;
  }

  async lastSession(clientId: string) {
    const last = await this.prisma.booking.findFirst({
      where: {
        clientId,
        status: { in: [BookingStatus.delivered, BookingStatus.completed] },
        serviceOffer: {
          isActive: true,
          chefProfile: { isActive: true, isVerified: true },
        },
        // A custom prestation has a hidden offer nobody can book again.
        quote: { is: null },
      },
      orderBy: { startsAt: 'desc' },
      select: {
        id: true,
        startsAt: true,
        persons: true,
        serviceOffer: {
          select: { id: true, name: true, mealsIncluded: true },
        },
        chefProfile: {
          select: {
            id: true,
            displayName: true,
            city: true,
            user: { select: { avatarUrl: true } },
          },
        },
        bookingMeals: {
          select: { meal: { select: { id: true, name: true, status: true } } },
        },
      },
    });
    if (!last?.serviceOffer) return null;
    const dishes = last.bookingMeals.map((line) => line.meal);
    const { user, ...chef } = last.chefProfile;
    return {
      bookingId: last.id,
      startsAt: last.startsAt,
      persons: last.persons,
      offer: last.serviceOffer,
      chef: { ...chef, avatarUrl: user.avatarUrl },
      dishes: dishes.map(({ id, name }) => ({ id, name })),
      /** The same menu can be booked again as it was. */
      repeatable:
        dishes.length > 0 &&
        dishes.every((dish) => dish.status === 'published') &&
        !mealCountProblem(last.serviceOffer.mealsIncluded, dishes.length, 0),
    };
  }

  private async change(clientId: string, work: (tx: Db, plan: PlanRow) => Promise<void>) {
    await this.write(clientId, work);
    return this.view(await this.required(clientId), clientId);
  }

  private write(clientId: string, work: (tx: Db, plan: PlanRow) => Promise<void>) {
    return this.locked(clientId, async (tx) => {
      const plan = await this.draft(clientId, tx);
      if (!plan) throw noMealPlan();
      await work(tx, plan);
      await tx.mealPlan.update({
        where: { id: plan.id },
        data: { updatedAt: new Date() },
      });
    });
  }

  /** One change at a time per client: two clicks never write two menus. */
  private locked<T>(clientId: string, work: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`meal_plan:${clientId}`}))`;
      return work(tx);
    });
  }
}
