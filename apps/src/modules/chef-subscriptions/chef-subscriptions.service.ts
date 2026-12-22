import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import type { ChefSubscriptionPlan, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  chefCommissionInForce,
  chefTierGridInForce,
  GRID_TIERS,
  type GridTier,
} from '../platform-settings/chef-tier-grid';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import {
  type ChangeRefusal,
  COMMITMENT_MONTHS,
  isGridTier,
  monthlyPrice,
  monthsLeft,
  addMonths,
  planChange,
  type PlannedChange,
} from './domain/subscription.rules';
import type { SubscriptionChangeDto } from './dto/chef-subscriptions.dto';
import {
  renderSubscriptionInvoicePdf,
  type SubscriptionInvoiceSnapshot,
} from './subscription-invoice';
import { SubscriptionBillingService } from './subscription-billing.service';

const CHEF_SELECT = {
  id: true,
  userId: true,
  tier: true,
  isVerified: true,
  isActive: true,
  autoSuspendedAt: true,
  pausedAt: true,
  subscription: true,
  application: { select: { status: true, decidedAt: true } },
} satisfies Prisma.ChefProfileSelect;

type Chef = Prisma.ChefProfileGetPayload<{ select: typeof CHEF_SELECT }>;

const REFUSALS: Record<ChangeRefusal | 'TIER_GRID_OFF' | 'CHEF_PAUSED', string> = {
  TIER_NOT_SELF_SERVE: 'This tier is set by the Lab’s Food team.',
  SUBSCRIPTION_UNCHANGED: 'This is already the current subscription.',
  COMMITMENT_RUNNING: 'A plan without commitment is possible once the commitment ends.',
  TIER_GRID_OFF: 'The tiers are not open to subscription yet.',
  CHEF_PAUSED: 'The activity is paused: resume it first.',
};
const refuse = (code: keyof typeof REFUSALS) =>
  new ConflictException({ code, message: REFUSALS[code] });

const NOTHING_SCHEDULED = {
  scheduledTier: null,
  scheduledPlan: null,
  scheduledPriceTtcCents: null,
  scheduledAt: null,
} satisfies Prisma.ChefSubscriptionUpdateInput;

/** What ends with a subscription; the card and the customer stay. */
export const NO_SUBSCRIPTION = {
  ...NOTHING_SCHEDULED,
  plan: null,
  billed: false,
  priceTtcCents: null,
  vatRateBps: null,
  anchorAt: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  commitmentEndsAt: null,
} satisfies Prisma.ChefSubscriptionUpdateInput;

/**
 * « Mon palier » in the batch cooker's space: what they pay, going up or down, ending the
 * subscription, pausing and resuming (MajorD, 22/12/2026). The dates and prices come from
 * `subscription.rules`, the payments from `SubscriptionBillingService`.
 */
@Injectable()
export class ChefSubscriptionsService {
  private readonly logger = new Logger(ChefSubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: SubscriptionBillingService,
    private readonly audit: AuditService,
  ) {}

