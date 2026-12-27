/**
 * How long an archived account is kept (privacy policy, « Durée de conservation »,
 * batchcooking-web `content/legal/confidentialite-v1.md`).
 *
 * - Bookings, the messages that go with them and reviews: the relationship, then
 *   5 years in archive. The relationship ends when the account is deleted.
 * - Contracts of 120 € or more and invoices: 10 years. A booking is both, so the
 *   last one the account took part in sets that date.
 *
 * Whichever ends last wins: the account is anonymised once nothing still needs it.
 */
export const ARCHIVE_YEARS = 5;
export const CONTRACT_YEARS = 10;

function addYears(date: Date, years: number): Date {
  const out = new Date(date);
  out.setUTCFullYear(out.getUTCFullYear() + years);
  return out;
}

export function retentionUntil(deletedAt: Date, lastBookingAt: Date | null): Date {
  const archive = addYears(deletedAt, ARCHIVE_YEARS);
  if (!lastBookingAt) return archive;
  const contract = addYears(lastBookingAt, CONTRACT_YEARS);
  return contract > archive ? contract : archive;
}

/** « Prospects » (contact forms): 3 years after they last wrote. */
export const PROSPECT_YEARS = 3;

/** A message written before this date is no longer kept. */
export const prospectKeptUntil = (now: Date) => addYears(now, -PROSPECT_YEARS);

/** The people on a gift card that ended before this date are erased. */
export const giftCardPeopleKeptUntil = (now: Date) => addYears(now, -ARCHIVE_YEARS);

/** The address an archived account holds, so its real one is free for a new account. */
export function archivedPlaceholderEmail(userId: string): string {
  return `archived-${userId}@deleted.invalid`;
}
