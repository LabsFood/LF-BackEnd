import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { MealStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  alertedDishes,
  bookedDish,
  CLIENT_ALLERGY_SELECT,
  checkable,
  conflicts,
  DISH_ALLERGEN_SELECT,
  menuRefusal,
} from '../allergies/domain/allergies.rules';
import { householdPortions } from '../dishes/domain/recipes.rules';
import { NotificationsService } from '../notifications/notifications.service';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { BookingAlertsService } from './booking-alerts.service';
import { Audience } from './bookings.views';
import { BookingMealDto, ReplaceMealDto } from './dto/bookings.dto';
import { BookingAccessService } from './booking-access.service';
import { DEFAULT_PORTIONS, notFound, invalid } from './bookings.shared';

/**
 * The dishes of a booking: which can be chosen, the client's allergies, the dish that
 * replaces a conflicting one, and the shopping list that follows.
 */
@Injectable()
export class BookingMenuService {
  private readonly logger = new Logger(BookingMenuService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lists: ShoppingListsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly alerts: BookingAlertsService,
    private readonly access: BookingAccessService,
  ) {}

  /** The batch cooker's published dishes, or Lab's Food's own. */
  async assertMeals(chefProfileId: string, meals: BookingMealDto[]) {
    const found = await this.prisma.meal.count({
      where: {
        id: { in: meals.map((meal) => meal.mealId) },
        status: MealStatus.published,
        OR: [{ chefProfileId }, { chefProfileId: null, offeredToChefProfileId: null }],
      },
    });
    if (found !== meals.length) {
      throw invalid(
        'Each dish must be a published dish of this batch cooker or of Lab’s Food.',
        'MEAL_UNAVAILABLE',
      );
    }
  }

  /**
   * Recettes lot 1: no menu until the client declared their allergies. A dish whose
   * allergens are not verified, or that holds one of the client's, is refused until
   * the client accepts it (`fresh`, decision of 29/11) or already did (`kept`). For
   * every caller, admins included: it is the client's health, not a permission.
   * Answers when each alerted dish was accepted.
   */
  async assertAllergies(
    clientId: string,
    mealIds: string[],
    extra: string[],
    accepted: {
      fresh?: string[];
      kept?: {
        mealId: string;
        allergyAckAt: Date | null;
        allergensSnapshot: string[];
      }[];
      now?: Date;
    } = {},
  ): Promise<Map<string, Date>> {
    const [client, rows] = await Promise.all([
      this.prisma.clientProfile.findUnique({
        where: { userId: clientId },
        select: CLIENT_ALLERGY_SELECT,
      }),
      this.prisma.meal.findMany({
        where: { id: { in: mealIds } },
        select: DISH_ALLERGEN_SELECT,
      }),
    ]);
    const now = accepted.now ?? new Date();
    const kept = new Map(accepted.kept?.map((line) => [line.mealId, line]));
    const dishes = rows.map((dish) => {
      const line = kept.get(dish.id);
      if (accepted.fresh?.includes(dish.id)) {
        return { ...dish, ack: { at: now, allergens: dish.allergens } };
      }
      return line?.allergyAckAt ? bookedDish({ ...line, meal: dish }) : dish;
    });
    const refusal = menuRefusal(client, dishes, extra);
    if (refusal) throw refusal;
    const alerted = new Set(client ? alertedDishes(client, dishes, extra) : []);
    return new Map(
      dishes.flatMap((dish): [string, Date][] =>
        'ack' in dish && dish.ack && alerted.has(dish.id) ? [[dish.id, dish.ack.at]] : [],
      ),
    );
  }

  /** The proof that the client was warned. Never the dish nor the allergen: health data. */
  recordAllergyAck(userId: string, bookingId: string) {
    return this.audit.record({
      actorType: 'client',
      actorUserId: userId,
      action: 'booking.allergy_acknowledged',
      subjectType: 'booking',
      subjectId: bookingId,
    });
  }

