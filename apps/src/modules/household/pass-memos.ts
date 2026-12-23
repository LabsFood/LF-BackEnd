import { BookingStatus, type Prisma } from '../../generated/prisma/client';

/** Still to come: never taken, or taken by a session that was cancelled since. */
export const OPEN_MEMO = {
  OR: [{ takenAt: null }, { booking: { status: BookingStatus.cancelled } }],
} satisfies Prisma.ClientMemoWhereInput;

/**
 * The client's open notes go with the session they have just booked or accepted, in the
 * same transaction: the batch cooker reads them on the prestation.
 */
export async function passMemosOn(
  tx: Prisma.TransactionClient,
  clientId: string,
  bookingId: string,
): Promise<number> {
  const { count } = await tx.clientMemo.updateMany({
    where: { clientId, ...OPEN_MEMO },
    data: { takenAt: new Date(), bookingId },
  });
  return count;
}