  /** `GET /me/chef/subscription`: all the screens need, amounts and dates included. */
  async view(clerkUserId: string, now: Date = new Date()) {
    const chef = await this.chef(clerkUserId);
    const sub = chef.subscription;
    const [grid, labels, commission, unpaid, confirmedBookings] = await Promise.all([
      chefTierGridInForce(this.prisma),
      chefTierLabels(this.prisma),
      chefCommissionInForce(this.prisma, chef.id, { now }),
      this.unpaid(chef.id),
      this.prisma.booking.count({
        where: { chefProfileId: chef.id, status: 'confirmed', endsAt: { gt: now } },
      }),
    ]);
    const price = isGridTier(chef.tier) ? grid.tiers[chef.tier] : null;
    const approvedAt =
      chef.application?.status === 'approved' ? chef.application.decidedAt : null;
    const welcomeUntil = approvedAt && +approvedAt + grid.welcome.days * 86_400_000;
    const inWelcome =
      grid.active &&
      price !== null &&
      welcomeUntil !== null &&
      +now < welcomeUntil &&
      grid.welcome.commissionBps < price.showcaseCommissionBps;

    return {
      gridActive: grid.active,
      tier: chef.tier,
      tierLabel: labels[chef.tier],
      commissionBps: commission.showcaseBps,
      welcome: inWelcome
        ? {
            until: new Date(welcomeUntil),
            nextCommissionBps: price.showcaseCommissionBps,
          }
        : null,
      subscription:
        sub?.plan && !chef.pausedAt
          ? {
              plan: sub.plan,
              priceTtcCents: sub.priceTtcCents ?? monthlyPrice(grid, chef.tier, sub.plan),
              billed: sub.billed,
              currentPeriodEnd: sub.currentPeriodEnd,
              commitmentEndsAt:
                sub.commitmentEndsAt && sub.commitmentEndsAt > now
                  ? sub.commitmentEndsAt
                  : null,
              /** What a pause started today would leave to run. */
              commitmentMonthsLeft: monthsLeft(
                sub.anchorAt,
                sub.currentPeriodEnd,
                sub.commitmentEndsAt,
              ),
            }
          : null,
      cardLast4: sub?.cardLast4 ?? null,
      unpaid: unpaid && { amountTtcCents: unpaid.amountTtcCents },
      scheduled:
        sub?.scheduledTier && sub.scheduledAt && !chef.pausedAt
          ? {
              tier: sub.scheduledTier,
              tierLabel: labels[sub.scheduledTier],
              plan: sub.scheduledPlan,
              at: sub.scheduledAt,
            }
          : null,
      pausedAt: chef.pausedAt,
      resume: chef.pausedAt ? this.resumeTerms(chef, labels, now) : null,
      confirmedBookings,
      /** Changing tier is open: grid on, approved, not on a tier the team sets. */
      canChange:
        grid.active && chef.isVerified && !chef.pausedAt && isGridTier(chef.tier),
      canPause: chef.isVerified && !chef.pausedAt,
      tiers: grid.active
        ? GRID_TIERS.map((tier) => ({
            tier,
            tierLabel: labels[tier],
            commissionBps: grid.tiers[tier].showcaseCommissionBps,
            committedMonthlyTtcCents: grid.tiers[tier].committedMonthlyTtcCents,
            monthlyTtcCents: grid.tiers[tier].monthlyTtcCents,
          }))
        : [],
    };
  }

  /** What a change would do and cost, for the confirmation window. Changes nothing. */
  async preview(clerkUserId: string, dto: SubscriptionChangeDto, now = new Date()) {
    const chef = await this.chef(clerkUserId);
    const { change, vatRateBps } = await this.plan(chef, dto, now);
    return this.changeView(change, vatRateBps);
  }

  async change(
    clerkUserId: string,
    dto: SubscriptionChangeDto & { returnUrl: string },
    now = new Date(),
  ) {
    const chef = await this.chef(clerkUserId);
    // Before anything is opened or closed: a refused change touches nothing.
    await this.plan(chef, dto, now);
    await this.billing.closeOpenCharges(chef.id);
    const { change, vatRateBps } = await this.plan(chef, dto, now);
    const plan = dto.tier === 'tier_1' ? null : dto.plan!;

    if (change.when === 'on_payment') {
      if (await this.unpaid(chef.id)) {
        throw new ConflictException({
          code: 'SUBSCRIPTION_UNPAID',
          message: 'A month is still unpaid: pay it before changing tier.',
        });
      }
      const url = await this.pay(
        {
          chefProfileId: chef.id,
          kind: change.kind,
          tier: dto.tier,
          plan: plan!,
          monthlyTtcCents: change.monthlyTtcCents,
          creditTtcCents: change.creditTtcCents,
          amountTtcCents: change.amountTtcCents,
          vatRateBps,
          commitmentMonths: plan === 'committed' ? COMMITMENT_MONTHS : null,
        },
        dto.returnUrl,
      );
      return this.outcome(clerkUserId, url);
    }

    if (change.when === 'now') {
      await this.prisma.$transaction([
        this.prisma.chefProfile.update({
          where: { id: chef.id },
          data: { tier: dto.tier },
        }),
        this.prisma.chefSubscription.updateMany({
          where: { chefProfileId: chef.id },
          data: NO_SUBSCRIPTION,
        }),
      ]);
    } else {
      await this.prisma.chefSubscription.update({
        where: { chefProfileId: chef.id },
        data: {
          scheduledTier: dto.tier,
          scheduledPlan: plan,
          scheduledPriceTtcCents: change.monthlyTtcCents,
          scheduledAt: change.at,
        },
      });
    }
    await this.record(chef, 'chef_subscription.change_asked', {
      from: chef.tier,
      to: dto.tier,
      plan,
      at: change.when === 'scheduled' ? change.at.toISOString() : 'now',
    });
    return this.outcome(clerkUserId);
  }

