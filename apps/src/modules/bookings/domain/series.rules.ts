import { DAY_MS, parisMinute, parisToday } from '../../../common/paris-time';
import type { BookingSeriesRules } from '../../platform-settings/booking-series';
import type { RequestState } from './booking-request.rules';

/**
 * « Sessions régulières » (MajorD, 27/12/2026), as pure functions. A series gives days;
 * each one is held without commitment, then confirmed by the client or freed.
 */
export const SERIES_RHYTHMS = [1, 2, 4] as const;
export type SeriesRhythm = (typeof SERIES_RHYTHMS)[number];

/**
 * - `held`: the slot is kept, the client has not confirmed.
 * - `confirmed`: a booking was made from it; the booking says the rest.
 * - `skipped`: the client passes this one.
 * - `unavailable`: the batch cooker is not free at that time.
 * - `released`: not confirmed in time, or the series is over.
 */
export type SeriesDateStatus =
  'held' | 'confirmed' | 'skipped' | 'unavailable' | 'released';

export type SeriesActor = 'client' | 'chef' | 'admin' | 'system';

/** The furthest a date may be moved from the day the rhythm gives. */
export const MAX_MOVE_DAYS = 31;

export interface Rhythm {
  startsOn: Date;
  startMinute: number;
  everyWeeks: number;
}

type Delays = Omit<BookingSeriesRules, 'enabled'>;

/** The start of the session planned on that day: same Paris hour all year round. */
export const seriesStart = (series: Rhythm, day: Date) =>
  parisMinute(day, series.startMinute);

const daysBefore = (startsAt: Date, days: number, minute: number) =>
  parisMinute(new Date(parisToday(startsAt).getTime() - days * DAY_MS), minute);

/** From the first minute of that day, and until the last minute of the other. */
export const confirmFrom = (startsAt: Date, delays: Delays) =>
  daysBefore(startsAt, delays.confirmDays, 0);
export const remindFrom = (startsAt: Date, delays: Delays) =>
  daysBefore(startsAt, delays.remindDays, 0);
export const confirmBy = (startsAt: Date, delays: Delays) =>
  daysBefore(startsAt, delays.releaseDays, 24 * 60 - 1);

/**
 * The days to hold now: those of the rhythm that can still be confirmed, up to the
 * horizon, and always the next one (every 4 weeks, it is often further away). On pause,
 * nothing before the day of return, and nothing past the horizon either.
 *
 * The horizon runs from the first session while it is still ahead, so a client who books
 * three weeks in advance keeps as many slots as one who books for tomorrow.
 */
export function daysToHold(
  series: Rhythm & { pausedUntil: Date | null },
  delays: Delays,
  now: Date,
): Date[] {
  const first = seriesStart(series, series.startsOn);
  const horizon =
    Math.max(now.getTime(), first.getTime()) + delays.horizonWeeks * 7 * DAY_MS;
  const paused = isPaused(series, now);
  const step = series.everyWeeks * 7 * DAY_MS;
  // Straight to the present: a series may be years old.
  const passed = Math.max(
    1,
    Math.floor((parisToday(now).getTime() - series.startsOn.getTime()) / step),
  );
  const days: Date[] = [];
  for (let n = passed; ; n += 1) {
    const day = new Date(series.startsOn.getTime() + n * step);
    const start = seriesStart(series, day);
    if (start.getTime() >= horizon && (days.length > 0 || paused)) return days;
    if (confirmBy(start, delays) <= now) continue;
    if (series.pausedUntil && day < series.pausedUntil) continue;
    days.push(day);
  }
}

export const isPaused = (series: { pausedUntil: Date | null }, now: Date) =>
  series.pausedUntil !== null && series.pausedUntil > parisToday(now);

/** What a date is called on a screen. */
export type SeriesDateState =
  | 'held'
  | 'to_confirm'
  | 'unavailable'
  | 'skipped'
  | 'awaiting_card'
  | 'awaiting_chef'
  | 'confirmed';

/**
 * Where a date stands; null when it no longer belongs on a screen (freed, or its booking
 * was refused, expired or cancelled).
 */
export function seriesDateState(
  date: { status: string; startsAt: Date; proposedByChefAt?: Date | null },
  request: RequestState | null,
  bookingStatus: string | null,
  delays: Delays,
  now: Date,
): SeriesDateState | null {
  switch (date.status as SeriesDateStatus) {
    case 'held':
      // A date the batch cooker offers waits for an answer at once, however far it is.
      return date.proposedByChefAt || confirmFrom(date.startsAt, delays) <= now
        ? 'to_confirm'
        : 'held';
    case 'unavailable':
      return 'unavailable';
    case 'skipped':
      return 'skipped';
    case 'released':
      return null;
    case 'confirmed':
      if (!bookingStatus || bookingStatus === 'cancelled') return null;
      if (request === 'awaiting_card' || request === 'awaiting_chef') return request;
      return 'confirmed';
  }
}

export type MoveProblem = 'SERIES_DATE_TOO_SOON' | 'SERIES_DATE_TOO_FAR';

/** Whether a held date may go to `startsAt`: still time to confirm it, near its day. */
export function moveProblem(
  plannedOn: Date,
  startsAt: Date,
  delays: Delays,
  now: Date,
): MoveProblem | null {
  if (confirmBy(startsAt, delays) <= now) return 'SERIES_DATE_TOO_SOON';
  const apart = Math.abs(parisToday(startsAt).getTime() - plannedOn.getTime());
  return apart > MAX_MOVE_DAYS * DAY_MS ? 'SERIES_DATE_TOO_FAR' : null;
}
