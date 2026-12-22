import type { ChefTier, Prisma } from '../../generated/prisma/client';
import { DEFAULT_COMMISSION_BPS } from './pricing.constants';

/**
 * The batch cooker price grid (MajorD, 22/12/2026): a subscription and two commission
 * rates per tier, one for the clients Lab’s Food brings (the showcase), one for the
 * clients the batch cooker brings.
 *
 * It ships switched off (`active: false`): the platform commission keeps applying to
 * everyone until an admin turns the grid on, since it moves every tier 1 batch cooker
 * from 15 % to 40 %. `tier_4` is not decided: it always pays the platform commission.
 *
 * The subscriptions are priced here and charged by `modules/chef-subscriptions`, only to
 * the batch cookers who subscribe.
 */
export const CHEF_TIER_GRID_KEY = 'chef_tier_grid';

/** Same key as `PlatformSettingsService.commission`. */
const COMMISSION_KEY = 'commission_bps';

export const GRID_TIERS = ['tier_1', 'tier_2', 'tier_3'] as const;
export type GridTier = (typeof GRID_TIERS)[number];

export const GRID_BOUNDS = {
  /** Under 5 % of the price before VAT, a session paid by card costs more than it brings. */
  commissionBps: { min: 500, max: 5000 },
  subscriptionTtcCents: { min: 0, max: 100_000 },
  vatRateBps: { min: 0, max: 3000 },
  welcomeDays: { min: 0, max: 365 },
} as const;

export interface TierPrice {
  /** On a client who came through the Lab’s Food showcase. */
  showcaseCommissionBps: number;
  /** On a client the batch cooker brought. */
  ownClientCommissionBps: number;
  /** A month, VAT included, with a 12-month commitment. */
  committedMonthlyTtcCents: number;
  /** A month, VAT included, without commitment. */
  monthlyTtcCents: number;
}

export interface ChefTierGrid {
  active: boolean;
  /** The first days after approval: this rate, unless the tier's own is lower. */
  welcome: { days: number; commissionBps: number };
  subscriptionVatRateBps: number;
  tiers: Record<GridTier, TierPrice>;
}

export const DEFAULT_CHEF_TIER_GRID: ChefTierGrid = {
  active: false,
  welcome: { days: 15, commissionBps: 1500 },
  subscriptionVatRateBps: 2000,
  tiers: {
    tier_1: {
      showcaseCommissionBps: 4000,
      ownClientCommissionBps: 4000,
      committedMonthlyTtcCents: 0,
      monthlyTtcCents: 0,
    },
    tier_2: {
      showcaseCommissionBps: 2000,
      ownClientCommissionBps: 800,
      committedMonthlyTtcCents: 2999,
      monthlyTtcCents: 3299,
    },
    tier_3: {
      showcaseCommissionBps: 1500,
      ownClientCommissionBps: 600,
      committedMonthlyTtcCents: 7999,
      monthlyTtcCents: 8799,
    },
  },
};

type SettingsDb = Pick<Prisma.TransactionClient, 'platformSetting'>;
export type ChefCommissionDb = Pick<
  Prisma.TransactionClient,
  'platformSetting' | 'chefProfile' | 'chefOwnClient'
>;

/** The grid in force. It is only ever written whole, through the validated DTO. */
export async function chefTierGridInForce(db: SettingsDb): Promise<ChefTierGrid> {
  const row = await db.platformSetting.findUnique({ where: { key: CHEF_TIER_GRID_KEY } });
  return (row?.value as ChefTierGrid | undefined) ?? DEFAULT_CHEF_TIER_GRID;
}

const inGrid = (tier: ChefTier): tier is GridTier =>
  (GRID_TIERS as readonly ChefTier[]).includes(tier);

/** The rate the active grid gives, or `null` where it says nothing (tier 4). */
export function gridCommissionBps(
  grid: ChefTierGrid,
  chef: { tier: ChefTier; approvedAt: Date | null },
  ownClient: boolean,
  now: Date,
): number | null {
  if (!grid.active || !inGrid(chef.tier)) return null;
  const price = grid.tiers[chef.tier];
  const rate = ownClient ? price.ownClientCommissionBps : price.showcaseCommissionBps;
  const welcome =
    chef.approvedAt !== null &&
    now.getTime() < chef.approvedAt.getTime() + grid.welcome.days * 86_400_000;
  return welcome ? Math.min(rate, grid.welcome.commissionBps) : rate;
}

export interface ChefCommission {
  showcaseBps: number;
  ownClientBps: number;
  /** The rate for the client asked about; the showcase one when none was. */
  commissionBps: number;
  /** False: the platform commission applies, whatever the client. */
  fromGrid: boolean;
}

/** What Lab’s Food takes from this batch cooker today, on what is priced from now on. */
export async function chefCommissionInForce(
  db: ChefCommissionDb,
  chefProfileId: string,
  options: { clientId?: string; now?: Date } = {},
): Promise<ChefCommission> {
  const now = options.now ?? new Date();
  const [grid, flatRow] = await Promise.all([
    chefTierGridInForce(db),
    db.platformSetting.findUnique({ where: { key: COMMISSION_KEY } }),
  ]);
  const flat =
    typeof flatRow?.value === 'number' ? flatRow.value : DEFAULT_COMMISSION_BPS;
  if (!grid.active) {
    return {
      showcaseBps: flat,
      ownClientBps: flat,
      commissionBps: flat,
      fromGrid: false,
    };
  }
  const [chef, own] = await Promise.all([
    db.chefProfile.findUnique({
      where: { id: chefProfileId },
      select: { tier: true, application: { select: { status: true, decidedAt: true } } },
    }),
    options.clientId
      ? db.chefOwnClient.findUnique({
          where: {
            chefProfileId_clientId: { chefProfileId, clientId: options.clientId },
          },
          select: { clientId: true },
        })
      : null,
  ]);
  const approvedAt =
    chef?.application?.status === 'approved' ? chef.application.decidedAt : null;
  const rate = (ownClient: boolean) =>
    chef && gridCommissionBps(grid, { tier: chef.tier, approvedAt }, ownClient, now);

  const showcase = rate(false);
  const showcaseBps = showcase ?? flat;
  const ownClientBps = rate(true) ?? flat;
  return {
    showcaseBps,
    ownClientBps,
    commissionBps: own ? ownClientBps : showcaseBps,
    fromGrid: showcase !== null,
  };
}