  /** The planned change is given up: everything goes on as it is. */
  async cancelScheduled(clerkUserId: string) {
    const chef = await this.chef(clerkUserId);
    const { count } = await this.prisma.chefSubscription.updateMany({
      where: { chefProfileId: chef.id, scheduledTier: { not: null } },
      data: NOTHING_SCHEDULED,
    });
    if (count === 1) await this.record(chef, 'chef_subscription.change_cancelled', {});
    return this.view(clerkUserId);
  }

  /** A month the card refused, paid on Stripe's page with whatever card. */
  async payUnpaid(clerkUserId: string, returnUrl: string) {
    const chef = await this.chef(clerkUserId);
    await this.billing.closeOpenCharges(chef.id);
    const owed = await this.unpaid(chef.id);
    if (!owed) {
      throw new ConflictException({
        code: 'NOTHING_TO_PAY',
        message: 'No month is left to pay.',
      });
    }
    return this.billing.checkout(owed.id, returnUrl);
  }

  /** Back from Stripe's page. */
  async confirm(clerkUserId: string, sessionId: string) {
    const chef = await this.chef(clerkUserId);
    const paid = await this.billing.confirmCheckout(chef.id, sessionId);
    return { paid, subscription: await this.view(clerkUserId) };
  }

  /**
   * Tier 1 and the storefront off at once; nothing is charged until they resume. The
   * confirmed prestations stay, at the commission they were booked with.
   */
  async pause(clerkUserId: string, now = new Date()) {
    const chef = await this.chef(clerkUserId);
    this.assertVerified(chef);
    if (chef.pausedAt) throw refuse('CHEF_PAUSED');
    await this.billing.closeOpenCharges(chef.id);
    const sub = chef.subscription;
    const held = {
      pausedTier: chef.tier,
      // An automatic suspension is lifted by its document, pause or not.
      pausedOnline: chef.isActive || chef.autoSuspendedAt !== null,
      pausedMonthsLeft: sub?.billed
        ? monthsLeft(sub.anchorAt, sub.currentPeriodEnd, sub.commitmentEndsAt)
        : null,
    };
    await this.prisma.$transaction(async (tx) => {
      const paused = await tx.chefProfile.updateMany({
        where: { id: chef.id, pausedAt: null },
        data: { pausedAt: now, isActive: false, tier: 'tier_1' },
      });
      if (paused.count !== 1) throw refuse('CHEF_PAUSED');
      await tx.chefSubscription.upsert({
        where: { chefProfileId: chef.id },
        update: held,
        create: { chefProfileId: chef.id, ...held },
      });
    });
    await this.record(chef, 'chef.paused', { tier: chef.tier });
    return this.view(clerkUserId);
  }

