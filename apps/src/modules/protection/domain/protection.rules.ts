/** Protection against automated attacks (MajorD, 28/12): the limits, and what they mean. */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** An account is new for this long; a verified batch cooker or an admin never is. */
export const NEW_ACCOUNT_DAYS = 7;

export const isRecent = (createdAt: Date, now = new Date()): boolean =>
  now.getTime() - createdAt.getTime() < NEW_ACCOUNT_DAYS * DAY_MS;

// ── Attack mode ───────────────────────────────────────────────────────────────

export const ATTACK_MODE_KEY = 'attack_mode';
/** It turns itself off after this long, unless an admin extends it. */
export const ATTACK_MODE_HOURS = 24;
/** A new account's request limit is divided by this while it is on. */
export const ATTACK_LIMIT_DIVISOR = 5;

export interface AttackMode {
  since: Date;
  until: Date;
}

/** The stored setting, `null` when absent or unreadable. It may be over. */
export function attackModeOf(value: unknown): AttackMode | null {
  const v = (value ?? {}) as { since?: unknown; until?: unknown };
  const since = new Date(String(v.since));
  const until = new Date(String(v.until));
  return Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())
    ? null
    : { since, until };
}

// ── Artemis, per day ──────────────────────────────────────────────────────────

/** Calls to a model a day: one account, a new account, and all new accounts together. */
export const AI_DAILY_LIMITS = { account: 100, newAccount: 20, allNewAccounts: 400 };

/** The poste people write to freely. The others have their own access rules. */
export const AI_LIMITED_POSTE = 'planificateur';

/** The day in Paris, `YYYY-MM-DD`: a daily limit starts again at midnight there. */
export const parisDay = (now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now);

// ── What wakes the team up ────────────────────────────────────────────────────

/** Answers that mean « no »: a robot looking for a way in collects them. */
const REFUSALS = new Set([401, 403, 404, 429]);
export const isRefusal = (status: number): boolean => REFUSALS.has(status);

export type WatchKind = 'refused' | 'signUps' | 'applications' | 'contacts';

/**
 * Per hour. In December 2026 production refused 0 to 20 requests an hour, and up to 670
 * under a scan, received 5 candidatures and 2 messages in the month.
 */
export const WATCH_THRESHOLDS: Record<WatchKind, number> = {
  refused: 300,
  signUps: 20,
  applications: 10,
  contacts: 20,
};
export const WATCH_KINDS = Object.keys(WATCH_THRESHOLDS) as WatchKind[];

/** At most one e-mail per kind in this long. */
export const ALERT_EVERY_MS = 6 * HOUR_MS;

/** The number of the current slot of `ms`, for a key that all replicas agree on. */
export const slotOf = (ms: number, now = Date.now()): number => Math.floor(now / ms);

/** What the e-mail says, for the team. */
export const WATCH_TEXT: Record<WatchKind, (count: number) => [string, string]> = {
  refused: (n) => [
    'Beaucoup de demandes refusées',
    `L’API a refusé ${n} demandes en une heure. Quelqu’un cherche peut-être une faille. Aucune de ces demandes n’a abouti.`,
  ],
  signUps: (n) => [
    'Beaucoup d’inscriptions',
    `${n} comptes ont été créés en une heure. Si aucune campagne n’est en cours, ce sont peut-être des robots.`,
  ],
  applications: (n) => [
    'Beaucoup de candidatures',
    `${n} candidatures de batch cookers sont arrivées en une heure.`,
  ],
  contacts: (n) => [
    'Beaucoup de messages de contact',
    `${n} messages de contact sont arrivés en une heure.`,
  ],
};
