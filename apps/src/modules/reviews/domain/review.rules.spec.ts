import {
  authorFirstName,
  dueReviewMail,
  publicAverage,
  reviewDeadline,
  reviewLastDay,
  reviewWindow,
} from './review.rules';

// A prestation that ended on Thursday 26 November 2026 at 13:00, Paris (UTC+1).
const ENDS = new Date('2026-11-26T12:00:00.000Z');
const done = { status: 'completed' as const, endsAt: ENDS, hasReview: false };
const at = (iso: string) => new Date(iso);

describe('review rules', () => {
  it('closes the window at midnight ending the 30th Paris day', () => {
    expect(reviewDeadline(ENDS).toISOString()).toBe('2026-12-26T23:00:00.000Z');
    expect(reviewLastDay(ENDS).toISOString()).toBe('2026-12-26T22:59:59.999Z');
  });

  it('is open for a prestation that took place, until the deadline', () => {
    expect(reviewWindow(done, at('2026-11-26T15:00:00Z')).open).toBe(true);
    expect(reviewWindow(done, at('2026-12-26T22:59:00Z')).open).toBe(true);
    expect(reviewWindow(done, at('2026-12-26T23:00:00Z'))).toMatchObject({
      open: false,
      reason: 'closed',
    });
  });

  it('refuses a prestation that did not take place, or one already reviewed', () => {
    const now = at('2026-11-27T10:00:00Z');
    expect(reviewWindow({ ...done, status: 'confirmed' }, now)).toMatchObject({
      reason: 'not_done',
    });
    expect(reviewWindow({ ...done, status: 'disputed' }, now)).toMatchObject({
      reason: 'not_done',
    });
    expect(reviewWindow({ ...done, status: 'delivered' }, now).open).toBe(true);
    expect(reviewWindow({ ...done, hasReview: true }, now)).toMatchObject({
      reason: 'reviewed',
    });
  });

  describe('which mail is due', () => {
    const fresh = { ...done, inviteSentAt: null, reminderSentAt: null };

    it('invites the day after, from 10:00 Paris', () => {
      expect(dueReviewMail(fresh, at('2026-11-27T08:59:00Z'))).toBeNull();
      expect(dueReviewMail(fresh, at('2026-11-27T09:00:00Z'))).toBe('invite');
      expect(
        dueReviewMail({ ...fresh, inviteSentAt: ENDS }, at('2026-11-28T09:00:00Z')),
      ).toBeNull();
    });

    it('reminds on the 30th day, from 9:00 Paris, once', () => {
      const invited = { ...fresh, inviteSentAt: ENDS };
      expect(dueReviewMail(invited, at('2026-12-26T07:59:00Z'))).toBeNull();
      expect(dueReviewMail(invited, at('2026-12-26T08:00:00Z'))).toBe('reminder');
      expect(
        dueReviewMail({ ...invited, reminderSentAt: ENDS }, at('2026-12-26T12:00:00Z')),
      ).toBeNull();
    });

    it('sends the reminder only when the invitation comes too late', () => {
      expect(dueReviewMail(fresh, at('2026-12-26T10:00:00Z'))).toBe('reminder');
    });

    it('asks nothing once reviewed, or after the deadline', () => {
      expect(
        dueReviewMail({ ...fresh, hasReview: true }, at('2026-11-27T10:00:00Z')),
      ).toBeNull();
      expect(dueReviewMail(fresh, at('2026-12-27T08:00:00Z'))).toBeNull();
    });
  });

  it('shows the average from 3 reviews, to one decimal', () => {
    expect(publicAverage(5, 1)).toBeNull();
    expect(publicAverage(9, 2)).toBeNull();
    expect(publicAverage(14, 3)).toBe(4.7);
    expect(publicAverage(43, 9)).toBe(4.8);
  });

  it('shows the first name only', () => {
    expect(authorFirstName('Sophie Martin')).toBe('Sophie');
    expect(authorFirstName('  ')).toBe('Client');
    expect(authorFirstName(null)).toBe('Client');
  });
});
