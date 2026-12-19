import type { BookingStatus } from '../../../generated/prisma/client';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The lock: from 48 h before a prestation the batch cooker plans their shopping and
 * the groceries hold is taken. Before it, a move is an ordinary one (lot 1).
 */
export const RESCHEDULE_NOTICE_MS = 48 * HOUR_MS;
/** How long the other side has to confirm an ordinary move. */
export const RESCHEDULE_ANSWER_MS = 48 * HOUR_MS;

/**
 * Lot 2 (MajorD 17/12): inside the lock, an unforeseen event may still move the
 * prestation, until 2 h before its start (the batch cooker's arrival window).
 */
export const LATE_RESCHEDULE_CUTOFF_MS = 2 * HOUR_MS;
/** How long the other side has to answer a late move, never past the start. */
export const LATE_RESCHEDULE_ANSWER_MS = 12 * HOUR_MS;

/** Lot 1: an ordinary move goes at most 30 days past the prestation's first date. */
export const RESCHEDULE_WINDOW_MS = 30 * DAY_MS;
/** Lot 2: a late move, 14 days; 3 once the groceries are bought (freshness). */
export const LATE_RESCHEDULE_WINDOW_MS = 14 * DAY_MS;
export const LATE_RESCHEDULE_GROCERIES_WINDOW_MS = 3 * DAY_MS;

export type RescheduleSide = 'client' | 'chef';
export type RescheduleDecision = 'accepted' | 'declined' | 'withdrawn';
/** `standard`: proposed more than 48 h before the start. `late`: inside them. */
export type RescheduleKind = 'standard' | 'late';

/** Why a move is asked for: shown to the other side and to the team. */
export const RESCHEDULE_REASONS = ['health', 'family', 'travel', 'other'] as const;
export type RescheduleReason = (typeof RESCHEDULE_REASONS)[number];

/** A move already accepted on the booking: who asked (`admin`: the team), and which kind. */
export interface AcceptedMove {
  proposedByRole: string;
  kind: string;
  fromStartsAt: Date;
}

export interface RescheduleContext {
  status: BookingStatus;
  /** The prestation's start now. */
  currentStart: Date;
  newStart: Date;
  now: Date;
  side: RescheduleSide;
  /** The moves accepted so far, oldest first. */
  accepted: readonly AcceptedMove[];
  /** The batch cooker validated the groceries (`groceries_validated_at`). */
  groceriesBought?: boolean;
}

export type RescheduleRefusal =
  | 'BOOKING_NOT_RESCHEDULABLE'
  | 'RESCHEDULE_TOO_LATE'
  | 'RESCHEDULE_LIMIT_REACHED'
  | 'RESCHEDULE_OUT_OF_WINDOW';

/**
 * The prestation's date before any move: the window counts from it. A move the
 * team made (`admin`, as many as needed, MajorD 17/12) starts the count again.
 */
export const firstStart = (currentStart: Date, accepted: readonly AcceptedMove[]) => {
  const lastByTeam = accepted.map((m) => m.proposedByRole).lastIndexOf('admin');
  return accepted[lastByTeam + 1]?.fromStartsAt ?? currentStart;
};

/**
 * Whether a booking may move from its start to `newStart` now, and as which kind.
 *
 * - Ordinary (more than 48 h before): the new start more than 48 h away too, at
 *   most 30 days after the first date, one accepted move per side.
 * - Late (inside 48 h, until 2 h before): the new start at least 2 h away, at
 *   most 14 days after the first date (3 once the groceries are bought), a single
 *   late move per prestation whoever asked.
 */
