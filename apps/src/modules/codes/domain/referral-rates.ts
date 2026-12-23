import type { Prisma } from '../../../generated/prisma/client';
import { ymd } from '../../../common/paris-time';

/** `platform_settings` key; the team changes it from the console, without a deploy. */
export const REFERRAL_RATES_KEY = 'referral_rates';

export const REFERRAL_TARGETS = [
  'clientReferee',
  'clientSponsor',
  'chefReferee',
  'chefSponsor',
] as const;
export type ReferralTarget = (typeof REFERRAL_TARGETS)[number];

/** A rate for a while, both days included (`YYYY-MM-DD`, Paris). */
export interface ReferralPeriod {
  target: ReferralTarget;
  bps: number;
  from: string;
  to: string;
}

export interface ReferralRates {
  usual: Record<ReferralTarget, number>;
  periods: ReferralPeriod[];
}

/** 5 % for everyone (MajorD, 18/12 and 23/12/2026). */
export const DEFAULT_REFERRAL_RATES: ReferralRates = {
  usual: { clientReferee: 500, clientSponsor: 500, chefReferee: 500, chefSponsor: 500 },
  periods: [],
};

export async function referralRatesInForce(
  db: Pick<Prisma.TransactionClient, 'platformSetting'>,
): Promise<ReferralRates> {
  const row = await db.platformSetting.findUnique({ where: { key: REFERRAL_RATES_KEY } });
  const saved = row?.value as Partial<ReferralRates> | undefined;
  return {
    usual: { ...DEFAULT_REFERRAL_RATES.usual, ...saved?.usual },
    periods: saved?.periods ?? [],
  };
}

/** The period running that day, the last written winning, if any. */
export const periodOn = (rates: ReferralRates, target: ReferralTarget, day: Date) =>
  rates.periods
    .filter((p) => p.target === target && p.from <= ymd(day) && ymd(day) <= p.to)
    .at(-1) ?? null;

export const rateOn = (rates: ReferralRates, target: ReferralTarget, day: Date) =>
  periodOn(rates, target, day)?.bps ?? rates.usual[target];