  /** Back to work. A month is charged unless the one already paid is still running. */
  async resume(clerkUserId: string, returnUrl: string, now = new Date()) {
    const chef = await this.chef(clerkUserId);
    if (!chef.pausedAt) {
      throw new ConflictException({
        code: 'CHEF_NOT_PAUSED',
        message: 'The activity is not paused.',
      });
    }
    await this.billing.closeOpenCharges(chef.id);
    const sub = chef.subscription!;
    let url: string | undefined;
    if (this.resumeCharge(chef, now) > 0) {
      url = await this.pay(
        {
          chefProfileId: chef.id,
          kind: 'resume',
          tier: sub.pausedTier!,
          plan: sub.plan!,
          monthlyTtcCents: sub.priceTtcCents!,
          creditTtcCents: 0,
          amountTtcCents: sub.priceTtcCents!,
          vatRateBps: sub.vatRateBps!,
          commitmentMonths: sub.pausedMonthsLeft || null,
        },
        returnUrl,
      );
    } else {
      await this.billing.endPause(chef.id);
    }
    if (!url) await this.record(chef, 'chef.resumed', { tier: sub.pausedTier });
    return this.outcome(clerkUserId, url);
  }

  async invoices(clerkUserId: string) {
    const chef = await this.chef(clerkUserId);
    const rows = await this.prisma.chefSubscriptionCharge.findMany({
      where: { chefProfileId: chef.id, status: 'paid', amountTtcCents: { gt: 0 } },
      orderBy: { paidAt: 'desc' },
      select: { id: true, invoiceSnapshot: true },
    });
    return rows.map((row) => {
      const s = row.invoiceSnapshot as unknown as SubscriptionInvoiceSnapshot;
      return {
        id: row.id,
        number: s.number,
        paidAt: s.paidAt,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        tierLabel: s.tierLabel,
        amountHtCents: s.amountHtCents,
        amountVatCents: s.amountVatCents,
        vatRateBps: s.vatRateBps,
        amountTtcCents: s.amountTtcCents,
      };
    });
  }

  async invoicePdf(clerkUserId: string, id: string) {
    const chef = await this.chef(clerkUserId);
    const row = await this.prisma.chefSubscriptionCharge.findFirst({
      where: { id, chefProfileId: chef.id, status: 'paid' },
      select: { invoiceNumber: true, invoiceSnapshot: true },
    });
    if (!row?.invoiceSnapshot) {
      throw new NotFoundException({
        code: 'INVOICE_NOT_FOUND',
        message: 'No such invoice.',
      });
    }
    const snapshot = row.invoiceSnapshot as unknown as SubscriptionInvoiceSnapshot;
    return {
      fileName: `${row.invoiceNumber}.pdf`,
      pdf: await renderSubscriptionInvoicePdf(snapshot),
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async chef(clerkUserId: string): Promise<Chef> {
    const chef = await this.prisma.chefProfile.findFirst({
      where: { user: { clerkUserId, deletedAt: null } },
      select: CHEF_SELECT,
    });
    if (!chef) {
      throw new NotFoundException({
        code: 'CHEF_PROFILE_NOT_FOUND',
        message: 'This account has no batch cooker profile.',
      });
    }
    return chef;
  }

  private assertVerified(chef: Chef) {
    if (!chef.isVerified) {
      throw new ForbiddenException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'The candidature must be approved first.',
      });
    }
  }

  private async plan(chef: Chef, dto: SubscriptionChangeDto, now: Date) {
    this.assertVerified(chef);
    if (chef.pausedAt) throw refuse('CHEF_PAUSED');
    const grid = await chefTierGridInForce(this.prisma);
    if (!grid.active) throw refuse('TIER_GRID_OFF');
    const sub = chef.subscription;
    const change = planChange(
      grid,
      {
        tier: chef.tier,
        plan: sub?.plan ?? null,
        billed: sub?.billed ?? false,
        priceTtcCents: sub?.priceTtcCents ?? null,
        currentPeriodStart: sub?.currentPeriodStart ?? null,
        currentPeriodEnd: sub?.currentPeriodEnd ?? null,
        commitmentEndsAt: sub?.commitmentEndsAt ?? null,
      },
      { tier: dto.tier, plan: dto.plan ?? null },
      now,
    );
    if ('refused' in change) throw refuse(change.refused);
    return { change, vatRateBps: grid.subscriptionVatRateBps };
  }

