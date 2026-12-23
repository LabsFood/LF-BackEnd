/** Wrong codes, counted by account and by address (MajorD, 23/12/2026). */

export const ATTEMPT_WINDOW_MS = 15 * 60_000;
export const BLOCK_MS = 15 * 60_000;
/**
 * Five by account. An address gets more: a mobile operator puts many subscribers behind
 * one, and five strangers must not lock each other out.
 */
export const MAX_FAILURES = { user: 5, ip: 30 } as const;

export interface Attempts {
  failures: number;
  firstAt: Date;
  blockedUntil: Date | null;
}

export const isBlocked = (attempts: Attempts | null, now: Date) =>
  attempts?.blockedUntil != null && attempts.blockedUntil > now;
