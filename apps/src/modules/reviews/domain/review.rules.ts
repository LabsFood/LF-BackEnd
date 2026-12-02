import { DAY_MS, parisMinute, parisToday } from '../../../common/paris-time';
import { BookingStatus } from '../../../generated/prisma/client';

/**
 * Avis clients (FLOW-06, CGU art. 9, Code de la consommation D111-16 to D111-19).
 * Pure: who may review, until when, which mail is due, and what average is shown.
 *
 * - A review belongs to a prestation that took place: `completed` or `delivered`.
 * - Its client has 30 days, counted in Paris days from the day it ended: a prestation
 *   on 26/11 can be reviewed until 26/12 at midnight.
 * - The invitation goes out the day after, from 10:00; the reminder on the last day,
 *   from 9:00. Neither once a review exists, and never after the deadline.
 * - The average shows from 3 published reviews: a single 5 ★ would read « 5,0 ».
 */

export const REVIEW_WINDOW_DAYS = 30;
export const MIN_REVIEWS_FOR_AVERAGE = 3;
const INVITE_MINUTE = 10 * 60;
const REMINDER_MINUTE = 9 * 60;

/** The prestations that took place. */
export const REVIEWABLE: BookingStatus[] = [
  BookingStatus.completed,
  BookingStatus.delivered,
];

/** Why a batch cooker reports a review (one of them, plus their explanation). */
export const REPORT_REASONS = [
  'defamation',
  'off_topic',
  'personal_data',
  'abusive',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Why an admin hides a review: the only grounds CGU art. 9 allows. */
export const HIDE_REASONS = [
  'illicit',
  'defamation',
  'off_topic',
  'personal_data',
  'abusive',
] as const;
export type HideReason = (typeof HIDE_REASONS)[number];

/** The reasons, worded for the e-mails. */
export const REASON_LABEL: Record<ReportReason | HideReason, string> = {
  illicit: 'Contenu manifestement illicite',
  defamation: 'Propos diffamatoires',
  off_topic: 'Contenu étranger à la prestation',
  personal_data: 'Données personnelles',
  abusive: 'Propos injurieux',
};

/** The Paris day a prestation ended on. */
const dayOf = (endsAt: Date) => parisToday(endsAt);

/** The last instant a review is accepted: midnight ending the 30th day after. */
export function reviewDeadline(endsAt: Date): Date {
  return parisMinute(
    new Date(dayOf(endsAt).getTime() + (REVIEW_WINDOW_DAYS + 1) * DAY_MS),
    0,
  );
}

/** The last day, as a date to show (« jusqu'au 26/12/2026 »). */
export function reviewLastDay(endsAt: Date): Date {
  return new Date(reviewDeadline(endsAt).getTime() - 1);
}

export type ReviewWindow =
  | { open: true; until: Date }
  | { open: false; reason: 'not_done' | 'closed' | 'reviewed'; until: Date | null };

/** Whether the client may still review this prestation. */
export function reviewWindow(
  booking: { status: BookingStatus; endsAt: Date; hasReview: boolean },
  now: Date,
): ReviewWindow {
  const until = reviewDeadline(booking.endsAt);
  if (!REVIEWABLE.includes(booking.status))
    return { open: false, reason: 'not_done', until: null };
  if (booking.hasReview) return { open: false, reason: 'reviewed', until };
  if (now.getTime() >= until.getTime()) return { open: false, reason: 'closed', until };
  return { open: true, until };
}

export type ReviewMail = 'invite' | 'reminder';

/**
 * Which mail is due now, if any. The reminder wins over a late invitation: a booking
 * marked done on its 30th day gets the last-day reminder only.
 */
export function dueReviewMail(
  booking: {
    status: BookingStatus;
    endsAt: Date;
    hasReview: boolean;
    inviteSentAt: Date | null;
    reminderSentAt: Date | null;
  },
  now: Date,
): ReviewMail | null {
  if (!reviewWindow(booking, now).open) return null;
  const day = dayOf(booking.endsAt).getTime();
  const remindFrom = parisMinute(
    new Date(day + REVIEW_WINDOW_DAYS * DAY_MS),
    REMINDER_MINUTE,
  );
  if (now.getTime() >= remindFrom.getTime()) {
    return booking.reminderSentAt ? null : 'reminder';
  }
  const inviteFrom = parisMinute(new Date(day + DAY_MS), INVITE_MINUTE);
  if (now.getTime() >= inviteFrom.getTime() && !booking.inviteSentAt) return 'invite';
  return null;
}

/** The public average: one decimal, from 3 published reviews; null below. */
export function publicAverage(sum: number, count: number): number | null {
  if (count < MIN_REVIEWS_FOR_AVERAGE) return null;
  return Math.round((sum / count) * 10) / 10;
}

/** The author as shown publicly: the first name only (FLOW-06 §3.1). */
export function authorFirstName(fullName: string | null | undefined): string {
  const first = (fullName ?? '').trim().split(/\s+/)[0];
  return first || 'Client';
}
