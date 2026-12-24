import { ChefTier, Prisma } from '../../generated/prisma/client';
import type { ChefTierGrid } from './chef-tier-grid';

export const CHEF_TIERS_KEY = 'chef_tiers';

/** The names of 22/12/2026. Tier 4 stays neutral: it is not decided. */
export const DEFAULT_CHEF_TIER_LABELS: Record<ChefTier, string> = {
  tier_1: 'Pilote',
  tier_2: 'Atelier',
  tier_3: 'Master',
  tier_4: 'Palier 4',
};

/** What a verified batch cooker can do. The label is what the console shows. */
export const CHEF_CAPABILITIES = [
  { code: 'publish_dishes', label: 'Écrire et publier ses plats' },
  { code: 'publish_menus', label: 'Composer et publier ses menus' },
  { code: 'showcase_weeks', label: 'Choisir le menu de chaque semaine en vitrine' },
  { code: 'adopt_labsfood_content', label: 'Adopter les plats et menus de Lab’s Food' },
  { code: 'duplicate_content', label: 'Dupliquer un plat ou un menu' },
  { code: 'service_offers', label: 'Fixer ses formules et ses tarifs' },
  { code: 'receive_bookings', label: 'Recevoir des réservations' },
  { code: 'answer_quotes', label: 'Répondre aux demandes sur mesure' },
] as const;

/**
 * Tiers 1 to 3 are decided (MajorD, 22/12/2026) and priced by `chef-tier-grid.ts`;
 * tier 4 is not, and pays the platform commission. Every tier has every capability.
 *
 * `commissionBps` is the rate on a client of the showcase, `ownClientCommissionBps` on
 * a client the batch cooker brought. While the grid is off, both are the platform's.
 */
export const DECIDED_CHEF_TIERS: readonly ChefTier[] = ['tier_1', 'tier_2', 'tier_3'];

export function chefTierRules(platformBps: number, grid: ChefTierGrid) {
  const rule = (tier: ChefTier) => {
    const price = grid.active && tier !== 'tier_4' ? grid.tiers[tier] : null;
    return {
      decided: DECIDED_CHEF_TIERS.includes(tier),
      commissionBps: price?.showcaseCommissionBps ?? platformBps,
      ownClientCommissionBps: price?.ownClientCommissionBps ?? platformBps,
      capabilities: CHEF_CAPABILITIES,
    };
  };
  return {
    tier_1: rule('tier_1'),
    tier_2: rule('tier_2'),
    tier_3: rule('tier_3'),
    tier_4: rule('tier_4'),
  };
}

/** The labels in force: the saved ones, any missing or blank one from the defaults. */
export async function chefTierLabels(
  db: Pick<Prisma.TransactionClient, 'platformSetting'>,
): Promise<Record<ChefTier, string>> {
  const row = await db.platformSetting.findUnique({ where: { key: CHEF_TIERS_KEY } });
  const saved = (row?.value ?? {}) as Partial<Record<ChefTier, unknown>>;
  const label = (tier: ChefTier) => {
    const value = saved[tier];
    return typeof value === 'string' && value.trim() !== ''
      ? value
      : DEFAULT_CHEF_TIER_LABELS[tier];
  };
  return {
    tier_1: label('tier_1'),
    tier_2: label('tier_2'),
    tier_3: label('tier_3'),
    tier_4: label('tier_4'),
  };
}
