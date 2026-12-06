import { DAY_MS, parisToday, ymd } from '../../../common/paris-time';

/**
 * Recettes lot 3 (LF-0270, LF-0271): the « à manger avant » date of each dish of a
 * prestation, the prestation's day plus the fridge days of the recipe pinned for it.
 * Since 06/12 (MajorD) nobody sets it by hand: a date a batch cooker set before is
 * ignored, so the recipe's storage days are the one source the client reads.
 */

/** The fridge alert's default, until an admin sets one (BLK-31 still open). */
export const DEFAULT_FRIDGE_ALERT_DAYS = 4;

/** The Paris calendar day the dishes are cooked on. */
export const sessionDay = (startsAt: Date): Date => parisToday(startsAt);

const plusDays = (day: Date, days: number) => new Date(day.getTime() + days * DAY_MS);

/** `storage.days` of the pinned recipe: the days the dish keeps in the fridge. */
export function fridgeDaysOf(storage: unknown): number | null {
  const days = (storage as { days?: unknown } | null)?.days;
  return typeof days === 'number' && Number.isInteger(days) && days >= 0 ? days : null;
}

/** The date: the prestation's day plus the fridge days. */
export function proposedEatBefore(startsAt: Date, storage: unknown): Date | null {
  const days = fridgeDaysOf(storage);
  return days === null ? null : plusDays(sessionDay(startsAt), days);
}

/**
 * One dish's date as every screen shows it: the computed one, how many days in the
 * fridge that makes, and the alert past the threshold (an alert, never a block).
 * `proposed` repeats `date` and `setByChef` is always false: both stay for the
 * screens written before 06/12.
 */
export function eatBeforeView(startsAt: Date, storage: unknown, alertDays: number) {
  const date = proposedEatBefore(startsAt, storage);
  const fridgeDays =
    date === null
      ? null
      : Math.round((date.getTime() - sessionDay(startsAt).getTime()) / DAY_MS);
  return {
    date: date ? ymd(date) : null,
    proposed: date ? ymd(date) : null,
    setByChef: false,
    setAt: null,
    fridgeDays,
    fridgeAlert: fridgeDays !== null && fridgeDays > alertDays,
  };
}
