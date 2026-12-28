import { Injectable } from '@nestjs/common';

import { DAY_MS, parisMinute, parisToday } from '../../common/paris-time';
import { BookingStatus, type ChefDocumentType } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { requestStateWhere } from '../bookings/domain/booking-request.rules';
import { chefShops } from '../bookings/domain/contract.rules';
import {
  DOCUMENT_LABEL,
  EXPIRING_DOCUMENT_TYPES,
} from '../chef-onboarding/domain/chef-onboarding.rules';
import { readMandateRules } from '../groceries/domain/groceries.rules';
import { shortName } from '../messaging/domain/messaging.rules';
import { AWAITING_CHEF } from '../quotes/domain/quote.rules';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { UsersService } from '../users/users.service';
import type { ChefIdentity } from '../users/users.types';
import {
  documentsToRenew,
  LIST_NOTICE_DAYS,
  orderTasks,
  task,
  type Task,
} from './domain/today.rules';
import { SessionPlanService } from './session-plan.service';

const CLIENT = { select: { fullName: true } } as const;
const HOUR_MS = 3_600_000;

/** « Aujourd'hui »: read from what the platform already knows, nothing is stored. */
@Injectable()
export class TodayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly plans: SessionPlanService,
  ) {}

  async mine(clerkUserId: string, now = new Date()) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const [tasks, session] = await Promise.all([
      Promise.all([
        this.requests(chef, now),
        this.reschedules(chef, now),
        this.messages(chef),
        this.quotes(chef),
        this.lists(chef, now),
        this.receipts(chef, now),
        this.toClose(chef, now),
        this.documents(chef, now),
      ]),
      this.nextSession(chef, now),
    ]);
    return { tasks: orderTasks(tasks.flat(), now), session };
  }

  private async requests(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        chefProfileId: chef.chefProfileId,
        ...requestStateWhere('awaiting_chef'),
        startsAt: { gt: now },
      },
      select: { id: true, startsAt: true, acceptBy: true, client: CLIENT },
    });
    return rows.map((row) =>
      task('accept_request', {
        client: shortName(row.client.fullName),
        targetId: row.id,
        startsAt: row.startsAt,
        dueAt: row.acceptBy,
      }),
    );
  }

  private async reschedules(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.bookingReschedule.findMany({
      where: {
        status: 'pending',
        proposedByRole: 'client',
        expiresAt: { gt: now },
        booking: { chefProfileId: chef.chefProfileId },
      },
      select: {
        bookingId: true,
        toStartsAt: true,
        expiresAt: true,
        booking: { select: { client: CLIENT } },
      },
    });
    return rows.map((row) =>
      task('answer_reschedule', {
        client: shortName(row.booking.client.fullName),
        targetId: row.bookingId,
        startsAt: row.toStartsAt,
        dueAt: row.expiresAt,
      }),
    );
  }

  /** One line for all of them: « Répondre à 2 messages ». */
  private async messages(chef: ChefIdentity): Promise<Task[]> {
    const rows = await this.prisma.conversationParticipant.findMany({
      where: {
        userId: chef.userId,
        role: 'chef',
        unreadCount: { gt: 0 },
        conversation: { type: 'chef_client' },
      },
      orderBy: { conversation: { lastMessageAt: 'asc' } },
      select: {
        conversationId: true,
        unreadCount: true,
        conversation: { select: { client: CLIENT } },
      },
    });
    if (!rows.length) return [];
    return [
      task('answer_messages', {
        client:
          rows.length === 1 ? shortName(rows[0].conversation.client?.fullName) : null,
        count: rows.reduce((sum, row) => sum + row.unreadCount, 0),
        targetId: rows[0].conversationId,
      }),
    ];
  }

  private async quotes(chef: ChefIdentity): Promise<Task[]> {
    const rows = await this.prisma.quote.findMany({
      where: { assignedChefUserId: chef.userId, status: { in: AWAITING_CHEF } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, client: CLIENT },
    });
    return rows.map((row) =>
      task('price_quote', { client: shortName(row.client.fullName), targetId: row.id }),
    );
  }

  /** The list of a session coming soon, that the client has never received. */
  private async lists(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        chefProfileId: chef.chefProfileId,
        status: BookingStatus.confirmed,
        shoppingByClient: false,
        serviceOffer: { shoppingIncluded: true },
        startsAt: { gt: now, lte: new Date(now.getTime() + LIST_NOTICE_DAYS * DAY_MS) },
        bookingMeals: { some: {} },
        OR: [{ shoppingList: null }, { shoppingList: { version: 0 } }],
      },
      select: {
        id: true,
        startsAt: true,
        concludedAt: true,
        createdAt: true,
        menuFrozenAt: true,
        client: CLIENT,
      },
    });
    return rows
      .map((row) =>
        task('send_list', {
          client: shortName(row.client.fullName),
          targetId: row.id,
          startsAt: row.startsAt,
          dueAt: shoppingDeadline(row),
        }),
      )
      .filter((one) => one.dueAt! > now);
  }

  /** The groceries are done, the receipts are not in. */
  private async receipts(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.groceryRun.findMany({
      where: {
        booking: {
          chefProfileId: chef.chefProfileId,
          status: { notIn: [BookingStatus.cancelled] },
        },
        cancelledAt: null,
        receiptsSubmittedAt: null,
        confirmedAt: { not: null },
        shoppingAt: { lte: now },
      },
      select: {
        bookingId: true,
        shoppingAt: true,
        budgetCents: true,
        mandateRules: true,
        booking: {
          select: {
            startsAt: true,
            shoppingByClient: true,
            client: CLIENT,
            serviceOffer: { select: { shoppingIncluded: true } },
          },
        },
      },
    });
    return rows
      .filter((row) => chefShops(row.booking.serviceOffer, row.booking))
      .map((row) =>
        task('submit_receipts', {
          client: shortName(row.booking.client.fullName),
          targetId: row.bookingId,
          startsAt: row.booking.startsAt,
          dueAt: new Date(
            row.shoppingAt!.getTime() +
              readMandateRules(row.mandateRules, row.budgetCents).receiptsWithinHours *
                HOUR_MS,
          ),
        }),
      );
  }

  /** Cooked and over, never said done: the client cannot pay nor read what keeps. */
  private async toClose(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.booking.findMany({
      where: {
        chefProfileId: chef.chefProfileId,
        status: BookingStatus.cooking,
        endsAt: { lt: now },
      },
      select: { id: true, startsAt: true, endsAt: true, client: CLIENT },
    });
    return rows.map((row) =>
      task('close_session', {
        client: shortName(row.client.fullName),
        targetId: row.id,
        startsAt: row.startsAt,
        dueAt: row.endsAt,
      }),
    );
  }

  private async documents(chef: ChefIdentity, now: Date): Promise<Task[]> {
    const rows = await this.prisma.chefDocument.findMany({
      where: {
        chefProfileId: chef.chefProfileId,
        type: { in: [...EXPIRING_DOCUMENT_TYPES] },
      },
      select: { type: true, status: true, version: true, expiresOn: true },
    });
    return documentsToRenew(rows, now).map((row) =>
      task('renew_document', {
        targetId: row.type.replaceAll('_', '-'),
        label: DOCUMENT_LABEL[row.type as ChefDocumentType],
        dueAt: row.expiresOn,
      }),
    );
  }

  /** « Demain »: the next session, when it is today or tomorrow, and its plan in a line. */
  private async nextSession(chef: ChefIdentity, now: Date) {
    const booking = await this.prisma.booking.findFirst({
      where: {
        chefProfileId: chef.chefProfileId,
        status: {
          in: [BookingStatus.confirmed, BookingStatus.shopping, BookingStatus.cooking],
        },
        endsAt: { gt: now },
        startsAt: {
          lt: parisMinute(new Date(parisToday(now).getTime() + 2 * DAY_MS), 0),
        },
      },
      orderBy: { startsAt: 'asc' },
      select: {
        id: true,
        startsAt: true,
        status: true,
        client: CLIENT,
        _count: { select: { bookingMeals: true } },
      },
    });
    if (!booking) return null;
    const dishes = booking._count.bookingMeals;
    const plan = dishes ? await this.plans.of(booking.id) : null;
    return {
      bookingId: booking.id,
      client: shortName(booking.client.fullName),
      startsAt: booking.startsAt,
      started: booking.status === BookingStatus.cooking,
      dishes,
      plan: plan && {
        minutes: plan.minutes,
        endsAt: plan.endsAt,
        overrun: plan.overrun,
        usesOven: plan.usesOven,
        burners: plan.burners,
      },
    };
  }
}
