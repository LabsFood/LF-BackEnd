import { DAY_MS, parisToday, ymd } from '../../../common/paris-time';
import { proposedEatBefore, sessionDay } from '../../bookings/domain/eat-before.rules';

/**
 * « Mon frigo » (MajorD, 22/12). A dish leaves the fridge when the client marks it as
 * eaten. One never marked leaves by itself once its date is past: at the next session
 * (booked, or cooked), or a week after the date. It is then « retiré », never « mangé ».
 * No reminder is ever sent.
 */

/** A dish nobody marked leaves this long after its date. */
export const GONE_AFTER_DAYS = 7;
/** « Plus dans le frigo » only looks this far back. */
export const GONE_SHOWN_DAYS = 60;
/** Far enough back for a dish removed 60 days ago. */
export const FRIDGE_WINDOW_DAYS = 90;

export interface FridgeRow {
  startsAt: Date;
  storage: unknown;
  eatenAt: Date | null;
}

/** Another session of the client: when it was booked, when it takes place. */
export interface OtherSession {
  createdAt: Date;
  startsAt: Date;
}

export type FridgeState =
  { state: 'in' } | { state: 'eaten'; on: Date } | { state: 'removed'; on: Date };

const plus = (day: Date, days: number) => new Date(day.getTime() + days * DAY_MS);

/** The day after which the dish is no longer meant to be eaten. */
export const lastDay = (row: Pick<FridgeRow, 'startsAt' | 'storage'>): Date | null =>
  proposedEatBefore(row.startsAt, row.storage);

export function fridgeState(
  row: FridgeRow,
  others: OtherSession[],
  now: Date,
): FridgeState {
  if (row.eatenAt) return { state: 'eaten', on: parisToday(row.eatenAt) };
  const today = parisToday(now);
  const date = lastDay(row);
  // Without fridge days (an express dish) nothing says the dish is past its date: only
  // the week after the session takes it out, never another session.
  const last = date ?? sessionDay(row.startsAt);
  const events = (date ? others : [])
    .flatMap(({ createdAt, startsAt }) => [parisToday(createdAt), sessionDay(startsAt)])
    .filter((day) => day > last && day <= today);
  const on = new Date(
    Math.min(plus(last, GONE_AFTER_DAYS).getTime(), ...events.map((d) => d.getTime())),
  );
  return on <= today ? { state: 'removed', on } : { state: 'in' };
}

/** « late » (its date is past), « soon » (today or tomorrow), « ok »; null: no date. */
export function urgencyOf(last: Date | null, now: Date): 'late' | 'soon' | 'ok' | null {
  if (!last) return null;
  const left = Math.round((last.getTime() - parisToday(now).getTime()) / DAY_MS);
  return left < 0 ? 'late' : left <= 1 ? 'soon' : 'ok';
}

/** Still worth showing under « Plus dans le frigo ». */
export const shownGone = (on: Date, now: Date) =>
  on >= plus(parisToday(now), -GONE_SHOWN_DAYS);

/** Eaten no later than its date; a dish without a date is eaten in time. */
export function eatenInTime(row: FridgeRow): boolean {
  if (!row.eatenAt) return false;
  const last = lastDay(row);
  return !last || parisToday(row.eatenAt) <= last;
}

export const dayOrNull = (day: Date | null) => (day ? ymd(day) : null);
