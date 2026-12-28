import { weekdayOf, ymd } from '../../../common/paris-time';
import type { Prisma } from '../../../generated/prisma/client';
import { shortName } from '../../messaging/domain/messaging.rules';
import type { BookingSeriesRules } from '../../platform-settings/booking-series';
import type { Audience } from '../bookings.views';
import { requestState } from '../domain/booking-request.rules';
import {
  confirmBy,
  confirmFrom,
  isPaused,
  seriesDateState,
} from '../domain/series.rules';

/** A series with the dates that are not over yet: past ones are ordinary sessions. */
export const seriesInclude = (now: Date) =>
  ({
    client: { select: { id: true, fullName: true, email: true, deletedAt: true } },
    chefProfile: {
      select: {
        id: true,
        userId: true,
        displayName: true,
        isActive: true,
        isVerified: true,
        pausedAt: true,
        user: { select: { email: true, fullName: true } },
      },
    },
    serviceOffer: {
      select: {
        id: true,
        name: true,
        durationMinutes: true,
        mealsIncluded: true,
        isActive: true,
      },
    },
    dates: {
      where: { OR: [{ endsAt: { gt: now } }, { booking: { endsAt: { gt: now } } }] },
      orderBy: { startsAt: 'asc' as const },
      include: {
        booking: {
          select: {
            id: true,
            reference: true,
            status: true,
            startsAt: true,
            endsAt: true,
            paymentMethod: true,
            cardSavedAt: true,
            requestedAt: true,
            acceptedAt: true,
            refusedAt: true,
          },
        },
      },
    },
  }) satisfies Prisma.BookingSeriesInclude;

export type SeriesRow = Prisma.BookingSeriesGetPayload<{
  include: ReturnType<typeof seriesInclude>;
}>;

export function toSeriesDates(series: SeriesRow, rules: BookingSeriesRules, now: Date) {
  return series.dates
    .flatMap((date) => {
      const { booking } = date;
      const state = seriesDateState(
        date,
        booking && requestState(booking),
        booking?.status ?? null,
        rules,
        now,
      );
      if (!state) return [];
      const open = state === 'held' || state === 'to_confirm';
      return [
        {
          id: date.id,
          plannedOn: ymd(date.plannedOn),
          // A confirmed session may have moved since: its booking says when.
          startsAt: booking?.startsAt ?? date.startsAt,
          endsAt: booking?.endsAt ?? date.endsAt,
          state,
          /** From when it can be confirmed on the screens, and until when it is held. */
          confirmFrom: open ? confirmFrom(date.startsAt, rules) : null,
          confirmBy: open ? confirmBy(date.startsAt, rules) : null,
          /** The batch cooker offered this date in place of the one confirmed. */
          proposedByChef: open && date.proposedByChefAt !== null,
          booking: booking && { id: booking.id, reference: booking.reference },
        },
      ];
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** One series, as the client, their batch cooker or the console reads it. */
export function toSeriesView(
  series: SeriesRow,
  audience: Audience,
  rules: BookingSeriesRules,
  last: { persons: number | null; mealsCount: number } | null,
  now: Date,
) {
  const dates = toSeriesDates(series, rules, now);
  return {
    id: series.id,
    everyWeeks: series.everyWeeks,
    /** 0 is Monday; minutes since midnight, Paris time. */
    weekday: weekdayOf(series.startsOn),
    startMinute: series.startMinute,
    durationMinutes: series.serviceOffer.durationMinutes,
    startsOn: ymd(series.startsOn),
    /** On pause until that day; null when it runs. */
    pausedUntil: isPaused(series, now) ? ymd(series.pausedUntil!) : null,
    endedAt: series.endedAt,
    endedBy: series.endedBy,
    createdAt: series.createdAt,
    client: {
      id: series.client.id,
      name:
        audience === 'chef' ? shortName(series.client.fullName) : series.client.fullName,
    },
    chef: { id: series.chefProfile.id, displayName: series.chefProfile.displayName },
    serviceOffer: {
      id: series.serviceOffer.id,
      name: series.serviceOffer.name,
      mealsIncluded: series.serviceOffer.mealsIncluded,
    },
    persons: last?.persons ?? null,
    mealsCount: last?.mealsCount ?? null,
    dates,
  };
}