export function rescheduleCheck(
  ctx: RescheduleContext,
): { kind: RescheduleKind } | { refusal: RescheduleRefusal } {
  if (ctx.status !== 'confirmed') return { refusal: 'BOOKING_NOT_RESCHEDULABLE' };
  const ahead = ctx.currentStart.getTime() - ctx.now.getTime();
  if (ahead <= LATE_RESCHEDULE_CUTOFF_MS) return { refusal: 'RESCHEDULE_TOO_LATE' };
  const kind: RescheduleKind = ahead > RESCHEDULE_NOTICE_MS ? 'standard' : 'late';

  const newAhead = ctx.newStart.getTime() - ctx.now.getTime();
  const minAhead = kind === 'standard' ? RESCHEDULE_NOTICE_MS : LATE_RESCHEDULE_CUTOFF_MS;
  if (newAhead <= minAhead) return { refusal: 'BOOKING_NOT_RESCHEDULABLE' };

  const window =
    kind === 'standard'
      ? RESCHEDULE_WINDOW_MS
      : ctx.groceriesBought
        ? LATE_RESCHEDULE_GROCERIES_WINDOW_MS
        : LATE_RESCHEDULE_WINDOW_MS;
  const first = firstStart(ctx.currentStart, ctx.accepted);
  if (ctx.newStart.getTime() > first.getTime() + window) {
    return { refusal: 'RESCHEDULE_OUT_OF_WINDOW' };
  }

  // The team's moves never use up a side's.
  const own = ctx.accepted.filter((m) => m.proposedByRole !== 'admin');
  const used =
    kind === 'standard'
      ? own.some((m) => m.kind === 'standard' && m.proposedByRole === ctx.side)
      : own.some((m) => m.kind === 'late');
  if (used) return { refusal: 'RESCHEDULE_LIMIT_REACHED' };
  return { kind };
}

/**
 * The span a new start may take now, for the screens' calendar (MajorD 17/12):
 * null when the prestation cannot move any more (not confirmed, or 2 h before).
 * The limits per side are read from `rescheduleAllowance`; the API checks it all
 * again when proposing.
 */
export function rescheduleWindow(ctx: {
  status: BookingStatus;
  currentStart: Date;
  now: Date;
  accepted: readonly AcceptedMove[];
  groceriesBought?: boolean;
}): { kind: RescheduleKind; earliest: Date; latest: Date } | null {
  if (ctx.status !== 'confirmed') return null;
  const ahead = ctx.currentStart.getTime() - ctx.now.getTime();
  if (ahead <= LATE_RESCHEDULE_CUTOFF_MS) return null;
  const kind: RescheduleKind = ahead > RESCHEDULE_NOTICE_MS ? 'standard' : 'late';
  const minAhead = kind === 'standard' ? RESCHEDULE_NOTICE_MS : LATE_RESCHEDULE_CUTOFF_MS;
  const window =
    kind === 'standard'
      ? RESCHEDULE_WINDOW_MS
      : ctx.groceriesBought
        ? LATE_RESCHEDULE_GROCERIES_WINDOW_MS
        : LATE_RESCHEDULE_WINDOW_MS;
  return {
    kind,
    // Strictly after: the first whole hour past the floor.
    earliest: new Date(
      Math.floor((ctx.now.getTime() + minAhead) / HOUR_MS) * HOUR_MS + HOUR_MS,
    ),
    latest: new Date(firstStart(ctx.currentStart, ctx.accepted).getTime() + window),
  };
}

/**
 * When the other side must have answered. Ordinary: 48 h, cut short to 48 h before
 * the start (a proposal made 60 h ahead has 12 h). Late: 12 h, never past the start.
 */
export const rescheduleExpiry = (
  proposedAt: Date,
  currentStart: Date,
  kind: RescheduleKind = 'standard',
) =>
  new Date(
    kind === 'standard'
      ? Math.min(
          proposedAt.getTime() + RESCHEDULE_ANSWER_MS,
          currentStart.getTime() - RESCHEDULE_NOTICE_MS,
        )
      : Math.min(
          proposedAt.getTime() + LATE_RESCHEDULE_ANSWER_MS,
          currentStart.getTime() - LATE_RESCHEDULE_CUTOFF_MS,
        ),
  );

/**
 * Who may decide: the other side confirms or declines, the proposer withdraws.
 * Null when allowed, else the refusal's code.
 */
export function decisionRefusal(
  proposedBy: RescheduleSide,
  side: RescheduleSide,
  decision: RescheduleDecision,
): 'RESCHEDULE_OWN_PROPOSAL' | 'RESCHEDULE_NOT_YOURS' | null {
  const own = proposedBy === side;
  if (decision === 'withdrawn') return own ? null : 'RESCHEDULE_NOT_YOURS';
  return own ? 'RESCHEDULE_OWN_PROPOSAL' : null;
}
