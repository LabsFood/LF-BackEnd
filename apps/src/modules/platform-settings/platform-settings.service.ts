import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { ChefTier } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import {
  SUPPLEMENTS_KEY,
  SupplementRules,
  supplementRulesInForce,
} from '../bookings/domain/pricing';
import { validationFailed } from '../dishes/domain/content.errors';
import {
  BOOKING_SERIES_KEY,
  type BookingSeriesRules,
  bookingSeriesInForce,
  seriesDelaysInOrder,
} from './booking-series';
import { CESU_FEE_KEY, CesuFeeRules, cesuFeeRulesInForce } from './cesu-fee';
import {
  CHEF_TIER_GRID_KEY,
  type ChefTierGrid,
  chefCommissionInForce,
  chefTierGridInForce,
  GRID_TIERS,
} from './chef-tier-grid';
import { CHEF_TIERS_KEY, chefTierLabels, chefTierRules } from './chef-tiers';
import { FRIDGE_ALERT_KEY, fridgeAlertDaysInForce } from './fridge-alert';
import { GROCERIES_KEY, GroceriesRules, groceriesInForce } from './groceries';
import {
  aislesInForce,
  DEFAULT_RECIPE_AISLES,
  DEFAULT_RECIPE_PROFILES,
  DEFAULT_REHEAT_MODES,
  ListItem,
  listInForce,
  RECIPE_AISLES_KEY,
  RECIPE_PROFILES_KEY,
  recipeProfilesInForce,
  REHEAT_MODES_KEY,
  reheatModesInForce,
} from './recipe-lists';
import { DEFAULT_COMMISSION_BPS, TAX_CREDIT_BPS } from './pricing.constants';

const COMMISSION_KEY = 'commission_bps';

/**
 * What an admin can change without a deploy: the commission, the booking
 * supplements (adults beyond what an offer covers, extra dishes), the names of
 * the chef tiers, and the lists a recipe picks from (reheating modes, profiles).
 *
 * Read from the database on every use, not cached: it is read when an offer is
 * priced, a handful of times a day, and a cached rate would let two API
 * instances price the same day's offers differently.
 */
