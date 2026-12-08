import { Injectable } from '@nestjs/common';

import { BookingStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CUSTOM_OFFER_NAME } from '../quotes/quote-offers.service';
import { UsersService } from '../users/users.service';

/** A session that has not happened yet, or is happening: still ahead of the client. */
const AHEAD: BookingStatus[] = [
  BookingStatus.pending,
  BookingStatus.confirmed,
  BookingStatus.shopping,
  BookingStatus.cooking,
];

@Injectable()
export class StatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  /**
   * The client's home screen. `nextBooking` is the session ahead of them — one under
   * way today included, so it ends after now — with only what the screen shows.
   */
  async getMyDashboard(clerkUserId: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const [bookingsCount, quotesCount, next] = await Promise.all([
      this.prisma.booking.count({ where: { clientId: user.id } }),
      this.prisma.quote.count({ where: { clientId: user.id } }),
      this.prisma.booking.findFirst({
        where: { clientId: user.id, status: { in: AHEAD }, endsAt: { gte: new Date() } },
        orderBy: { startsAt: 'asc' },
        select: {
          id: true,
          reference: true,
          startsAt: true,
          endsAt: true,
          status: true,
          chefProfile: { select: { displayName: true } },
        },
      }),
    ]);

    return {
      bookingsCount,
      quotesCount,
      nextBooking: next && {
        id: next.id,
        reference: next.reference,
        startsAt: next.startsAt,
        endsAt: next.endsAt,
        status: next.status,
        chefName: next.chefProfile.displayName,
      },
    };
  }

  /** Cancelled bookings were never owed: they stay out of the totals. */
  async getMyStats(clerkUserId: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const [bookings, quotes] = await Promise.all([
      this.prisma.booking.aggregate({
        where: { clientId: user.id, status: { not: BookingStatus.cancelled } },
        _sum: { amountTtc: true, amountAfterTax: true },
        _count: { _all: true },
      }),
      this.prisma.quote.groupBy({
        by: ['status'],
        where: { clientId: user.id },
        _count: { _all: true },
      }),
    ]);

    return {
      totals: {
        bookings: bookings._count._all,
        amountTtc: bookings._sum.amountTtc ?? 0,
        amountAfterTax: bookings._sum.amountAfterTax ?? 0,
      },
      quotesByStatus: Object.fromEntries(
        quotes.map((group) => [group.status, group._count._all]),
      ),
    };
  }

  async getAdminDashboard() {
    const [revenueAgg, bookingsByStatus, byOffer, topMeals] = await Promise.all([
      this.prisma.booking.aggregate({
        _sum: { amountTtc: true, amountAfterTax: true, priceCents: true },
      }),
      this.prisma.booking.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.booking.groupBy({
        by: ['serviceOfferId'],
        _count: { _all: true },
      }),
      // Lab's Food meals only, as before chefs owned dishes. Counting chef dishes
      // too is a change of meaning, not a fix: drop the filter when that is wanted.
      this.prisma.bookingMeal.groupBy({
        by: ['mealId'],
        where: { meal: { chefProfileId: null } },
        _sum: { portions: true },
        orderBy: { _sum: { portions: 'desc' } },
        take: 5,
      }),
    ]);

    return {
      revenue: revenueAgg._sum,
      sessionsByStatus: bookingsByStatus,
      serviceOfferSplit: await this.serviceOfferSplit(byOffer),
      topMeals,
    };
  }

  /**
   * Bookings per batch cooker offer, the most booked first. The demo `formules`
   * table is not read: every booking has a service offer. The hidden
   * "Prestation sur-mesure" line each batch cooker gets from an accepted custom
   * request is one row for all of them (`custom: true`, no id).
   */
  private async serviceOfferSplit(
    groups: { serviceOfferId: string; _count: { _all: number } }[],
  ) {
    if (groups.length === 0) return [];
    const offers = await this.prisma.serviceOffer.findMany({
      where: { id: { in: groups.map((g) => g.serviceOfferId) } },
      select: {
        id: true,
        name: true,
        chefProfile: { select: { id: true, displayName: true } },
      },
    });
    const byId = new Map(offers.map((o) => [o.id, o]));
    let customCount = 0;
    const rows: {
      serviceOfferId: string | null;
      name: string;
      chef: { id: string; displayName: string } | null;
      custom: boolean;
      count: number;
    }[] = [];
    for (const g of groups) {
      const offer = byId.get(g.serviceOfferId);
      if (offer?.name === CUSTOM_OFFER_NAME) {
        customCount += g._count._all;
        continue;
      }
      rows.push({
        serviceOfferId: g.serviceOfferId,
        name: offer?.name ?? g.serviceOfferId,
        chef: offer?.chefProfile ?? null,
        custom: false,
        count: g._count._all,
      });
    }
    if (customCount > 0) {
      rows.push({
        serviceOfferId: null,
        name: CUSTOM_OFFER_NAME,
        chef: null,
        custom: true,
        count: customCount,
      });
    }
    return rows.sort((a, b) => b.count - a.count);
  }
}
