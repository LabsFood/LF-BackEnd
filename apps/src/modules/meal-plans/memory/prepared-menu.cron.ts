import { jobFailed, MonitoredCron } from '../../../common/jobs/monitored-cron';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { stackOf } from '../../../common/logging/app-logger';
import { runInJobContext } from '../../../common/logging/request-context';
import { DAY_MS, parisToday } from '../../../common/paris-time';
import { BookingStatus } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { MealPlansService } from '../meal-plans.service';
import { type Dated, leftOut, preparedMenu } from './prepared-menu.rules';
import { TasteMemoryService } from './taste-memory.service';

const COOKED: BookingStatus[] = [BookingStatus.delivered, BookingStatus.completed];
/** Someone who has not booked for longer is not written to every Sunday. */
const ACTIVE_DAYS = 60;
/** A menu the client is working on is theirs: never replaced under this age. */
const OWN_DRAFT_DAYS = 14;
/** A session in the coming days: the week is already taken care of. */
const COVERED_DAYS = 9;
const BATCH = 500;

/**
 * « Le menu qui se souvient »: every Sunday morning, what is new about each active client
 * is read, then next week's menu is prepared with their last batch cooker and announced
 * in the application (never by e-mail). Nothing is booked.
 *
 * Safe on several replicas: a client is claimed by an UPDATE of `menu_prepared_on`. One
 * that fails after the claim is logged and waits for next Sunday.
 */
@Injectable()
export class PreparedMenuCron {
  private readonly logger = new Logger(PreparedMenuCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: MealPlansService,
    private readonly memory: TasteMemoryService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron('0 8 * * 0', { name: 'prepared-menus', timeZone: 'Europe/Paris' })
  @MonitoredCron('prepared-menus', {
    checkinMargin: 30,
    maxRuntime: 120,
    failureIssueThreshold: 1,
  })
  handle(): Promise<number> {
    return runInJobContext('prepared-menus', () => this.run());
  }

  async run(now = new Date()): Promise<number> {
    const clients = await this.prisma.clientProfile.findMany({
      where: {
        // Without an answer on allergies no menu can be prepared (fail-closed).
        allergiesDeclaredAt: { not: null },
        OR: [{ menuPreparedOn: null }, { menuPreparedOn: { lt: parisToday(now) } }],
        user: {
          deletedAt: null,
          // A regular client gets their menu with the session to confirm.
          bookingSeries: { none: { endedAt: null } },
          bookingsAsClient: {
            some: {
              status: { in: COOKED },
              startsAt: { gt: new Date(now.getTime() - ACTIVE_DAYS * DAY_MS) },
            },
            none: {
              status: { notIn: [...COOKED, BookingStatus.cancelled] },
              startsAt: {
                gt: now,
                lt: new Date(now.getTime() + COVERED_DAYS * DAY_MS),
              },
            },
          },
        },
      },
      select: { userId: true },
      orderBy: { userId: 'asc' },
      take: BATCH,
    });
    let prepared = 0;
    for (const { userId } of clients) {
      try {
        if (await this.prepare(userId, now)) prepared += 1;
      } catch (error) {
        jobFailed(error);
        this.logger.error(
          { event: 'prepared_menu.failed', clientId: userId },
          stackOf(error),
        );
      }
    }
    this.logger.log({
      event: 'prepared_menu.run',
      clients: clients.length,
      prepared,
      truncated: clients.length === BATCH,
    });
    return prepared;
  }

  /** One client's menu; `false` when there is nothing to prepare. */
  async prepare(clientId: string, now = new Date()): Promise<boolean> {
    const { count } = await this.prisma.clientProfile.updateMany({
      where: {
        userId: clientId,
        OR: [{ menuPreparedOn: null }, { menuPreparedOn: { lt: parisToday(now) } }],
      },
      data: { menuPreparedOn: parisToday(now) },
    });
    if (!count) return false;
    await this.memory.learn(clientId, now);

    const draft = await this.plans.draft(clientId);
    // Untouched since Artemis prepared it, or left aside for long: it can be renewed.
    const theirs =
      draft &&
      (!draft.preparedAt ||
        draft.updatedAt.getTime() - draft.preparedAt.getTime() > 60_000) &&
      now.getTime() - draft.updatedAt.getTime() < OWN_DRAFT_DAYS * DAY_MS;
    if (theirs) return false;

    const last = await this.plans.lastSession(clientId);
    if (!last) return false;
    const cooked = new Set(
      (
        await this.prisma.bookingMeal.findMany({
          where: { booking: { clientId, status: { in: COOKED } } },
          select: { mealId: true },
          distinct: ['mealId'],
        })
      ).map((row) => row.mealId),
    );
    try {
      const plan = await this.plans.startFor(
        clientId,
        { serviceOfferId: last.offer.id, persons: last.persons ?? undefined },
        {
          fill: (pool, count, recent, household) =>
            preparedMenu(pool as Dated[], count, {
              household,
              recent,
              cooked,
              chefName: last.chef.displayName,
              now,
            }),
          leftOut: (dishes, household) => leftOut(dishes, household, cooked),
        },
      );
      const wanted = plan.serviceOffer.mealsIncluded ?? 1;
      if (plan.items.length < wanted) {
        // Not enough dishes suit them: an unfinished menu is not news.
        await this.prisma.mealPlan.deleteMany({
          where: { id: plan.id, bookingId: null },
        });
        return false;
      }
      await this.notifications.notify(clientId, 'meal_plan.ready', {
        type: 'meal_plan',
        id: plan.id,
      });
      return true;
    } catch (error) {
      // The offer or the batch cooker is gone meanwhile: nothing to prepare.
      if (error instanceof HttpException) return false;
      throw error;
    }
  }
}