  async householdPortions(clientId: string, meals: BookingMealDto[]) {
    if (meals.every((meal) => meal.portions != null)) return DEFAULT_PORTIONS;
    const household = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: { householdAdults: true, householdKids: true },
    });
    return household
      ? householdPortions(household.householdAdults, household.householdKids)
      : DEFAULT_PORTIONS;
  }

  /**
   * R41: an allergy declared after the menu was validated puts a dish in conflict.
   * The client swaps that dish for another, whatever the status (a frozen menu
   * included, lot 3); only a dish in conflict, and only for a safe one. Since MajorD
   * 06/12 the batch cooker no longer does it: it is the client's booking. They suggest
   * a dish in the thread, and are alerted when the client has chosen.
   */
  async replaceConflictingMeal(
    role: Audience,
    clerkUserId: string,
    id: string,
    dto: ReplaceMealDto,
  ) {
    const caller = await this.access.caller(role, clerkUserId);
    if (caller.role === 'chef') {
      throw new ForbiddenException({
        code: 'CLIENT_CHOOSES_DISH',
        message:
          'The client chooses the replacing dish: suggest one in the conversation.',
      });
    }
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.access.scope(caller) },
      select: {
        status: true,
        clientId: true,
        startsAt: true,
        concludedAt: true,
        createdAt: true,
        chefProfileId: true,
        quote: { select: { allergies: true } },
        bookingMeals: {
          select: {
            portions: true,
            meal: { select: { ...DISH_ALLERGEN_SELECT, name: true } },
          },
        },
      },
    });
    if (!booking) throw notFound();
    if (['cancelled', 'completed', 'delivered'].includes(booking.status)) {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'This prestation is over: its dishes no longer change.',
      });
    }
    const client = await this.prisma.clientProfile.findUnique({
      where: { userId: booking.clientId },
      select: CLIENT_ALLERGY_SELECT,
    });
    const extra = booking.quote?.allergies ?? [];
    const dishes = booking.bookingMeals.map((row) => row.meal);
    const clashing = client ? conflicts(checkable(client, extra).codes, dishes) : [];
    const from = booking.bookingMeals.find((row) => row.meal.id === dto.from);
    if (!from || !clashing.some((c) => c.mealId === dto.from)) {
      throw invalid(
        'Only a dish in conflict with the client’s allergies is replaced here.',
      );
    }
    if (dishes.some((dish) => dish.id === dto.to)) {
      throw invalid('This dish is already on the menu.');
    }
    await this.assertMeals(booking.chefProfileId, [{ mealId: dto.to }]);
    // The new dish alone: another dish still in conflict is replaced in its own turn.
    await this.assertAllergies(booking.clientId, [dto.to], extra);

    // Allowed on a frozen menu (lot 1, R41): only the dish in conflict moves, and the
    // new one is pinned at once (lot 3, LF-0268).
    await this.prisma.$transaction(async (tx) => {
      await tx.bookingMeal.delete({
        where: { bookingId_mealId: { bookingId: id, mealId: dto.from } },
      });
      await tx.bookingMeal.create({
        data: { bookingId: id, mealId: dto.to, portions: from.portions },
      });
      await this.lists.pinRecipes(id, { db: tx });
    });
    this.logger.log({
      event: 'booking.allergy_meal_replaced',
      bookingId: id,
      chefProfileId: booking.chefProfileId,
      by: caller.role,
    });
    await this.refreshList(id, booking);
    // The batch cooker shops and cooks this menu: they hear of it at once (MajorD 06/12).
    const to = await this.prisma.meal.findUnique({
      where: { id: dto.to },
      select: { name: true },
    });
    await this.alerts
      .alert('chef', 'booking.meal_replaced', id, {
        by: caller.role === 'admin' ? 'admin' : 'client',
        mealFrom: from.meal.name,
        mealTo: to?.name,
      })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'booking.meal_alert_failed', bookingId: id },
          stackOf(error),
        ),
      );
    return this.access.view(caller, id);
  }

  async refreshList(
    id: string,
    booking: {
      clientId: string;
      startsAt: Date;
      concludedAt: Date | null;
      createdAt: Date;
    },
  ) {
    try {
      const version = await this.lists.refreshAfterMenuChange(
        id,
        shoppingDeadline(booking),
      );
      if (version === null) return;
      this.logger.log({
        event: 'shopping_list.resent_after_menu_change',
        bookingId: id,
        version,
      });
      await this.notifications.notify(booking.clientId, 'shopping_list.updated', {
        type: 'booking',
        id,
      });
      await this.lists.announce(id, [booking.clientId]);
    } catch (error) {
      this.logger.error(
        { event: 'booking.shopping_list_not_rebuilt', bookingId: id },
        stackOf(error),
      );
    }
  }

  /**
   * Recettes lot 4 (LF-0283): after a change of dishes the shopping list is
   * recomputed, and sent again to a client who already had one, who is told.
   * Best-effort: the menu is written, a list that failed is rebuilt on next use.
   */
  /**
   * Once delivered, the batch cooker is asked to keep or drop the express dishes
   * written for the custom request of this prestation (decision of 15/11). In the
   * application only. Best-effort: the delivery stands either way.
   */
  async askExpressDecision(id: string) {
    try {
      const pending = await this.prisma.bookingMeal.count({
        where: {
          bookingId: id,
          meal: { expressQuoteId: { not: null }, expressDecision: null },
        },
      });
      if (pending === 0) return;
      const chef = await this.prisma.booking.findUnique({
        where: { id },
        select: { chefProfile: { select: { userId: true } } },
      });
      if (!chef?.chefProfile) return;
      await this.notifications.notify(chef.chefProfile.userId, 'express_dish.decide', {
        type: 'booking',
        id,
      });
    } catch (error) {
      this.logger.error(
        { event: 'booking.express_decision_not_asked', bookingId: id },
        stackOf(error),
      );
    }
  }
}