  private changeView(change: PlannedChange, vatRateBps: number) {
    const due = change.when === 'on_payment' ? change.amountTtcCents : 0;
    return {
      when: change.when,
      at: change.when === 'scheduled' ? change.at : null,
      commitmentEndsAt: change.when === 'now' ? null : change.commitmentEndsAt,
      creditTtcCents: change.when === 'on_payment' ? change.creditTtcCents : 0,
      dueTodayTtcCents: due,
      vatRateBps,
    };
  }

  /** Opens the charge and takes the saved card; the page's address when it cannot. */
  private async pay(
    data: Prisma.ChefSubscriptionChargeUncheckedCreateInput,
    returnUrl: string,
  ): Promise<string | undefined> {
    await this.prisma.chefSubscription.upsert({
      where: { chefProfileId: data.chefProfileId },
      update: {},
      create: { chefProfileId: data.chefProfileId },
    });
    let charge: { id: string };
    try {
      charge = await this.prisma.chefSubscriptionCharge.create({ data });
    } catch (error) {
      // `uq_…_open_change`: a second click while the first is being paid.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      throw new ConflictException({
        code: 'PAYMENT_IN_PROGRESS',
        message: 'A payment is in progress: wait a moment, then reload.',
      });
    }
    if ((await this.billing.chargeSavedCard(charge.id)) === 'paid') return undefined;
    return (await this.billing.checkout(charge.id, returnUrl)).url;
  }

  private async outcome(clerkUserId: string, checkoutUrl?: string) {
    return {
      checkoutUrl: checkoutUrl ?? null,
      subscription: await this.view(clerkUserId),
    };
  }

  private unpaid(chefProfileId: string) {
    return this.prisma.chefSubscriptionCharge.findFirst({
      where: { chefProfileId, kind: 'renewal', status: { in: ['failed', 'pending'] } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, amountTtcCents: true },
    });
  }

  private resumeCharge(chef: Chef, now: Date): number {
    const sub = chef.subscription;
    if (!sub?.billed || (sub.currentPeriodEnd && sub.currentPeriodEnd > now)) return 0;
    return sub.priceTtcCents ?? 0;
  }

  private resumeTerms(
    chef: Chef,
    labels: Record<GridTier | 'tier_4', string>,
    now: Date,
  ) {
    const sub = chef.subscription!;
    const tier = sub.pausedTier ?? 'tier_1';
    const dueTodayTtcCents = this.resumeCharge(chef, now);
    const months = sub.pausedMonthsLeft ?? 0;
    return {
      tier,
      tierLabel: labels[tier],
      plan: sub.plan as ChefSubscriptionPlan | null,
      priceTtcCents: sub.billed ? (sub.priceTtcCents ?? 0) : 0,
      dueTodayTtcCents,
      /** Online before the pause: the storefront comes back with the activity. */
      online: sub.pausedOnline,
      commitmentMonthsLeft: months,
      commitmentEndsAt:
        dueTodayTtcCents > 0
          ? months > 0
            ? addMonths(now, months)
            : null
          : sub.commitmentEndsAt && sub.commitmentEndsAt > now
            ? sub.commitmentEndsAt
            : null,
    };
  }

  private async record(
    chef: Chef,
    action: string,
    metadata: Prisma.InputJsonObject | Record<string, unknown>,
  ) {
    this.logger.log({ event: action, chefProfileId: chef.id });
    await this.audit.record({
      actorType: 'chef',
      actorUserId: chef.userId,
      action,
      subjectType: 'chef_profile',
      subjectId: chef.id,
      metadata,
    });
  }
}
