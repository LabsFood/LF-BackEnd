import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';

import { Prisma, PrismaClient } from '../../generated/prisma/client';
import { DEFAULT_CHEF_TIER_GRID } from '../platform-settings/chef-tier-grid';
import { ChefSubscriptionsCron } from './chef-subscriptions.cron';
import { ChefSubscriptionsService } from './chef-subscriptions.service';
import { addMonths } from './domain/subscription.rules';
import { SubscriptionBillingService } from './subscription-billing.service';

/**
 * The life of a subscription on a real database, Stripe replaced by a card that says yes
 * or no: `SUBSCRIPTIONS_IT_DB=postgresql://… npx jest chef-subscriptions.integration`.
 */
const url = process.env.SUBSCRIPTIONS_IT_DB;
const suite = url ? describe : describe.skip;
const RETURN = 'https://batchcooking.labsfood.fr/retour-stripe?vers=/espace-chef/x';
const HOUR = 3_600_000;

suite('chef subscriptions (database)', () => {
  let prisma: PrismaClient;
  let service: ChefSubscriptionsService;
  let billing: SubscriptionBillingService;
  let cron: ChefSubscriptionsCron;
  let chefId: string;
  let clerkId: string;
  let refuses: boolean;
  let invoicingMode: string;
  const charged: { amount: number; key: string }[] = [];
  const sessions = new Map<string, Record<string, unknown>>();
  const notify = jest.fn();
  const refreshActivation = jest.fn();

  const client = {
    customers: { create: () => Promise.resolve({ id: `cus_${randomUUID()}` }) },
    paymentMethods: { retrieve: () => Promise.resolve({ card: { last4: '4242' } }) },
    paymentIntents: {
      create: (params: { amount: number }, options: { idempotencyKey: string }) => {
        if (refuses) {
          return Promise.reject(
            Object.assign(new Error('no'), {
              type: 'StripeCardError',
              decline_code: 'insufficient_funds',
            }),
          );
        }
        charged.push({ amount: params.amount, key: options.idempotencyKey });
        return Promise.resolve({
          id: `pi_${randomUUID()}`,
          status: 'succeeded',
          payment_method: 'pm_1',
        });
      },
      cancel: jest.fn(),
    },
    checkout: {
      sessions: {
        create: (params: Record<string, unknown>) => {
          const id = `cs_${randomUUID()}`;
          sessions.set(id, { ...params, id, status: 'open', payment_status: 'unpaid' });
          return Promise.resolve({ id, url: `https://checkout.stripe.com/${id}` });
        },
        retrieve: (id: string) => Promise.resolve(sessions.get(id)),
        expire: (id: string) => {
          sessions.get(id)!.status = 'expired';
          return Promise.resolve({});
        },
      },
    },
  };

  /** The batch cooker pays on Stripe's page. */
  const payPage = (checkoutUrl: string | null) => {
    const id = checkoutUrl!.split('/').pop()!;
    Object.assign(sessions.get(id)!, {
      status: 'complete',
      payment_status: 'paid',
      payment_intent: { id: `pi_${randomUUID()}`, payment_method: 'pm_1' },
    });
    return id;
  };
  const chef = () =>
    prisma.chefProfile.findUniqueOrThrow({
      where: { id: chefId },
      include: { subscription: true, subscriptionCharges: true },
    });
  const subscribe = async (
    tier: 'tier_2' | 'tier_3' = 'tier_2',
    plan: 'committed' | 'monthly' = 'committed',
  ) => {
    const { checkoutUrl } = await service.change(clerkId, {
      tier,
      plan,
      returnUrl: RETURN,
    });
    return service.confirm(clerkId, payPage(checkoutUrl));
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const value = JSON.parse(
      JSON.stringify({ ...DEFAULT_CHEF_TIER_GRID, active: true }),
    ) as Prisma.InputJsonObject;
    await prisma.platformSetting.upsert({
      where: { key: 'chef_tier_grid' },
      update: { value },
      create: { key: 'chef_tier_grid', value },
    });
    const stripe = { configured: true, getClient: () => client };
    const audit = { record: jest.fn() };
    billing = new SubscriptionBillingService(
      prisma as never,
      stripe as never,
      {
        get: (key: string) =>
          key === 'payments.invoicingMode'
            ? invoicingMode
            : ['https://batchcooking.labsfood.fr'],
      } as never,
      audit as never,
      { refreshActivation } as never,
      { notify } as never,
    );
    service = new ChefSubscriptionsService(prisma as never, billing, audit as never);
    cron = new ChefSubscriptionsCron(prisma as never, stripe as never, billing);
  });

  beforeEach(async () => {
    refuses = false;
    invoicingMode = 'generated';
    charged.length = 0;
    notify.mockClear();
    refreshActivation.mockClear();
    // The clock reads every row: those of the former tests would be charged too.
    await prisma.chefSubscriptionCharge.deleteMany();
    await prisma.chefSubscription.deleteMany();
    clerkId = `it_${randomUUID()}`;
    const user = await prisma.user.create({
      data: { clerkUserId: clerkId, email: `${clerkId}@exemple.fr`, role: 'chef' },
    });
    const profile = await prisma.chefProfile.create({
      data: {
        userId: user.id,
        displayName: 'Camille',
        isVerified: true,
        isActive: true,
      },
    });
    chefId = profile.id;
  });

  afterAll(() => prisma.$disconnect());

  it('starts nothing before the first payment, then the tier, the card and the invoice', async () => {
    const asked = await service.change(clerkId, {
      tier: 'tier_2',
      plan: 'committed',
      returnUrl: RETURN,
    });
    expect(asked.subscription).toMatchObject({ tier: 'tier_1', subscription: null });
    const { paid, subscription } = await service.confirm(
      clerkId,
      payPage(asked.checkoutUrl),
    );
    expect(paid).toBe(true);
    expect(subscription).toMatchObject({
      tier: 'tier_2',
      commissionBps: 2000,
      cardLast4: '4242',
      subscription: { plan: 'committed', priceTtcCents: 2999, billed: true },
    });
    const [charge] = (await chef()).subscriptionCharges;
    expect(charge.invoiceNumber).toMatch(/^LF-ABO-\d{4}-\d{4}$/);
    expect(charge.invoiceSnapshot).toMatchObject({
      number: charge.invoiceNumber,
      amountHtCents: 2499,
      amountVatCents: 500,
      amountTtcCents: 2999,
    });
  });

  it('issues no invoice of its own while admins upload them', async () => {
    invoicingMode = 'upload';
    await subscribe();
    const [charge] = (await chef()).subscriptionCharges;
    expect(charge).toMatchObject({
      status: 'paid',
      invoiceNumber: null,
      invoiceSnapshot: null,
    });
  });

  it('settles once, whoever brings the news', async () => {
    await subscribe();
    const [charge] = (await chef()).subscriptionCharges;
    const intent = {
      id: charge.stripePaymentIntentId,
      metadata: { purpose: 'chef_subscription', chargeId: charge.id },
    };
    await billing.handleIntent('payment_intent.succeeded', intent as never);
    expect((await chef()).subscriptionCharges).toEqual([charge]);
  });

  it('goes up on the saved card, less what is left of the month', async () => {
    await subscribe();
    const { checkoutUrl, subscription } = await service.change(clerkId, {
      tier: 'tier_3',
      plan: 'committed',
      returnUrl: RETURN,
    });
    expect(checkoutUrl).toBeNull();
    expect(subscription).toMatchObject({ tier: 'tier_3', commissionBps: 1500 });
    expect(charged).toHaveLength(1);
    // A day used at most: 7999 less nearly all of 2999.
    expect(charged[0].amount).toBeGreaterThanOrEqual(5000);
    expect(charged[0].amount).toBeLessThan(5200);
  });

  it('settles once when the same request is sent twice at once', async () => {
    const ask = () =>
      service.change(clerkId, { tier: 'tier_2', plan: 'monthly', returnUrl: RETURN });
    const before = sessions.size;
    await Promise.allSettled([ask(), ask()]);
    // Whatever the order, one page at most can still be paid.
    const open = [...sessions.values()]
      .slice(before)
      .filter((session) => session.status === 'open');
    expect(open).toHaveLength(1);
  });

  it('closes a page opened after the charge was read', async () => {
    const asked = await service.change(clerkId, {
      tier: 'tier_2',
      plan: 'monthly',
      returnUrl: RETURN,
    });
    const [charge] = (await chef()).subscriptionCharges;
    // As read by another click, a moment before the page was saved on it.
    await billing.closeCheckout({ ...charge, checkoutSessionId: null });
    expect(sessions.get(asked.checkoutUrl!.split('/').pop()!)!.status).toBe('expired');
    expect((await chef()).subscriptionCharges[0].status).toBe('cancelled');
  });

  it('gives up an unpaid page before opening another', async () => {
    const first = await service.change(clerkId, {
      tier: 'tier_2',
      plan: 'monthly',
      returnUrl: RETURN,
    });
    await subscribe('tier_3', 'monthly');
    expect(sessions.get(first.checkoutUrl!.split('/').pop()!)!.status).toBe('expired');
    const { subscriptionCharges, tier } = await chef();
    expect(tier).toBe('tier_3');
    expect(subscriptionCharges.map((c) => c.status).sort()).toEqual([
      'cancelled',
      'paid',
    ]);
  });

  it('goes down at the end of the commitment, and can change its mind', async () => {
    await subscribe();
    const asked = await service.change(clerkId, { tier: 'tier_1', returnUrl: RETURN });
    const end = (await chef()).subscription!.commitmentEndsAt!;
    expect(asked.subscription.scheduled).toMatchObject({ tier: 'tier_1', at: end });
    expect((await service.cancelScheduled(clerkId)).scheduled).toBeNull();

    await service.change(clerkId, { tier: 'tier_1', returnUrl: RETURN });
    await cron.run(new Date(+end - HOUR));
    expect((await chef()).tier).toBe('tier_2');
    await cron.run(new Date(+end + HOUR));
    expect(await chef()).toMatchObject({
      tier: 'tier_1',
      subscription: { billed: false, plan: null },
    });
  });

  it('charges each month once', async () => {
    await subscribe('tier_2', 'monthly');
    const end = (await chef()).subscription!.currentPeriodEnd!;
    const later = new Date(+end + HOUR);
    await Promise.all([cron.run(later), cron.run(later)]);
    await cron.run(later);
    expect(charged.map((c) => c.amount)).toEqual([3299]);
    const anchor = (await chef()).subscription!.anchorAt!;
    expect((await chef()).subscription!.currentPeriodEnd).toEqual(addMonths(anchor, 2));
  });

  it('tells the batch cooker about a refused month, tries again, then lets them pay', async () => {
    await subscribe('tier_2', 'monthly');
    const end = (await chef()).subscription!.currentPeriodEnd!;
    refuses = true;
    await cron.run(new Date(+end + HOUR));
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await service.view(clerkId)).unpaid).toEqual({ amountTtcCents: 3299 });
    await expect(
      service.change(clerkId, { tier: 'tier_3', plan: 'monthly', returnUrl: RETURN }),
    ).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_UNPAID' } });

    const { url: page } = await service.payUnpaid(clerkId, RETURN);
    const { paid, subscription } = await service.confirm(clerkId, payPage(page));
    expect(paid).toBe(true);
    expect(subscription.unpaid).toBeNull();
  });

  it('replays a payment cut short with the same Stripe key', async () => {
    await subscribe('tier_2', 'monthly');
    const end = (await chef()).subscription!.currentPeriodEnd!;
    const create = jest
      .spyOn(client.paymentIntents, 'create')
      .mockRejectedValueOnce(
        Object.assign(new Error('down'), { type: 'StripeAPIError' }),
      );
    await cron.run(new Date(+end + HOUR));
    const cut = (await chef()).subscriptionCharges.find((c) => c.kind === 'renewal')!;
    expect(cut.status).toBe('processing');
    await cron.run(new Date(+end + 3 * HOUR + Date.now()));
    expect(create.mock.calls[0][1]).toEqual(create.mock.calls[1][1]);
    create.mockRestore();
  });

  it('pauses: storefront off, nothing charged, the months left kept', async () => {
    await subscribe();
    const paused = await service.pause(clerkId);
    expect(paused).toMatchObject({
      tier: 'tier_1',
      subscription: null,
      resume: { tier: 'tier_2', dueTodayTtcCents: 0, commitmentMonthsLeft: 11 },
    });
    expect((await chef()).isActive).toBe(false);
    const end = (await chef()).subscription!.currentPeriodEnd!;
    const later = new Date(+end + 60 * 24 * HOUR);
    await cron.run(later);
    expect(charged).toHaveLength(0);

    // Long after the month paid: a month is charged, and the 11 months run again.
    await service.resume(clerkId, RETURN, later);
    expect(charged.map((c) => c.amount)).toEqual([2999]);
    const back = await chef();
    expect(back).toMatchObject({ tier: 'tier_2', isActive: true, pausedAt: null });
    expect(back.subscription!.commitmentEndsAt).toEqual(
      addMonths(back.subscription!.anchorAt!, 11),
    );
  });

  it('comes back free of charge while the month paid is running', async () => {
    await subscribe();
    const before = (await chef()).subscription!.commitmentEndsAt;
    await service.pause(clerkId);
    const { checkoutUrl } = await service.resume(clerkId, RETURN);
    expect(checkoutUrl).toBeNull();
    expect(charged).toHaveLength(0);
    expect((await chef()).subscription!.commitmentEndsAt).toEqual(before);
  });

  it('never charges a deleted account', async () => {
    await subscribe('tier_2', 'monthly');
    const { userId, subscription } = await chef();
    await prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    await cron.run(new Date(+subscription!.currentPeriodEnd! + HOUR));
    expect(charged).toHaveLength(0);
  });
});
