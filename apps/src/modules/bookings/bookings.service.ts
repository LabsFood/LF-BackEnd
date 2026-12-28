import { ConflictException, Injectable } from '@nestjs/common';
import { currentRequest } from '../../common/logging/request-context';
import { buildPaginationMeta, resolvePageBounds } from '../../common/dto/pagination.dto';
import { BookingStatus, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { changedMeanwhile } from '../dishes/dishes.service';
import { Audience, BOOKING_LIST_INCLUDE, toBookingListItem } from './bookings.views';
import { contractConsentRequired } from './domain/contract.errors';
import {
  acceptedConsents,
  chefShops,
  contractGaps,
  mandateProof,
  mergeConsents,
} from './domain/contract.rules';
import {
  REQUEST_STATES,
  type RequestState,
  requestStateWhere,
} from './domain/booking-request.rules';
import {
  AdminBookingsQueryDto,
  AdminUpdateBookingDto,
  BookingMealDto,
  ContractConsentsDto,
  ReplaceMealDto,
  NewBookingDto,
} from './dto/bookings.dto';
import { BookingAccessService } from './booking-access.service';
import { BookingCreationService } from './booking-creation.service';
import { BookingChangesService } from './booking-changes.service';
import { BookingMenuService } from './booking-menu.service';
import { BookingProposalsService } from './booking-proposals.service';
import {
  type CreateOptions,
  HOLD_MS,
  notFound,
  bookingSearchWhere,
} from './bookings.shared';

/**
 * Bookings, by audience: a client's own (`/me/bookings`), a batch cooker's
 * prestations (`/chef/bookings`), every booking (`/admin/bookings`). The audience's
 * filter is applied last to every query, so a booking outside it is a 404.
 *
 * A booking is created `pending` and priced here. A CGV V1 request (`paymentMethod`
 * set) is confirmed by the batch cooker's acceptance (`BookingRequestsService`); an
 * older one by its payment (`settlePayment`), unpaid holding the slot 72 h
 * (`BookingHoldsService`). Never by a PATCH except an admin's.
 *
 * The front door of the module: it reads, and hands each write to the service that
 * does it.
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BookingAccessService,
    private readonly creation: BookingCreationService,
    private readonly changes: BookingChangesService,
    private readonly menu: BookingMenuService,
    private readonly proposals: BookingProposalsService,
  ) {}

  async listFor(role: Audience, clerkUserId: string, query: AdminBookingsQueryDto = {}) {
    const caller = await this.access.caller(role, clerkUserId);
    const bounds = resolvePageBounds(query);
    const where: Prisma.BookingWhereInput = {
      ...(query.status && { status: query.status }),
      ...((query.from || query.to) && {
        startsAt: {
          ...(query.from && { gte: query.from }),
          ...(query.to && { lt: query.to }),
        },
      }),
      ...(query.clientId && { clientId: query.clientId }),
      ...(query.chefId && { chefProfileId: query.chefId }),
      ...this.access.scope(caller),
      // Apart, under AND: the request filter has its own `status`, and the search its own OR.
      AND: [
        ...(query.request ? [requestStateWhere(query.request)] : []),
        ...(query.q ? [bookingSearchWhere(query.q)] : []),
        ...(query.series
          ? [{ seriesDate: query.series === 'regular' ? { isNot: null } : { is: null } }]
          : []),
        ...(query.reschedule
          ? [
              {
                reschedules: {
                  some: {
                    status: 'pending',
                    ...(query.reschedule === 'late' && { kind: 'late' }),
                  },
                },
              },
            ]
          : []),
      ],
    };
    // The agenda reads forward; a client and the back office want the latest first.
    const order = query.order ?? (role === 'chef' ? 'asc' : 'desc');
    const [rows, total, rates] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: BOOKING_LIST_INCLUDE,
        orderBy: [{ startsAt: order }, { id: order }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.booking.count({ where }),
      this.access.rates(role),
    ]);
    return {
      data: rows.map((row) => toBookingListItem(row, role, rates)),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /**
   * `GET /admin/bookings/counts`: how many bookings in each status and each request
   * state, over the whole base, so each choice of the console's filters shows its count.
   */
  async adminCounts() {
    // The total is the sum of the statuses: one pass over the table instead of two.
    const [byStatus, byRequest] = await Promise.all([
      this.prisma.booking.groupBy({ by: ['status'], _count: { _all: true } }),
      Promise.all(
        REQUEST_STATES.map((state) =>
          this.prisma.booking.count({ where: requestStateWhere(state) }),
        ),
      ),
    ]);
    const status = Object.fromEntries(
      Object.values(BookingStatus).map((s) => [s, 0]),
    ) as Record<BookingStatus, number>;
    for (const g of byStatus) status[g.status] = g._count._all;
    const total = byStatus.reduce((sum, g) => sum + g._count._all, 0);
    const request = Object.fromEntries(
      REQUEST_STATES.map((state, i) => [state, byRequest[i]]),
    ) as Record<RequestState, number>;
    return { total, status, request };
  }

  async detailFor(role: Audience, clerkUserId: string, id: string) {
    return this.access.view(await this.access.caller(role, clerkUserId), id);
  }

  /**
   * The client ticks the booking boxes on a `pending` booking: one a batch cooker or
   * an admin made for them, or one whose time or shopping changed since. Boxes
   * already ticked stay as they were; every box still needed must be ticked now.
   */
  async consent(clerkUserId: string, id: string, dto: ContractConsentsDto) {
    const caller = await this.access.caller('client', clerkUserId);
    const now = new Date();
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.access.scope(caller) },
      select: {
        status: true,
        startsAt: true,
        createdAt: true,
        shoppingByClient: true,
        contractVersion: true,
        cgvAcceptedAt: true,
        deboursMandateAcceptedAt: true,
        earlyExecutionRequestedAt: true,
        serviceOffer: { select: { shoppingIncluded: true } },
      },
    });
    if (!booking) throw notFound();
    if (booking.status !== 'pending') {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'Only a pending booking takes the booking boxes.',
      });
    }

    const consents = mergeConsents(booking, acceptedConsents(dto, now));
    const missing = contractGaps(consents, {
      chefShops: chefShops(booking.serviceOffer, booking),
      startsAt: booking.startsAt,
      latestConclusion: new Date(
        Math.max(now.getTime(), booking.createdAt.getTime() + HOLD_MS),
      ),
      bookedAt: booking.createdAt,
    });
    if (missing.length) throw contractConsentRequired(missing, 'booking');

    await this.prisma.booking
      .update({
        where: { id, status: 'pending' },
        data: {
          ...consents,
          ...mandateProof(
            !booking.deboursMandateAcceptedAt &&
              consents.deboursMandateAcceptedAt !== null,
            currentRequest(),
          ),
        },
      })
      .catch(changedMeanwhile);
    if (consents.contractVersion)
      await this.access.recordConsents(caller.userId, id, consents);
    return this.access.view(caller, id);
  }

  create(
    role: Audience,
    clerkUserId: string,
    dto: NewBookingDto & { clientId?: string },
    opts?: CreateOptions,
  ) {
    return this.creation.create(role, clerkUserId, dto, opts);
  }

  update(
    role: Audience,
    clerkUserId: string,
    id: string,
    dto: AdminUpdateBookingDto & {
      acknowledgedCancellationCents?: number;
      seriousReason?: string;
    },
    opts?: { chefMeals?: boolean },
  ) {
    return this.changes.update(role, clerkUserId, id, dto, opts);
  }

  chefSetMeals(clerkUserId: string, id: string, meals: BookingMealDto[]) {
    return this.changes.chefSetMeals(clerkUserId, id, meals);
  }

  replaceConflictingMeal(
    role: Audience,
    clerkUserId: string,
    id: string,
    dto: ReplaceMealDto,
  ) {
    return this.menu.replaceConflictingMeal(role, clerkUserId, id, dto);
  }

  acceptProposal(clerkUserId: string, id: string, dto: ContractConsentsDto) {
    return this.proposals.acceptProposal(clerkUserId, id, dto);
  }

  declineProposal(clerkUserId: string, id: string) {
    return this.proposals.declineProposal(clerkUserId, id);
  }
}
