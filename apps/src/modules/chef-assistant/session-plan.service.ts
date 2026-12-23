import { Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { shortDay, tasteLabel } from '../meal-plans/memory/taste.rules';
import type { Taste } from '../meal-plans/memory/taste.rules';
import { tastesOf } from '../meal-plans/meal-plans.queries';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { kitchenView } from '../users/domain/kitchen.rules';
import { UsersService } from '../users/users.service';
import { type SessionPlan, sessionPlan } from './domain/session-plan.rules';

const bookingNotFound = () =>
  new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });

/** « Ce qu'Artemis retient » is open while there is a session to prepare or to cook. */
const PREPARING = ['confirmed', 'shopping', 'cooking'];

/** Where a note comes from, as the batch cooker reads it. */
const CHEF_SOURCE: Record<Taste['source'], (taste: Taste) => string> = {
  memo: () => 'son mémo',
  review: (taste) => `son avis du ${shortDay(taste.notedOn)}`,
  messages: () => 'ses messages',
  fridge: () => 'ses plats mangés à temps',
};

/** What the batch cooker has at hand for one prestation: the plan, the client's tastes. */
@Injectable()
export class SessionPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly lists: ShoppingListsService,
  ) {}

  async plan(clerkUserId: string, bookingId: string): Promise<SessionPlan> {
    const chef = await this.users.chefIdentity(clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, chefProfileId: chef.chefProfileId },
      select: { id: true },
    });
    if (!booking) throw bookingNotFound();
    return this.of(bookingId);
  }

  /** The plan of a prestation, from the recipes pinned to it. */
  async of(bookingId: string): Promise<SessionPlan> {
    const booking = await this.prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: {
        startsAt: true,
        endsAt: true,
        client: {
          select: {
            clientProfile: {
              select: { kitchenEquipment: true, kitchenEquipmentAt: true },
            },
          },
        },
      },
    });
    const recipes = await this.lists.pinRecipes(bookingId);
    const profile = booking.client.clientProfile;
    return sessionPlan(
      recipes.map(({ meal, recipe, portions }) => ({
        id: meal.id,
        name: meal.name,
        steps: recipe.steps,
        prepTime: meal.prepTime,
        cookTime: meal.cookTime,
        equipment: meal.equipment,
        portions,
      })),
      booking,
      profile && kitchenView(profile),
    );
  }

  /**
   * What Artemis remembers of this client, only when they agreed to it and only while a
   * session with them is ahead. Another batch cooker's dish is never named.
   */
  async tastes(clerkUserId: string, bookingId: string) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, chefProfileId: chef.chefProfileId },
      select: {
        status: true,
        clientId: true,
        client: { select: { clientProfile: { select: { tasteConsentAt: true } } } },
      },
    });
    if (!booking) throw bookingNotFound();
    const open =
      !!booking.client.clientProfile?.tasteConsentAt &&
      PREPARING.includes(booking.status);
    if (!open) return { shared: false, notes: [] };
    const tastes = await tastesOf(this.prisma, booking.clientId);
    const own = await this.prisma.meal.findMany({
      where: {
        id: { in: tastes.flatMap((taste) => taste.mealId ?? []) },
        chefProfileId: chef.chefProfileId,
      },
      select: { id: true },
    });
    const mine = new Set(own.map((meal) => meal.id));
    return {
      shared: true,
      notes: tastes
        .filter((taste) => !taste.mealId || mine.has(taste.mealId))
        .map((taste) => ({
          id: taste.id,
          label: tasteLabel(taste),
          from: CHEF_SOURCE[taste.source](taste),
        })),
    };
  }
}
