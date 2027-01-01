import type { Prisma } from '../../../generated/prisma/client';

/** `platform_settings` key: the three switches of « Codes et cartes », in the console. */
export const CODES_ONLINE_KEY = 'codes_online';

/**
 * What the site offers (MajorD, 30/12/2026). **Off by default.** Off, nothing new starts;
 * what people already hold goes on: a reduction earned, a referral under way, a card sold.
 *
 * - `referral`: the referral codes of clients and batch cookers.
 * - `promo`: the campaign codes, those for new batch cookers included.
 * - `giftCards`: the sale. The team can still give a card.
 */
export interface CodesOnline {
  referral: boolean;
  promo: boolean;
  giftCards: boolean;
}

export async function codesOnline(
  db: Pick<Prisma.TransactionClient, 'platformSetting'>,
): Promise<CodesOnline> {
  const row = await db.platformSetting.findUnique({ where: { key: CODES_ONLINE_KEY } });
  const saved = (row?.value ?? {}) as Partial<Record<keyof CodesOnline, unknown>>;
  return {
    referral: saved.referral === true,
    promo: saved.promo === true,
    giftCards: saved.giftCards === true,
  };
}
