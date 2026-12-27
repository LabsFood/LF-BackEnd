import { PrismaService } from '../../prisma/prisma.service';

/**
 * « Sessions régulières » (MajorD, 27/12/2026), editable in the console.
 *
 * - `enabled`: off, nobody can start a new series; the running ones go on.
 * - `horizonWeeks`: how far ahead the slots are held.
 * - `confirmDays`: from how many days before the start the client is asked to confirm.
 * - `remindDays`: when they are asked again.
 * - `releaseDays`: when an unconfirmed slot is freed, at no cost.
 */
export const BOOKING_SERIES_KEY = 'booking_series';

export interface BookingSeriesRules {
  enabled: boolean;
  horizonWeeks: number;
  confirmDays: number;
  remindDays: number;
  releaseDays: number;
}

export const DEFAULT_BOOKING_SERIES: BookingSeriesRules = {
  enabled: false,
  horizonWeeks: 4,
  confirmDays: 10,
  remindDays: 7,
  releaseDays: 5,
};

/** At least 3 days before: the batch cooker has 48 h to accept, then plans the shopping. */
export const BOOKING_SERIES_BOUNDS = {
  horizonWeeks: { min: 1, max: 12 },
  confirmDays: { min: 5, max: 28 },
  remindDays: { min: 4, max: 27 },
  releaseDays: { min: 3, max: 21 },
} as const;

type NumberKey = keyof typeof BOOKING_SERIES_BOUNDS;

/** Asked, then reminded, then released, all within the horizon. */
export const seriesDelaysInOrder = (rules: BookingSeriesRules) =>
  rules.confirmDays > rules.remindDays &&
  rules.remindDays > rules.releaseDays &&
  rules.horizonWeeks * 7 >= rules.confirmDays;

/** The saved values, or the default delays when they do not hold together. */
export function readBookingSeries(
  saved: Partial<Record<keyof BookingSeriesRules, unknown>>,
): BookingSeriesRules {
  const rules = { ...DEFAULT_BOOKING_SERIES };
  for (const key of Object.keys(BOOKING_SERIES_BOUNDS) as NumberKey[]) {
    const value = saved[key];
    const { min, max } = BOOKING_SERIES_BOUNDS[key];
    if (Number.isInteger(value) && (value as number) >= min && (value as number) <= max) {
      rules[key] = value as number;
    }
  }
  const enabled = saved.enabled === true;
  return seriesDelaysInOrder(rules)
    ? { ...rules, enabled }
    : { ...DEFAULT_BOOKING_SERIES, enabled };
}

export async function bookingSeriesInForce(
  db: Pick<PrismaService, 'platformSetting'>,
): Promise<BookingSeriesRules> {
  const row = await db.platformSetting.findUnique({ where: { key: BOOKING_SERIES_KEY } });
  return readBookingSeries(
    (row?.value ?? {}) as Partial<Record<keyof BookingSeriesRules, unknown>>,
  );
}
