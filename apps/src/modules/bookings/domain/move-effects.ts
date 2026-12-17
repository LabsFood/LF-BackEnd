import { Prisma } from '../../../generated/prisma/client';
import { frozenSince } from './menu-freeze.rules';

/**
 * What a move changes on the booking besides its time, whoever makes it (the
 * other side's answer or the team, MajorD 17/12). The reminders are claimed once
 * per prestation: they run again for the new date. A frozen menu stays frozen:
 * the recipes are pinned, maybe shopped.
 */
export const moveEffects = (booking: Parameters<typeof frozenSince>[0], now: Date) => {
  const wasFrozen = frozenSince(booking);
  return {
    listReminderChefAt: null,
    listReminderClientAt: null,
    listFrozenNotifiedAt: null,
    groceriesReminderAt: null,
    ...(wasFrozen.getTime() <= now.getTime() && { menuFrozenAt: wasFrozen }),
  };
};

/**
 * « À manger avant » set by hand counted from the old day: the platform's date
 * (the new day plus the fridge days) takes over again.
 */
export const clearHandSetDates = (tx: Prisma.TransactionClient, bookingId: string) =>
  tx.bookingMeal.updateMany({
    where: { bookingId, eatBefore: { not: null } },
    data: { eatBefore: null, eatBeforeSetAt: null, eatBeforeSetByUserId: null },
  });
