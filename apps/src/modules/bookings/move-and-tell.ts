import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';

/**
 * Moves a booking and leaves the bell notices in one transaction, so a status never
 * changes without the person being told, even if the API stops right after. False when
 * the booking no longer matches `where`: someone else moved it, nothing is written.
 */
export function moveAndTell(
  prisma: Pick<PrismaService, '$transaction'>,
  notifications: Pick<NotificationsService, 'notify'>,
  move: {
    where: Prisma.BookingWhereInput & { id: string };
    data: Prisma.BookingUpdateManyMutationInput;
    tell: { userId: string; type: string }[];
  },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.booking.updateMany({ where: move.where, data: move.data });
    if (count !== 1) return false;
    for (const { userId, type } of move.tell) {
      await notifications.notify(
        userId,
        type,
        { type: 'booking', id: move.where.id },
        tx,
      );
    }
    return true;
  });
}
