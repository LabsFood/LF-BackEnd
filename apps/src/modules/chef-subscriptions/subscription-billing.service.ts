import { parisYear } from '../../common/paris-time';
import {
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';

import { AuditService } from '../../common/audit/audit.service';
import type {
  ChefSubscription,
  ChefSubscriptionCharge,
  Prisma,
} from '../../generated/prisma/client';
import { StripeService } from '../../integrations/stripe.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ChefDossierCron } from '../chef-onboarding/services/chef-dossier.cron';
import { NotificationsService } from '../notifications/notifications.service';
import { invoicesUploaded } from '../payments/legacy-invoicing';
import { assertOwnSiteUrl } from '../payments/own-site-url';
import { htOf } from '../payments/payouts/net-price';
import { legalNameMention, sasIdentity } from '../payments/sas-identity';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import { CHEF_LEGAL_SELECT } from '../users/chef-legal.views';
import { addMonths, RETRY_DAYS } from './domain/subscription.rules';
import type { SubscriptionInvoiceSnapshot } from './subscription-invoice';

export const SUBSCRIPTION_PURPOSE = 'chef_subscription';
/** `LF-ABO-<year>-NNNN`: its own sequence, without a gap. */
export const INVOICE_PREFIX = (year: number) => `LF-ABO-${year}-`;
/** Serialises the numbering: any constant no other lock uses. */
const INVOICE_LOCK = 7_322_026;
/** Stripe's own minimum is 30 minutes. */
const CHECKOUT_MINUTES = 31;
const DAY_MS = 86_400_000;

export const paymentsUnavailable = () =>
  new ServiceUnavailableException({
    code: 'PAYMENTS_UNAVAILABLE',
    message: 'Stripe is not configured (STRIPE_SECRET_KEY missing).',
  });

const paymentInProgress = () =>
  new ConflictException({
    code: 'PAYMENT_IN_PROGRESS',
    message: 'A payment is in progress: wait a moment, then reload.',
  });

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

/** Committing on the same tier waits for the month only, the rest for the commitment. */
function scheduledAfterPause(sub: ChefSubscription): Date | null {
  const { commitmentEndsAt, currentPeriodEnd } = sub;
  if (sub.scheduledTier === sub.pausedTier && sub.scheduledPlan === 'committed') {
    return currentPeriodEnd;
  }
  return commitmentEndsAt && currentPeriodEnd && commitmentEndsAt > currentPeriodEnd
    ? commitmentEndsAt
    : currentPeriodEnd;
}

/**
 * The money side of the batch cookers' subscriptions: each month is one card payment on
 * the platform account, charged by this API on the card saved at the first one. A charge
 * takes effect in `settle`, once, whoever brings the news: the call that charged, the
 * return from Stripe's page, or the webhook.
 */
@Injectable()
export class SubscriptionBillingService {
  private readonly logger = new Logger(SubscriptionBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly dossier: ChefDossierCron,
    private readonly notifications: NotificationsService,
  ) {}

  /** The saved card, off session. A refusal leaves the charge `failed`. */
  async chargeSavedCard(chargeId: string): Promise<'paid' | 'refused' | 'no_card'> {
    if (!this.stripe.configured) throw paymentsUnavailable();
    const charge = await this.prisma.chefSubscriptionCharge.findUniqueOrThrow({
      where: { id: chargeId },
    });
    if (charge.amountTtcCents === 0) {
      await this.settle(charge.id, null);
      return 'paid';
    }
    const card = await this.prisma.chefSubscription.findUnique({
      where: { chefProfileId: charge.chefProfileId },
      select: { stripeCustomerId: true, stripePaymentMethodId: true },
    });
    if (!card?.stripeCustomerId || !card.stripePaymentMethodId) return 'no_card';

    // `processing` first, with the attempt number that makes the Stripe call replayable:
    // after a crash the same attempt is sent again and never charges twice.
    if (charge.status !== 'processing') {
      const claimed = await this.prisma.chefSubscriptionCharge.updateMany({
        where: { id: charge.id, status: charge.status, attempts: charge.attempts },
        data: { status: 'processing', attempts: { increment: 1 }, nextAttemptAt: null },
      });
      if (claimed.count !== 1) throw paymentInProgress();
      charge.attempts += 1;
    }

    const stripe = this.stripe.getClient();
    let intent: Stripe.PaymentIntent;
    try {
      intent = await stripe.paymentIntents.create(
        {
          amount: charge.amountTtcCents,
          currency: 'eur',
          customer: card.stripeCustomerId,
          payment_method: card.stripePaymentMethodId,
          payment_method_types: ['card'],
          off_session: true,
          confirm: true,
          description: 'Abonnement batch cooker Lab’s Food',
          metadata: this.metadata(charge),
        },
        { idempotencyKey: `chef-subscription-${charge.id}-${charge.attempts}` },
      );
    } catch (error) {
      const failure = error as { type?: string; code?: string; decline_code?: string };
      const refused =
        failure.type === 'StripeCardError' ||
        failure.type === 'StripeInvalidRequestError';
      // Stripe unreachable: the payment may exist. Left `processing`, the job asks again.
      if (!refused) throw error;
      await this.fail(charge, failure.decline_code ?? failure.code ?? 'card_error');
      return 'refused';
    }
    if (intent.status === 'succeeded') {
      await this.settle(charge.id, intent);
      return 'paid';
    }
    // The bank wants the person (3-D Secure): they pay on Stripe's page instead, so this
    // intent must not be payable any more.
    await stripe.paymentIntents.cancel(intent.id);
    await this.fail(charge, intent.status);
    return 'refused';
  }

  /** Stripe's page for a charge. The card used there becomes the subscription's. */
  async checkout(chargeId: string, returnUrl: string): Promise<{ url: string }> {
    if (!this.stripe.configured) throw paymentsUnavailable();
    assertOwnSiteUrl(
      this.config,
      returnUrl,
      'returnUrl must point at a Lab’s Food site.',
    );
    const charge = await this.prisma.chefSubscriptionCharge.findUniqueOrThrow({
      where: { id: chargeId },
    });
    // A second click while the page is open: the same page, never two to pay.
    if (charge.status === 'pending' && charge.checkoutSessionId) {
      const open = await this.stripe
        .getClient()
        .checkout.sessions.retrieve(charge.checkoutSessionId);
      if (open.status === 'open' && open.url) return { url: open.url };
    }
    const [customer, labels] = await Promise.all([
      this.customerFor(charge.chefProfileId),
      chefTierLabels(this.prisma),
    ]);
    const back = (outcome: string) => {
      const url = new URL(returnUrl);
      url.searchParams.set('abonnement', outcome);
      return url.toString();
    };
    const metadata = this.metadata(charge);
    const session = await this.stripe.getClient().checkout.sessions.create({
      mode: 'payment',
      customer,
      payment_method_types: ['card'],
      locale: 'fr',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'eur',
            unit_amount: charge.amountTtcCents,
            product_data: { name: `Abonnement ${labels[charge.tier]} (TTC)` },
          },
        },
      ],
      // Saved for the months to come, charged without the person there.
      payment_intent_data: { setup_future_usage: 'off_session', metadata },
      metadata,
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
      // Stripe's placeholder, appended raw, never encoded.
      success_url: `${back('paye')}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: back('annule'),
    });
    const moved = await this.prisma.chefSubscriptionCharge.updateMany({
      where: {
        id: charge.id,
        status: { in: ['pending', 'failed'] },
        // Two clicks at once: the page saved first is the one that stays.
        checkoutSessionId: charge.checkoutSessionId,
      },
      data: { status: 'pending', checkoutSessionId: session.id, nextAttemptAt: null },
    });
    if (moved.count !== 1) {
      await this.stripe.getClient().checkout.sessions.expire(session.id);
      throw paymentInProgress();
    }
    return { url: session.url ?? '' };
  }

  /** Back from Stripe's page, without waiting for the webhook. */
  async confirmCheckout(chefProfileId: string, sessionId: string): Promise<boolean> {
    const charge = await this.prisma.chefSubscriptionCharge.findFirst({
      where: { chefProfileId, checkoutSessionId: sessionId },
    });
    if (!charge) return false;
    if (charge.status === 'paid') return true;
    if (!this.stripe.configured) throw paymentsUnavailable();
    return this.settleIfPaid(charge.id, sessionId);
  }

  /**
   * Closes what is open before anything else changes: a page still payable would bring
   * back a change given up since. Paid meanwhile, it is settled and the caller stops.
   */
  async closeOpenCharges(chefProfileId: string): Promise<void> {
    const open = await this.prisma.chefSubscriptionCharge.findMany({
      where: { chefProfileId, status: { in: ['pending', 'processing'] } },
    });
    for (const charge of open) {
      if (charge.status === 'processing') throw paymentInProgress();
      if (await this.closeCheckout(charge)) {
        throw new ConflictException({
          code: 'SUBSCRIPTION_JUST_PAID',
          message: 'The payment has just been received: reload to see the subscription.',
        });
      }
    }
  }

  /** True when the page had been paid. A month still owed goes back to `failed`. */
  async closeCheckout(charge: ChefSubscriptionCharge): Promise<boolean> {
    if (charge.checkoutSessionId) {
      if (!this.stripe.configured) throw paymentsUnavailable();
      if (await this.settleIfPaid(charge.id, charge.checkoutSessionId)) return true;
      const sessions = this.stripe.getClient().checkout.sessions;
      const session = await sessions.retrieve(charge.checkoutSessionId);
      if (session.status === 'open') await sessions.expire(session.id);
      // Submitted, its answer not known yet.
      else if (session.status === 'complete') throw paymentInProgress();
    }
    const closed = await this.prisma.chefSubscriptionCharge.updateMany({
      where: {
        id: charge.id,
        status: 'pending',
        checkoutSessionId: charge.checkoutSessionId,
      },
      data: { status: charge.kind === 'renewal' ? 'failed' : 'cancelled' },
    });
    if (closed.count === 1) return false;
    // A page was opened since the charge was read (two clicks at once): that one is closed
    // too, or it would stay payable for a change given up.
    const fresh = await this.prisma.chefSubscriptionCharge.findUniqueOrThrow({
      where: { id: charge.id },
    });
    return fresh.status === 'pending' ? this.closeCheckout(fresh) : false;
  }

  /** `payment_intent.*` of a subscription. A refusal is handled where it was charged. */
  async handleIntent(type: string, intent: Stripe.PaymentIntent): Promise<boolean> {
    if (intent.metadata?.purpose !== SUBSCRIPTION_PURPOSE) return false;
    if (type === 'payment_intent.succeeded' && intent.metadata.chargeId) {
      await this.settle(intent.metadata.chargeId, intent);
    }
    return true;
  }

  /**
   * The payment is in: the invoice is numbered (unless admins upload them) and, for a change, the tier, the price and
   * the commitment start now. Idempotent.
   */
  async settle(chargeId: string, intent: Stripe.PaymentIntent | null): Promise<void> {
    const before = await this.prisma.chefSubscriptionCharge.findUniqueOrThrow({
      where: { id: chargeId },
    });
    if (before.status === 'paid') return;
    const paymentMethodId = idOf(intent?.payment_method);
    const cardLast4 = paymentMethodId ? await this.last4(paymentMethodId) : null;
    const labels = await chefTierLabels(this.prisma);
    const paidAt = new Date();
    const change = before.kind !== 'renewal';
    const periodStart = change ? paidAt : before.periodStart!;
    const periodEnd = change ? addMonths(paidAt, 1) : before.periodEnd!;

    const settled = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.chefSubscriptionCharge.updateMany({
        where: { id: chargeId, status: { not: 'paid' } },
        data: {
          status: 'paid',
          paidAt,
          periodStart,
          periodEnd,
          nextAttemptAt: null,
          failureReason: null,
          stripePaymentIntentId: intent?.id ?? null,
        },
      });
      if (moved.count === 0) return false;
      // While admins upload the invoices, issuing one here would invoice the month twice.
      if (!invoicesUploaded(this.config)) {
        const invoice = await this.invoice(
          tx,
          { ...before, paidAt, periodStart, periodEnd },
          labels[before.tier],
        );
        await tx.chefSubscriptionCharge.update({
          where: { id: chargeId },
          data: {
            invoiceNumber: invoice.number,
            invoiceSnapshot: invoice as unknown as Prisma.InputJsonValue,
          },
        });
      }
      await tx.chefSubscription.update({
        where: { chefProfileId: before.chefProfileId },
        data: {
          ...(paymentMethodId
            ? { stripePaymentMethodId: paymentMethodId, cardLast4 }
            : {}),
          ...(change
            ? {
                plan: before.plan,
                billed: true,
                priceTtcCents: before.monthlyTtcCents,
                vatRateBps: before.vatRateBps,
                anchorAt: paidAt,
                currentPeriodStart: periodStart,
                currentPeriodEnd: periodEnd,
                commitmentEndsAt: before.commitmentMonths
                  ? addMonths(paidAt, before.commitmentMonths)
                  : null,
              }
            : {}),
          // A new subscription replaces what was planned; a resumed one keeps it.
          ...(before.kind === 'start' || before.kind === 'upgrade'
            ? {
                scheduledTier: null,
                scheduledPlan: null,
                scheduledPriceTtcCents: null,
                scheduledAt: null,
              }
            : {}),
        },
      });
      if (change && before.kind !== 'resume') {
        await tx.chefProfile.update({
          where: { id: before.chefProfileId },
          data: { tier: before.tier },
        });
      }
      return true;
    });
    if (!settled) return;

    this.logger.log({
      event: 'chef_subscription.paid',
      chargeId,
      chefProfileId: before.chefProfileId,
      kind: before.kind,
    });
    await this.audit.record({
      actorType: 'system',
      action: 'chef_subscription.paid',
      subjectType: 'chef_profile',
      subjectId: before.chefProfileId,
      metadata: {
        chargeId,
        kind: before.kind,
        tier: before.tier,
        plan: before.plan,
        amountTtcCents: before.amountTtcCents,
      },
    });
    if (before.kind === 'resume') await this.endPause(before.chefProfileId);
  }

  /**
   * Out of the pause: the tier comes back, and the storefront if it was on. The dossier
   * decides the latter as after a suspension, in case a document expired meanwhile.
   */
  async endPause(chefProfileId: string): Promise<void> {
    const subscription = await this.prisma.chefSubscription.findUniqueOrThrow({
      where: { chefProfileId },
    });
    if (!subscription.pausedTier) return;
    const chef = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.chefSubscription.updateMany({
        where: { chefProfileId, pausedTier: { not: null } },
        data: {
          pausedTier: null,
          pausedOnline: false,
          pausedMonthsLeft: null,
          // A change planned before the pause waits for the end of what is left.
          ...(subscription.scheduledTier
            ? { scheduledAt: scheduledAfterPause(subscription) }
            : {}),
        },
      });
      if (claimed.count !== 1) return null;
      return tx.chefProfile.update({
        where: { id: chefProfileId },
        data: { tier: subscription.pausedTier!, pausedAt: null },
        select: { application: { select: { id: true } } },
      });
    });
    if (!chef || !subscription.pausedOnline) return;
    if (!chef.application) {
      await this.prisma.chefProfile.update({
        where: { id: chefProfileId },
        data: { isActive: true },
      });
      return;
    }
    await this.prisma.chefProfile.update({
      where: { id: chefProfileId },
      data: { autoSuspendedAt: new Date() },
    });
    await this.dossier.refreshActivation(chefProfileId);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private metadata(charge: ChefSubscriptionCharge) {
    return {
      purpose: SUBSCRIPTION_PURPOSE,
      chargeId: charge.id,
      chefProfileId: charge.chefProfileId,
    };
  }

  private async settleIfPaid(chargeId: string, sessionId: string): Promise<boolean> {
    const session = await this.stripe
      .getClient()
      .checkout.sessions.retrieve(sessionId, { expand: ['payment_intent'] });
    if (session.payment_status !== 'paid') return false;
    const intent = session.payment_intent;
    await this.settle(chargeId, intent && typeof intent !== 'string' ? intent : null);
    return true;
  }

  /** A change refused is over; a month refused is tried again, then paid by hand. */
  private async fail(charge: ChefSubscriptionCharge, reason: string) {
    const renewal = charge.kind === 'renewal';
    const retryIn = renewal ? RETRY_DAYS[charge.attempts - 1] : undefined;
    await this.prisma.chefSubscriptionCharge.updateMany({
      where: { id: charge.id, status: 'processing' },
      data: {
        // `pending`: the same charge goes on on Stripe's page (`checkout`).
        status: renewal ? 'failed' : 'pending',
        failureReason: reason,
        nextAttemptAt: retryIn ? new Date(Date.now() + retryIn * DAY_MS) : null,
      },
    });
    this.logger.warn({
      event: 'chef_subscription.refused',
      chargeId: charge.id,
      chefProfileId: charge.chefProfileId,
      kind: charge.kind,
      attempts: charge.attempts,
      reason,
    });
    if (!renewal || charge.attempts > 1) return;
    const chef = await this.prisma.chefProfile.findUniqueOrThrow({
      where: { id: charge.chefProfileId },
      select: { userId: true },
    });
    await this.notifications.notify(chef.userId, 'chef_subscription.payment_failed', {
      type: 'chef_profile',
      id: charge.chefProfileId,
    });
  }

  private async customerFor(chefProfileId: string): Promise<string> {
    const [row, chef] = await Promise.all([
      this.prisma.chefSubscription.findUnique({ where: { chefProfileId } }),
      this.prisma.chefProfile.findUniqueOrThrow({
        where: { id: chefProfileId },
        select: { displayName: true, legalName: true, user: { select: { email: true } } },
      }),
    ]);
    if (row?.stripeCustomerId) return row.stripeCustomerId;
    const customer = await this.stripe.getClient().customers.create(
      {
        email: chef.user.email,
        name: chef.legalName ?? chef.displayName,
        metadata: { chefProfileId, purpose: SUBSCRIPTION_PURPOSE },
      },
      { idempotencyKey: `chef-subscription-customer-${chefProfileId}` },
    );
    await this.prisma.chefSubscription.upsert({
      where: { chefProfileId },
      update: { stripeCustomerId: customer.id },
      create: { chefProfileId, stripeCustomerId: customer.id },
    });
    return customer.id;
  }

  /** For display only: a failure never holds a payment back. */
  private async last4(paymentMethodId: string): Promise<string | null> {
    try {
      const method = await this.stripe
        .getClient()
        .paymentMethods.retrieve(paymentMethodId);
      return method.card?.last4 ?? null;
    } catch {
      return null;
    }
  }

  private async invoice(
    tx: Prisma.TransactionClient,
    charge: ChefSubscriptionCharge & { paidAt: Date; periodStart: Date; periodEnd: Date },
    tierLabel: string,
  ): Promise<SubscriptionInvoiceSnapshot> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${INVOICE_LOCK})`;
    const prefix = INVOICE_PREFIX(parisYear(charge.paidAt));
    const [issued, chef] = await Promise.all([
      tx.chefSubscriptionCharge.count({
        where: { invoiceNumber: { startsWith: prefix } },
      }),
      tx.chefProfile.findUniqueOrThrow({
        where: { id: charge.chefProfileId },
        select: {
          ...CHEF_LEGAL_SELECT,
          displayName: true,
          user: { select: { fullName: true } },
        },
      }),
    ]);
    const amountHtCents = htOf(charge.amountTtcCents, charge.vatRateBps);
    const sas = sasIdentity();
    return {
      number: `${prefix}${String(issued + 1).padStart(4, '0')}`,
      paidAt: charge.paidAt.toISOString(),
      periodStart: charge.periodStart.toISOString(),
      periodEnd: charge.periodEnd.toISOString(),
      tierLabel,
      plan: charge.plan,
      monthlyTtcCents: charge.monthlyTtcCents,
      creditTtcCents: charge.creditTtcCents,
      amountTtcCents: charge.amountTtcCents,
      amountHtCents,
      amountVatCents: charge.amountTtcCents - amountHtCents,
      vatRateBps: charge.vatRateBps,
      buyer: {
        name: chef.legalName ?? chef.user.fullName ?? chef.displayName,
        siren: chef.siren,
        address: chef.businessAddress,
        vatNumber: chef.vatNumber,
      },
      seller: {
        name: sas.name,
        siren: sas.siren,
        address: sas.address,
        vatNumber: process.env.SAS_VAT_NUMBER?.trim() || null,
        legalMention: legalNameMention(sas),
      },
    };
  }
}
