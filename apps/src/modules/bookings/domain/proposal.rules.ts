/**
 * A batch cooker's proposal on one of their formules (MajorD, 15/12): the client
 * accepts it, like an offer, before it is confirmed; it is paid after the session.
 *
 * The client has 72 h to answer, cut 12 h before the start so the batch cooker knows
 * in time; a proposal is therefore made 24 h ahead at least.
 */

const HOUR_MS = 60 * 60 * 1000;
export const PROPOSAL_ANSWER_MS = 72 * HOUR_MS;
export const PROPOSAL_CUTOFF_MS = 12 * HOUR_MS;
export const PROPOSAL_MIN_LEAD_MS = 24 * HOUR_MS;

/**
 * The delays in force (MajorD, 15/12: adjustable without a deploy), in hours.
 * `platform_settings.proposal_delays` overrides the defaults above, read by
 * `DelaySettingsRefresher` every minute.
 */
export interface ProposalDelays {
  answerHours: number;
  cutoffHours: number;
  minLeadHours: number;
}

export const DEFAULT_PROPOSAL_DELAYS: ProposalDelays = {
  answerHours: PROPOSAL_ANSWER_MS / HOUR_MS,
  cutoffHours: PROPOSAL_CUTOFF_MS / HOUR_MS,
  minLeadHours: PROPOSAL_MIN_LEAD_MS / HOUR_MS,
};

let delays: ProposalDelays = DEFAULT_PROPOSAL_DELAYS;

export const proposalDelays = (): ProposalDelays => delays;

export function setProposalDelays(next: ProposalDelays): void {
  delays = next;
}

/** Until when the client may accept; `null` when the start is too close to propose. */
export function proposalAcceptBy(now: Date, startsAt: Date): Date | null {
  if (startsAt.getTime() - now.getTime() < delays.minLeadHours * HOUR_MS) return null;
  return new Date(
    Math.min(
      now.getTime() + delays.answerHours * HOUR_MS,
      startsAt.getTime() - delays.cutoffHours * HOUR_MS,
    ),
  );
}

/** Where a booking stands as a proposal; `null` when it is not one. */
export function proposalState(
  booking: {
    status: string;
    proposalAcceptBy: Date | null;
    proposalAcceptedAt: Date | null;
  },
  now: Date = new Date(),
): 'awaiting' | 'accepted' | 'expired' | 'declined' | null {
  if (!booking.proposalAcceptBy) return null;
  if (booking.proposalAcceptedAt) return 'accepted';
  if (booking.status === 'cancelled') {
    return booking.proposalAcceptBy.getTime() <= now.getTime() ? 'expired' : 'declined';
  }
  return booking.proposalAcceptBy.getTime() <= now.getTime() ? 'expired' : 'awaiting';
}
