import type { Prisma } from '../generated/prisma/client';

/**
 * One number at a time in a series (`LF-CUS`, `LF-AF`, `DEM`…): the second transaction
 * waits for the first to commit, then reads its number. Without it two concurrent issues
 * draw the same one and the unique index fails the second. Released with the transaction.
 */
export async function lockNumbering(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  series: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`numbering:${series}`}))`;
}
