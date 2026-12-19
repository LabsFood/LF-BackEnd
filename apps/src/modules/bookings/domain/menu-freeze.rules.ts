/**
 * Recettes lot 3 (LF-0269, R40): the menu of a prestation is frozen 72 hours
 * before it starts. Computed, never stored nor scheduled: a booking moved further
 * out thaws by itself. Fixed in this release (not a setting).
 *
 * MajorD, 15/12: a prestation confirmed late is no longer frozen on arrival. It
 * keeps `LATE_MENU_GRACE_HOURS` after its confirmation to settle its dishes, and
 * freezes at the latest `FREEZE_FLOOR_HOURS` before the start (`lateDeadline`).
 */
export const MENU_FREEZE_HOURS = 72;
/** What a prestation confirmed late keeps to change its dishes. */
export const LATE_MENU_GRACE_HOURS = 24;
/** What a prestation confirmed late keeps to settle its shopping list. */
export const LATE_LIST_GRACE_HOURS = 12;
/** Whatever the timeline, everything freezes this long before the start. */
export const FREEZE_FLOOR_HOURS = 12;

/**
 * The delays in force (MajorD, 15/12: adjustable without a deploy). Defaults
 * above; `platform_settings.freeze_delays` overrides them, read by
 * `DelaySettingsRefresher` every minute. Kept here so the rules stay synchronous.
 */
export interface FreezeDelays {
  menuFreezeHours: number;
  lateMenuGraceHours: number;
  lateListGraceHours: number;
  floorHours: number;
}

export const DEFAULT_FREEZE_DELAYS: FreezeDelays = {
  menuFreezeHours: MENU_FREEZE_HOURS,
  lateMenuGraceHours: LATE_MENU_GRACE_HOURS,
  lateListGraceHours: LATE_LIST_GRACE_HOURS,
  floorHours: FREEZE_FLOOR_HOURS,
};

let delays: FreezeDelays = DEFAULT_FREEZE_DELAYS;

export const freezeDelays = (): FreezeDelays => delays;

export function setFreezeDelays(next: FreezeDelays): void {
  delays = next;
}

const HOUR_MS = 3_600_000;

/**
 * A prestation's timeline: its start and when it was confirmed (the contract
 * concluded, else its creation). A bare date is a start with no confirmation known.
 */
export type Timeline =
  | Date
  | {
      startsAt: Date;
      concludedAt?: Date | null;
      createdAt?: Date | null;
      /**
       * Kept when the prestation moved after its menu had frozen (reschedule,
       * MajorD 17/12): the dishes stay as they are whatever the new date.
       */
      menuFrozenAt?: Date | null;
    };

const startOf = (t: Timeline) => (t instanceof Date ? t : t.startsAt);
const confirmedOf = (t: Timeline) =>
  t instanceof Date ? null : (t.concludedAt ?? t.createdAt ?? null);

/**
 * The usual deadline, pushed back for a prestation confirmed late so it keeps
 * `graceHours` after confirmation, never past `floorHours` before the start
 * (nor earlier than the usual one).
 */
export function lateDeadline(t: Timeline, usual: Date, graceHours: number): Date {
  const confirmed = confirmedOf(t);
  if (!confirmed) return usual;
  const floor = startOf(t).getTime() - delays.floorHours * HOUR_MS;
  const grace = Math.min(confirmed.getTime() + graceHours * HOUR_MS, floor);
  return new Date(Math.max(usual.getTime(), grace));
}

/** The earlier of a computed deadline and one kept across a move. */
export const keptFreeze = (computed: Date, kept: Date | null | undefined): Date =>
  kept && kept.getTime() < computed.getTime() ? kept : computed;

/** When the menu of a prestation freezes. */
export const frozenSince = (t: Timeline): Date =>
  keptFreeze(
    lateDeadline(
      t,
      new Date(startOf(t).getTime() - delays.menuFreezeHours * HOUR_MS),
      delays.lateMenuGraceHours,
    ),
    t instanceof Date ? null : t.menuFrozenAt,
  );

/** True from `frozenSince`: the dishes no longer change (`MENU_FROZEN`). */
export const isMenuFrozen = (t: Timeline, now: Date = new Date()): boolean =>
  now.getTime() >= frozenSince(t).getTime();

/** What a booking view exposes: `menuFrozen` and `frozenSince`. */
export const menuFreeze = (t: Timeline, now: Date = new Date()) => ({
  menuFrozen: isMenuFrozen(t, now),
  frozenSince: frozenSince(t),
});