@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /** The commission in basis points (1500 = 15 %). */
  async commissionBps(): Promise<number> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: COMMISSION_KEY },
    });
    return typeof row?.value === 'number' ? row.value : DEFAULT_COMMISSION_BPS;
  }

  /** The rate on what this batch cooker prices now, for this client. */
  chefCommission(chefProfileId: string, clientId?: string) {
    return chefCommissionInForce(this.prisma, chefProfileId, { clientId });
  }

  /** For a batch cooker, the rates of their own tier; the platform's for anyone else. */
  async pricingRules(clerkUserId?: string) {
    const chef = clerkUserId
      ? await this.prisma.chefProfile.findFirst({
          where: { user: { clerkUserId } },
          select: { id: true },
        })
      : null;
    // Together: Prisma reads these settings in one query.
    const [own, platformBps, groceries, supplements] = await Promise.all([
      chef ? this.chefCommission(chef.id) : null,
      chef ? null : this.commissionBps(),
      groceriesInForce(this.prisma),
      supplementRulesInForce(this.prisma),
    ]);
    return {
      commissionBps: own?.showcaseBps ?? platformBps!,
      /** On a client the batch cooker brought. */
      ownClientCommissionBps: own?.ownClientBps ?? platformBps!,
      taxCreditBps: TAX_CREDIT_BPS,
      // The seller's VAT on what the household pays: an offer's client price adds it.
      saleVatRateBps: saleVatRateBps(this.config),
      // Recettes lot 6: the offer form advises this forfait courses, the client form caps the budget.
      groceries,
      // What an offer follows until its batch cooker sets its own people and portions.
      supplements,
    };
  }

  async commission() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: COMMISSION_KEY },
    });
    return {
      commissionBps: typeof row?.value === 'number' ? row.value : DEFAULT_COMMISSION_BPS,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /**
   * Changes the rate for what is priced from now on. Offers already sent keep
   * the rate they were priced with: it is stored on each of them.
   */
  async setCommission(commissionBps: number, adminUserId: string, requestId?: string) {
    const previous = await this.commissionBps();
    const row = await this.prisma.platformSetting.upsert({
      where: { key: COMMISSION_KEY },
      update: { value: commissionBps, updatedByUserId: adminUserId },
      create: { key: COMMISSION_KEY, value: commissionBps, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.commission_changed',
      subjectType: 'platform_setting',
      metadata: { from: previous, to: commissionBps },
      requestId,
    });
    return { commissionBps, updatedAt: row.updatedAt };
  }

  async bookingSupplements() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: SUPPLEMENTS_KEY },
    });
    return {
      ...(await supplementRulesInForce(this.prisma)),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** For bookings made, or changed, from now on: a booking keeps the lines it has. */
  async setBookingSupplements(
    rules: SupplementRules,
    adminUserId: string,
    requestId?: string,
  ) {
    const previous = await supplementRulesInForce(this.prisma);
    const value = {
      includedPersons: rules.includedPersons,
      extraPersonCents: rules.extraPersonCents,
      extraMealCents: rules.extraMealCents,
    };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: SUPPLEMENTS_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: SUPPLEMENTS_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.booking_supplements_changed',
      subjectType: 'platform_setting',
      metadata: { from: { ...previous }, to: value },
      requestId,
    });
    return { ...value, updatedAt: row.updatedAt };
  }

  /** Recettes lot 6, groundwork: the grocery amounts, `updatedAt: null` when never set. */
  async groceries() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: GROCERIES_KEY },
    });
    return {
      ...(await groceriesInForce(this.prisma)),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** Read by the forms from now on; nothing stored on a booking or an offer changes. */
  async setGroceries(
    rules: Pick<GroceriesRules, 'budgetMaxCents' | 'recommendedShoppingFeeMinCents'> &
      Partial<GroceriesRules>,
    adminUserId: string,
    requestId?: string,
  ) {
    const previous = await groceriesInForce(this.prisma);
    // A field left out keeps its value: the lot 6 fields came after the first form.
    const value: GroceriesRules & Record<string, number | boolean> = {
      ...previous,
      ...stripUndefined(rules),
    };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: GROCERIES_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: GROCERIES_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.groceries_changed',
      subjectType: 'platform_setting',
      metadata: { from: { ...previous }, to: value },
      requestId,
    });
    return { ...value, updatedAt: row.updatedAt };
  }

  /** « Sessions régulières »: the switch and the delays. */
  async bookingSeries() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: BOOKING_SERIES_KEY },
    });
    return {
      ...(await bookingSeriesInForce(this.prisma)),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** Read from now on, on the running series too; a slot already held stays held. */
  async setBookingSeries(
    rules: BookingSeriesRules,
    adminUserId: string,
    requestId?: string,
  ) {
    if (!seriesDelaysInOrder(rules)) {
      throw validationFailed(
        'The client is asked, then reminded, then the slot is freed: each delay must be ' +
          'shorter than the one before, and the first within the weeks held.',
      );
    }
    const previous = await bookingSeriesInForce(this.prisma);
    const value = {
      enabled: rules.enabled,
      horizonWeeks: rules.horizonWeeks,
      confirmDays: rules.confirmDays,
      remindDays: rules.remindDays,
      releaseDays: rules.releaseDays,
    };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: BOOKING_SERIES_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: BOOKING_SERIES_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.booking_series_changed',
      subjectType: 'platform_setting',
      metadata: { from: { ...previous }, to: value },
      requestId,
    });
    return { ...value, updatedAt: row.updatedAt };
  }

  /** CESU processing fee borne by the batch cooker (`cesu-fee.ts`), `updatedAt: null` when never set. */
  async cesuFee() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: CESU_FEE_KEY },
    });
    return {
      ...(await cesuFeeRulesInForce(this.prisma)),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** For CESU amounts settled from now on; what was already paid out keeps its fee. */
  async setCesuFee(rules: CesuFeeRules, adminUserId: string, requestId?: string) {
    const previous = await cesuFeeRulesInForce(this.prisma);
    const value = { defaultBps: rules.defaultBps, byTier: { ...rules.byTier } };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: CESU_FEE_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: CESU_FEE_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.cesu_fee_changed',
      subjectType: 'platform_setting',
      metadata: { from: previous, to: value },
      requestId,
    });
    return { ...value, updatedAt: row.updatedAt };
  }

  /** Recettes lot 3 (LF-0271): the fridge alert threshold, `updatedAt: null` when never set. */
  async fridgeAlert() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: FRIDGE_ALERT_KEY },
    });
    return {
      days: await fridgeAlertDaysInForce(this.prisma),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** Read by every view from now on; nothing stored on the bookings changes. */
  async setFridgeAlert(days: number, adminUserId: string, requestId?: string) {
    const previous = await fridgeAlertDaysInForce(this.prisma);
    const value = { days };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: FRIDGE_ALERT_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: FRIDGE_ALERT_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.fridge_alert_changed',
      subjectType: 'platform_setting',
      metadata: { from: previous, to: days },
      requestId,
    });
    return { days, updatedAt: row.updatedAt };
  }

  async chefTiers() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: CHEF_TIERS_KEY },
    });
    return {
      labels: await chefTierLabels(this.prisma),
      rules: chefTierRules(
        await this.commissionBps(),
        await chefTierGridInForce(this.prisma),
      ),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async chefTierGrid() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: CHEF_TIER_GRID_KEY },
    });
    const [grid, labels, platformCommissionBps, chefs] = await Promise.all([
      chefTierGridInForce(this.prisma),
      chefTierLabels(this.prisma),
      this.commissionBps(),
      this.prisma.chefProfile.groupBy({
        by: ['tier'],
        where: { user: { deletedAt: null } },
        _count: { _all: true },
      }),
    ]);
    const chefCounts = { tier_1: 0, tier_2: 0, tier_3: 0, tier_4: 0 };
    for (const { tier, _count } of chefs) chefCounts[tier] = _count._all;
    return {
      ...grid,
      labels,
      platformCommissionBps,
      chefCounts,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /**
   * The whole grid, every time. For what is booked or priced from now on: an offer and
   * a booking keep the rate they were made with, stored on each.
   */
  async setChefTierGrid(grid: ChefTierGrid, adminUserId: string, requestId?: string) {
    for (const tier of GRID_TIERS) {
      const { committedMonthlyTtcCents, monthlyTtcCents } = grid.tiers[tier];
      if (monthlyTtcCents < committedMonthlyTtcCents) {
        throw validationFailed(
          'Without commitment, a month costs at least the committed price.',
          { field: `tiers.${tier}.monthlyTtcCents` },
        );
      }
    }
    // Off, everybody pays the platform commission: nobody may still pay for a tier.
    if (!grid.active) {
      const subscribers = await this.prisma.chefSubscription.count({
        where: { billed: true, chefProfile: { user: { deletedAt: null } } },
      });
      if (subscribers > 0) {
        throw new ConflictException({
          code: 'GRID_HAS_SUBSCRIBERS',
          message: `${subscribers} batch cooker(s) pay a subscription: the grid stays on.`,
          subscribers,
        });
      }
    }
    const previous = await chefTierGridInForce(this.prisma);
    const price = (tier: (typeof GRID_TIERS)[number]) => ({
      showcaseCommissionBps: grid.tiers[tier].showcaseCommissionBps,
      ownClientCommissionBps: grid.tiers[tier].ownClientCommissionBps,
      committedMonthlyTtcCents: grid.tiers[tier].committedMonthlyTtcCents,
      monthlyTtcCents: grid.tiers[tier].monthlyTtcCents,
    });
    const value = {
      active: grid.active,
      welcome: { days: grid.welcome.days, commissionBps: grid.welcome.commissionBps },
      subscriptionVatRateBps: grid.subscriptionVatRateBps,
      tiers: {
        tier_1: price('tier_1'),
        tier_2: price('tier_2'),
        tier_3: price('tier_3'),
      },
    };
    await this.prisma.platformSetting.upsert({
      where: { key: CHEF_TIER_GRID_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: CHEF_TIER_GRID_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.chef_tier_grid_changed',
      subjectType: 'platform_setting',
      metadata: { from: { ...previous }, to: value },
      requestId,
    });
    return this.chefTierGrid();
  }

  /** Renames the tiers: the codes stored on each batch cooker never change. */
  async setChefTiers(
    labels: Record<ChefTier, string>,
    adminUserId: string,
    requestId?: string,
  ) {
    const previous = await chefTierLabels(this.prisma);
    const value = {
      tier_1: labels.tier_1,
      tier_2: labels.tier_2,
      tier_3: labels.tier_3,
      tier_4: labels.tier_4,
    };
    const row = await this.prisma.platformSetting.upsert({
      where: { key: CHEF_TIERS_KEY },
      update: { value, updatedByUserId: adminUserId },
      create: { key: CHEF_TIERS_KEY, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.chef_tiers_changed',
      subjectType: 'platform_setting',
      metadata: { from: previous, to: value },
      requestId,
    });
    return { labels: value, updatedAt: row.updatedAt };
  }

  async reheatModes() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: REHEAT_MODES_KEY },
    });
    return {
      modes: await reheatModesInForce(this.prisma),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /**
   * Recettes §4.6. The whole list, every time. A dish keeps a code that leaves the
   * list (the fronts show the code); it no longer accepts it when saved again.
   */
  async setReheatModes(modes: ListItem[], adminUserId: string, requestId?: string) {
    const saved = await this.setList(
      REHEAT_MODES_KEY,
      DEFAULT_REHEAT_MODES,
      modes,
      'settings.reheat_modes_changed',
      adminUserId,
      requestId,
    );
    return { modes: saved.value, updatedAt: saved.updatedAt };
  }

  async recipeProfiles() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: RECIPE_PROFILES_KEY },
    });
    return {
      profiles: await recipeProfilesInForce(this.prisma),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** Recettes §4.8. Same rules as the reheating modes. */
  async setRecipeProfiles(profiles: ListItem[], adminUserId: string, requestId?: string) {
    const saved = await this.setList(
      RECIPE_PROFILES_KEY,
      DEFAULT_RECIPE_PROFILES,
      profiles,
      'settings.recipe_profiles_changed',
      adminUserId,
      requestId,
    );
    return { profiles: saved.value, updatedAt: saved.updatedAt };
  }

  async aisles() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: RECIPE_AISLES_KEY },
    });
    return {
      aisles: await aislesInForce(this.prisma),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /**
   * Recettes §5.4. The whole list, in store order: the shopping list groups by it.
   * An ingredient keeps an aisle code that leaves the list.
   */
  async setAisles(aisles: ListItem[], adminUserId: string, requestId?: string) {
    const saved = await this.setList(
      RECIPE_AISLES_KEY,
      DEFAULT_RECIPE_AISLES,
      aisles,
      'settings.recipe_aisles_changed',
      adminUserId,
      requestId,
    );
    return { aisles: saved.value, updatedAt: saved.updatedAt };
  }

  /** An editable list: each code once, saved whole, journalled before and after. */
  private async setList(
    key: string,
    defaults: ListItem[],
    items: ListItem[],
    action: string,
    adminUserId: string,
    requestId?: string,
  ) {
    assertUniqueCodes(items);
    const previous = await listInForce(this.prisma, key, defaults);
    const value = items.map(({ code, label }) => ({ code, label }));
    const row = await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value, updatedByUserId: adminUserId },
      create: { key, value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action,
      subjectType: 'platform_setting',
      metadata: { from: previous, to: value },
      requestId,
    });
    return { value, updatedAt: row.updatedAt };
  }
}

function assertUniqueCodes(items: ListItem[]): void {
  const seen = new Set<string>();
  const twice = items.filter(({ code }) => seen.has(code) || !seen.add(code));
  if (twice.length) {
    throw validationFailed(`Each code once: ${twice.map((i) => i.code).join(', ')}.`);
  }
}

const stripUndefined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
