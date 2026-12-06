import { cardOnlyFor, isOutsideFrance } from '../../common/commune.rules';
import type { PrismaService } from '../../prisma/prisma.service';

/**
 * Whether this client declared being fiscally attached to France (MajorD, 06/12/2026):
 * at a Monaco address, it opens the immediate advance and CESU (`cardOnlyFor`).
 */
export async function frenchTaxResident(
  prisma: Pick<PrismaService, 'clientProfile'>,
  userId: string,
): Promise<boolean> {
  const profile = await prisma.clientProfile.findUnique({
    where: { userId },
    select: { frenchTaxResidentAt: true },
  });
  return Boolean(profile?.frenchTaxResidentAt);
}

/**
 * Card only for this client at this address (`cardOnlyFor`). The declaration is read
 * only at an address outside France, the only place it changes anything.
 */
export async function cardOnlyForClient(
  prisma: Pick<PrismaService, 'clientProfile'>,
  postcode: string | null | undefined,
  userId: string,
): Promise<boolean> {
  if (!isOutsideFrance(postcode)) return false;
  return cardOnlyFor(postcode, await frenchTaxResident(prisma, userId));
}
