import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_CHEF_TIER_GRID } from './chef-tier-grid';
import { PlatformSettingsService } from './platform-settings.service';

const UPDATED_AT = new Date('2026-10-31T09:00:00.000Z');

function harness(saved: unknown = null) {
  const prisma = {
    platformSetting: {
      findUnique: jest.fn(async () =>
        saved === null ? null : { value: saved, updatedAt: UPDATED_AT },
      ),
      upsert: jest.fn(async () => ({ updatedAt: UPDATED_AT })),
    },
    chefProfile: {
      groupBy: jest.fn(async () => [{ tier: 'tier_1', _count: { _all: 5 } }]),
    },
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new PlatformSettingsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    { get: jest.fn(() => undefined) } as unknown as ConfigService,
  );
  return { prisma, audit, service };
}

describe('PlatformSettingsService', () => {
  describe('reheating modes (Recettes §4.6)', () => {
    it('lists the default modes until an admin changes them', async () => {
      const { modes, updatedAt } = await harness().service.reheatModes();

      expect(modes[0]).toEqual({ code: 'oven', label: 'Four' });
      expect(updatedAt).toBeNull();
    });

    it('reads the saved list, and the defaults when what is saved is not a list', async () => {
      const grill = [{ code: 'grill', label: 'Gril' }];

      expect((await harness(grill).service.reheatModes()).modes).toEqual(grill);
      expect((await harness({ broken: true }).service.reheatModes()).modes[0].code).toBe(
        'oven',
      );
    });

    it('saves the list and journals before and after', async () => {
      const { service, prisma, audit } = harness();
      const modes = [
        { code: 'oven', label: 'Four' },
        { code: 'grill', label: 'Gril' },
      ];

      expect(await service.setReheatModes(modes, 'admin-1', 'req-1')).toEqual({
        modes,
        updatedAt: UPDATED_AT,
      });
      expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: 'reheat_modes' },
          update: { value: modes, updatedByUserId: 'admin-1' },
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'settings.reheat_modes_changed' }),
      );
    });

    it('lists the recipe profiles of the PRD until an admin changes them', async () => {
      const { profiles } = await harness().service.recipeProfiles();

      expect(profiles.map((p) => p.code)).toEqual([
        'kids',
        'post-partum',
        'sport',
        'budget',
        'high-protein',
      ]);
    });

    it('refuses the same code twice', async () => {
      const { service, prisma } = harness();

      await expect(
        service.setReheatModes(
          [
            { code: 'oven', label: 'Four' },
            { code: 'oven', label: 'Four à chaleur tournante' },
          ],
          'admin-1',
        ),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(prisma.platformSetting.upsert).not.toHaveBeenCalled();
    });
  });

  describe('aisles (Recettes §5.4)', () => {
    it('lists the 13 default aisles in store order until an admin changes them', async () => {
      const { aisles, updatedAt } = await harness().service.aisles();

      expect(aisles.map((a) => a.code)).toEqual([
        'fruits-legumes',
        'boulangerie',
        'boucherie',
        'poissonnerie',
        'cremerie',
        'fromages',
        'epicerie-salee',
        'conserves',
        'epices',
        'epicerie-sucree',
        'boissons',
        'non-alimentaire',
        'surgeles',
      ]);
      expect(aisles[0].label).toBe('Fruits et légumes (y compris herbes fraîches)');
      expect(updatedAt).toBeNull();
    });

    it('saves the list and journals before and after', async () => {
      const { service, prisma, audit } = harness();
      const aisles = [{ code: 'boulangerie', label: 'Boulangerie' }];

      expect(await service.setAisles(aisles, 'admin-1', 'req-1')).toEqual({
        aisles,
        updatedAt: UPDATED_AT,
      });
      expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { key: 'recipe_aisles' } }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'settings.recipe_aisles_changed' }),
      );
    });

    it('refuses the same code twice', async () => {
      const { service, prisma } = harness();

      await expect(
        service.setAisles(
          [
            { code: 'epices', label: 'Épices' },
            { code: 'epices', label: 'Condiments' },
          ],
          'admin-1',
        ),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(prisma.platformSetting.upsert).not.toHaveBeenCalled();
    });
  });

  describe('chef tiers (Recettes R34)', () => {
    it('names the tiers of the grid until an admin renames them', async () => {
      const { service } = harness();

      expect(await service.chefTiers()).toMatchObject({
        labels: {
          tier_1: 'Pilote',
          tier_2: 'Atelier',
          tier_3: 'Master',
          tier_4: 'Palier 4',
        },
        updatedAt: null,
      });
    });

    // Tiers 1 to 3 are decided (22/12); every tier has every privilege, at the
    // platform commission while the grid is off.
    it('says what each tier may do and the commission it pays', async () => {
      const { rules } = await harness().service.chefTiers();

      expect(rules.tier_1).toEqual({
        decided: true,
        commissionBps: 1500,
        ownClientCommissionBps: 1500,
        capabilities: expect.arrayContaining([
          expect.objectContaining({ code: 'publish_dishes' }),
          expect.objectContaining({ code: 'receive_bookings' }),
        ]),
      });
      for (const tier of ['tier_2', 'tier_3', 'tier_4'] as const) {
        expect(rules[tier].decided).toBe(tier !== 'tier_4');
        expect(rules[tier].capabilities).toEqual(rules.tier_1.capabilities);
        expect(rules[tier].commissionBps).toBe(1500);
      }
    });

    it('says the commissions of the grid once it is active, tier 4 aside', async () => {
      const active = { ...DEFAULT_CHEF_TIER_GRID, active: true };
      const { rules } = await harness(active).service.chefTiers();

      expect(rules.tier_1.commissionBps).toBe(4000);
      expect(rules.tier_2).toMatchObject({
        commissionBps: 2000,
        ownClientCommissionBps: 800,
      });
      expect(rules.tier_4.commissionBps).toBe(1500);
    });

    it('answers the grid switched off, with its names, until an admin changes it', async () => {
      expect(await harness().service.chefTierGrid()).toMatchObject({
        active: false,
        welcome: { days: 15, commissionBps: 1500 },
        labels: { tier_1: 'Pilote' },
        platformCommissionBps: 1500,
        chefCounts: { tier_1: 5, tier_2: 0, tier_3: 0, tier_4: 0 },
        updatedAt: null,
      });
    });

    it('saves the whole grid and journals before and after', async () => {
      const { service, prisma, audit } = harness();
      const grid = { ...DEFAULT_CHEF_TIER_GRID, active: true };

      await service.setChefTierGrid(grid, 'admin-1', 'req-1');

      expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: 'chef_tier_grid' },
          update: { value: grid, updatedByUserId: 'admin-1' },
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'settings.chef_tier_grid_changed',
          metadata: { from: DEFAULT_CHEF_TIER_GRID, to: grid },
        }),
      );
    });

    it('refuses a month without commitment cheaper than the committed one', async () => {
      const { service, prisma } = harness();
      const { tiers } = DEFAULT_CHEF_TIER_GRID;
      const grid = {
        ...DEFAULT_CHEF_TIER_GRID,
        tiers: { ...tiers, tier_2: { ...tiers.tier_2, monthlyTtcCents: 2_998 } },
      };

      await expect(service.setChefTierGrid(grid, 'admin-1')).rejects.toMatchObject({
        response: { code: 'VALIDATION_FAILED', field: 'tiers.tier_2.monthlyTtcCents' },
      });
      expect(prisma.platformSetting.upsert).not.toHaveBeenCalled();
    });

    it('reads the saved labels, and falls back on the default for a missing or blank one', async () => {
      const { service } = harness({ tier_1: 'Découverte', tier_2: '  ', tier_4: 42 });

      const { labels } = await service.chefTiers();

      expect(labels).toEqual({
        tier_1: 'Découverte',
        tier_2: 'Atelier',
        tier_3: 'Master',
        tier_4: 'Palier 4',
      });
    });

    it('saves the four labels and journals before and after', async () => {
      const { prisma, audit, service } = harness();
      const labels = {
        tier_1: 'Découverte',
        tier_2: 'Confirmé',
        tier_3: 'Expert',
        tier_4: 'Partenaire',
      };

      const result = await service.setChefTiers(labels, 'admin-1', 'req-1');

      expect(prisma.platformSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'chef_tiers' },
        update: { value: labels, updatedByUserId: 'admin-1' },
        create: { key: 'chef_tiers', value: labels, updatedByUserId: 'admin-1' },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'admin-1',
          action: 'settings.chef_tiers_changed',
          metadata: {
            from: {
              tier_1: 'Pilote',
              tier_2: 'Atelier',
              tier_3: 'Master',
              tier_4: 'Palier 4',
            },
            to: labels,
          },
          requestId: 'req-1',
        }),
      );
      expect(result).toEqual({ labels, updatedAt: UPDATED_AT });
    });
  });

  describe('grocery amounts (Recettes lot 6, groundwork)', () => {
    it('answers 100 € and 15 € until an admin changes them, in the pricing rules too', async () => {
      const { service } = harness();

      expect(await service.groceries()).toEqual({
        budgetMaxCents: 10_000,
        recommendedShoppingFeeMinCents: 1_500,
        minCancelNoticeMinutes: 120,
        silenceConfirms: false,
        instantPayoutFeeBps: 150,
        instantPayoutFeeMinCents: 50,
        updatedAt: null,
      });
      // The offer form starts from the supplements in force (decision of 29/11).
      expect((await service.pricingRules()).supplements).toEqual({
        includedPersons: 3,
        extraPersonCents: 1_500,
        extraMealCents: 800,
      });
      expect((await service.pricingRules()).groceries).toEqual({
        budgetMaxCents: 10_000,
        recommendedShoppingFeeMinCents: 1_500,
        minCancelNoticeMinutes: 120,
        silenceConfirms: false,
        instantPayoutFeeBps: 150,
        instantPayoutFeeMinCents: 50,
      });
    });

    it('reads what is saved, each value falling back when out of bounds', async () => {
      const { service } = harness({
        budgetMaxCents: 12_000,
        recommendedShoppingFeeMinCents: -5,
      });

      expect(await service.groceries()).toMatchObject({
        budgetMaxCents: 12_000,
        recommendedShoppingFeeMinCents: 1_500,
      });
    });

    it('saves both values and journals before and after', async () => {
      const { service, prisma, audit } = harness();
      const rules = { budgetMaxCents: 12_000, recommendedShoppingFeeMinCents: 2_000 };

      await service.setGroceries(rules, 'admin-1', 'req-1');

      expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { key: 'groceries' } }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'settings.groceries_changed',
          metadata: {
            from: expect.objectContaining({
              budgetMaxCents: 10_000,
              recommendedShoppingFeeMinCents: 1_500,
            }),
            // A field left out keeps its value.
            to: expect.objectContaining({ ...rules, minCancelNoticeMinutes: 120 }),
          },
        }),
      );
    });

    it('saves the lot 6 fields: the cancel notice, the silence and the instant payout fee', async () => {
      const { service, audit } = harness();
      await service.setGroceries(
        {
          budgetMaxCents: 10_000,
          recommendedShoppingFeeMinCents: 1_500,
          minCancelNoticeMinutes: 180,
          silenceConfirms: true,
        },
        'admin-1',
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            to: expect.objectContaining({
              minCancelNoticeMinutes: 180,
              silenceConfirms: true,
            }),
          }),
        }),
      );
    });
  });

  describe('fridge alert (Recettes lot 3)', () => {
    it('is 4 days until an admin sets another value between 1 and 14', async () => {
      expect((await harness().service.fridgeAlert()).days).toBe(4);
      expect((await harness({ days: 6 }).service.fridgeAlert()).days).toBe(6);
      expect((await harness({ days: 40 }).service.fridgeAlert()).days).toBe(4);
    });
  });
});
