import { randomBytes, randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../prisma/prisma.service';
import { ChefPayoutsService } from '../payments/payouts/chef-payouts.service';
import { bookingCoverage } from '../payments/payment-settlement';
import { withheldCommission } from '../payments/payouts/net-price';
import { AdminCodesService } from './admin-codes.service';
import { BookingCodesService, type BookingCodesInput } from './booking-codes.service';
import { ClientCodesService } from './client-codes.service';
import { CodeAttemptsService } from './code-attempts.service';
import { CodesSettlementService } from './codes-settlement.service';
import { CodesService } from './codes.service';
import { codesOnline } from './domain/codes-online';
import { discountShare } from './domain/codes.rules';
import type { CreatePromoCodeDto } from './dto/codes.dto';
import { GiftCardLedgerService } from './gift-card-ledger.service';
import { GIFT_CARD_PURPOSE, GiftCardSalesService } from './gift-card-sales.service';
import { PromoCodesService } from './promo-codes.service';

/**
 * Codes and gift cards against a real Postgres: what two bookings at once, a
 * cancellation and a settlement leave behind. Skipped unless `CODES_IT_DB` names a
 * migrated database of its own (rows stay in it):
 *
 *   CODES_IT_DB=postgresql://… npx jest codes.integration
 */
const DB = process.env.CODES_IT_DB;
const ALL_ON = { referral: true, promo: true, giftCards: true };
const suite = DB ? describe : describe.skip;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const code = (error: unknown) =>
  ((error as { getResponse: () => { code: string } }).getResponse?.() ?? {}).code;

suite('codes and gift cards, on a real database', () => {
  let prisma: PrismaService;
  let codes: CodesService;
  let ledger: GiftCardLedgerService;
  let config: ConfigService;
  let attempts: CodeAttemptsService;
  let bookings: BookingCodesService;
  let settlement: CodesSettlementService;
  let sales: GiftCardSalesService;
  let promos: PromoCodesService;
  let clients: ClientCodesService;
  let admin: AdminCodesService;
  let adminId: string;
  let slot = 0;

  const notify = jest.fn();
  const sendTemplate = jest.fn().mockResolvedValue({ sent: true });
  const record = jest.fn();
  const refunds = jest.fn().mockResolvedValue({ id: 're_1' });
  const sessions = jest.fn();
  const page = jest.fn();
  const closePage = jest.fn();
  const suffix = () => randomBytes(4).toString('hex').toUpperCase();

  beforeAll(async () => {
    config = new ConfigService({
      supabase: { dbUrl: DB },
      giftCards: { secret: 'integration-secret-of-32-characters!' },
      brevo: { templates: { giftCard: 1, giftCardBuyer: 2, giftCardExpiring: 3 } },
      corsOrigins: ['https://batchcooking.labsfood.fr'],
    });
    prisma = new PrismaService(config);
    await prisma.$connect();
    const audit = { record } as never;
    const notifications = { notify } as never;
    const stripe = {
      configured: true,
      getClient: () => ({
        checkout: { sessions: { create: sessions, retrieve: page, expire: closePage } },
        refunds: { create: refunds },
      }),
    };
    attempts = new CodeAttemptsService(prisma);
    codes = new CodesService(prisma, config, attempts);
    ledger = new GiftCardLedgerService(prisma, config, attempts);
    bookings = new BookingCodesService(prisma, codes, ledger);
    const payouts = new ChefPayoutsService(
      prisma,
      {} as never,
      audit,
      { blockers: jest.fn().mockResolvedValue(['siren']) } as never,
      { configured: false } as never,
      { issue: jest.fn(), issueForPayment: jest.fn() } as never,
      { send: jest.fn(), tellTeam: jest.fn(), tellChef: jest.fn() } as never,
    );
    settlement = new CodesSettlementService(
      prisma,
      config,
      ledger,
      payouts,
      notifications,
    );
    sales = new GiftCardSalesService(
      prisma,
      stripe as never,
      config,
      { templates: { giftCard: 1, giftCardBuyer: 2 }, sendTemplate } as never,
      ledger,
      audit,
    );
    promos = new PromoCodesService(prisma, config, audit, {
      commissionBps: () => Promise.resolve(1500),
    } as never);
    clients = new ClientCodesService(
      prisma,
      config,
      audit,
      codes,
      ledger,
      attempts,
      notifications,
    );
    admin = new AdminCodesService(prisma, config, audit);
    adminId = (await person('admin')).id;
    await admin.setOnline(adminId, ALL_ON);
  });

  afterAll(() => prisma.$disconnect());
  beforeEach(() => {
    notify.mockClear();
    sendTemplate.mockClear();
  });

  // ── People and bookings ──

  const person = (role: 'client' | 'chef' | 'admin', fullName = 'Léa Martin') => {
    const id = randomUUID();
    return prisma.user.create({
      data: {
        clerkUserId: `it_${id}`,
        email: `${id}@exemple.fr`,
        fullName,
        role,
        ...(role === 'client' && { clientProfile: { create: {} } }),
      },
      include: { clientProfile: true },
    });
  };

  const cook = async () => {
    const user = await person('chef', 'Camille Roussel');
    const profile = await prisma.chefProfile.create({
      data: {
        userId: user.id,
        displayName: 'Camille R.',
        isActive: true,
        isVerified: true,
      },
    });
    const offer = await prisma.serviceOffer.create({
      data: {
        chefProfileId: profile.id,
        name: 'Semaine',
        durationMinutes: 180,
        priceCents: 15_000,
        mealsIncluded: 5,
      },
    });
    return { user, profile, offer };
  };
  type Cook = Awaited<ReturnType<typeof cook>>;

  const book = (
    clientId: string,
    chef: Cook,
    input: BookingCodesInput | null,
    over: { startsAt?: Date; priceCents?: number; addressCity?: string } = {},
  ) =>
    prisma.$transaction(async (tx) => {
      slot += 1;
      const startsAt = over.startsAt ?? new Date(Date.now() + 5 * DAY + slot * 4 * HOUR);
      const priceCents = over.priceCents ?? 15_000;
      const { id } = await tx.booking.create({
        data: {
          clientId,
          chefProfileId: chef.profile.id,
          serviceOfferId: chef.offer.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3 * HOUR),
          status: 'confirmed',
          paymentMethod: 'cb',
          priceCents,
          amountTtc: priceCents,
          addressCity: over.addressCity ?? 'Nice',
        },
      });
      await bookings.onCreated(tx, id, input);
      return tx.booking.findUniqueOrThrow({ where: { id } });
    });

  const promo = (over: Partial<CreatePromoCodeDto> = {}) =>
    promos.create(adminId, {
      code: `P${suffix()}`,
      kind: 'percent',
      value: 1000,
      startsOn: '2020-01-01',
      endsOn: '2099-12-31',
      maxUses: 10,
      audience: 'all_clients',
      ...over,
    });

  const giftCard = async (amountCents = 10_000) => {
    const card = await sales.issue(adminId, {
      amountCents,
      recipientName: 'Inès Bernard',
      recipientEmail: 'ines@exemple.fr',
    });
    return { card, code: ledger.codeOf(card.id) };
  };
  const balanceOf = async (id: string) =>
    (await prisma.giftCard.findUniqueOrThrow({ where: { id } })).balanceCents;

  /** The session is over and its card part paid. */
  const finish = async (booking: { id: string }, paidCents: number) => {
    slot += 1;
    const endsAt = new Date(Date.now() - slot * 4 * HOUR);
    await prisma.booking.update({
      where: { id: booking.id },
      data: { startsAt: new Date(endsAt.getTime() - 3 * HOUR), endsAt },
    });
    if (paidCents > 0) {
      await prisma.payment.create({
        data: {
          bookingId: booking.id,
          method: 'cb',
          status: 'succeeded',
          amountTtc: paidCents,
          paidAt: new Date(),
        },
      });
    }
  };

  // ── Promo codes ──

  it('takes a campaign off the total and gives the use back on a cancellation', async () => {
    const [client, chef, campaign] = await Promise.all([
      person('client'),
      cook(),
      promo(),
    ]);
    const typed = ` ${campaign.code.toLowerCase()} `;
    const booking = await book(client.id, chef, { promoCode: typed });
    expect(booking).toMatchObject({ discountCents: 1_500, amountTtc: 13_500 });
    const used = await promos.list({ limit: 100 });
    expect(used.data.find((row) => row.id === campaign.id)).toMatchObject({
      usedCount: 1,
      newcomers: 1,
      costTtcCents: 1_500,
      costHtCents: 1_364,
    });

    await prisma.booking.update({
      where: { id: booking.id },
      data: { status: 'cancelled' },
    });
    expect(await bookings.releaseCancelled()).toBeGreaterThan(0);
    const after = await prisma.promoCode.findUniqueOrThrow({
      where: { id: campaign.id },
    });
    expect(after.usedCount).toBe(0);
  });

  it('never passes the limit, even when two people book at the same moment', async () => {
    const campaign = await promo({ maxUses: 1 });
    const [a, b, chefA, chefB] = await Promise.all([
      person('client'),
      person('client'),
      cook(),
      cook(),
    ]);
    const results = await Promise.allSettled([
      book(a.id, chefA, { promoCode: campaign.code }),
      book(b.id, chefB, { promoCode: campaign.code }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected');
    expect(code(refused?.reason)).toBe('CODE_NOT_VALID');
  });

  it('refuses an own client, another town, a small order, and a code twice', async () => {
    const [client, chef] = await Promise.all([person('client'), cook()]);
    const refusal = (over: Partial<CreatePromoCodeDto>, priceCents = 15_000) =>
      promo(over)
        .then((row) => book(client.id, chef, { promoCode: row.code }, { priceCents }))
        .then(() => 'accepted', code);
    expect(await refusal({ city: 'Montpellier' })).toBe('CODE_NOT_HERE');
    expect(await refusal({ city: 'nice' })).toBe('accepted');
    expect(await refusal({ audience: 'new_clients' })).toBe('CODE_NEW_CLIENTS_ONLY');
    expect(await refusal({ minOrderCents: 20_000 })).toBe('CODE_MIN_ORDER');
    expect(await refusal({ kind: 'amount', value: 1_500 }, 2_000)).toBe('CODE_MIN_ORDER');
    const once = await promo({ maxPerPerson: 1 });
    await book(client.id, chef, { promoCode: once.code });
    await expect(book(client.id, chef, { promoCode: once.code })).rejects.toMatchObject({
      response: { code: 'CODE_NOT_VALID' },
    });
    await prisma.chefOwnClient.create({
      data: { chefProfileId: chef.profile.id, clientId: client.id },
    });
    expect(await refusal({})).toBe('CODE_OWN_CLIENT');
  });

  it('blocks an account after five wrong codes, until the team unblocks it', async () => {
    const client = await person('client');
    const context = {
      clientId: client.id,
      chefProfileId: randomUUID(),
      addressCity: null,
      grossTtcCents: 15_000,
    };
    const tries: unknown[] = [];
    for (let i = 0; i < 6; i += 1) {
      tries.push(await codes.check(context, `NOPE${i}`).then(() => null, code));
    }
    expect(tries.slice(0, 4)).toEqual(Array(4).fill('CODE_NOT_VALID'));
    expect(tries.slice(4)).toEqual(Array(2).fill('CODE_ATTEMPTS_BLOCKED'));
    const profileId = client.clientProfile!.id;
    expect((await clients.of(profileId)).attempts.blockedUntil).not.toBeNull();
    await clients.unblock(adminId, profileId);
    expect(await codes.check(context, 'NOPE').then(() => null, code)).toBe(
      'CODE_NOT_VALID',
    );
  });

  it('keeps a used code when it is deleted, and its name when it is changed', async () => {
    const [client, chef, used, unused] = await Promise.all([
      person('client'),
      cook(),
      promo(),
      promo(),
    ]);
    const booking = await book(client.id, chef, { promoCode: used.code });
    await promos.update(adminId, used.id, { value: 2_000 });
    await expect(
      promos.update(adminId, used.id, { code: `N${suffix()}` }),
    ).rejects.toMatchObject({ response: { code: 'PROMO_CODE_USED' } });
    expect(
      (await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } }))
        .discountCents,
    ).toBe(1_500);
    await promos.remove(adminId, used.id);
    await promos.remove(adminId, unused.id);
    const kept = await prisma.promoCode.findMany({
      where: { id: { in: [used.id, unused.id] } },
    });
    expect(kept.map((row) => row.id)).toEqual([used.id]);
    await expect(promo({ code: used.code })).rejects.toMatchObject({
      response: { code: 'PROMO_CODE_TAKEN' },
    });
  });

  // ── Referral ──

  it('rewards a client sponsor once the first session is paid', async () => {
    const [sponsor, friend, chef] = await Promise.all([
      person('client', 'Nina Faure'),
      person('client'),
      cook(),
    ]);
    const mine = await codes.referralCodeOf(sponsor);
    expect(mine).toMatch(/^NINA-/);
    await expect(book(sponsor.id, chef, { promoCode: mine })).rejects.toMatchObject({
      response: { code: 'CODE_IS_YOURS' },
    });
    const first = await book(friend.id, chef, { promoCode: mine });
    expect(first).toMatchObject({ discountCents: 750, amountTtc: 14_250 });

    await finish(first, 10_000);
    await settlement.settleReferrals();
    expect(notify).not.toHaveBeenCalled();
    await finish(first, 4_250);
    await settlement.settleReferrals();
    await settlement.settleReferrals();
    expect(notify).toHaveBeenCalledTimes(1);

    const next = await book(sponsor.id, chef, {});
    expect(next.discountCents).toBe(750);
    expect((await book(sponsor.id, chef, {})).discountCents).toBe(0);
  });

  it('lets a batch cooker off part of the commission, one prestation a month', async () => {
    const [chef, newcomer] = await Promise.all([cook(), cook()]);
    const clientsOf = await Promise.all([person('client'), person('client')]);
    const mine = await codes.referralCodeOf(chef.user);
    for (const [i, client] of clientsOf.entries()) {
      const booking = await book(client.id, newcomer, { promoCode: mine });
      await finish(booking, 14_250);
      expect(await settlement.settleReferrals()).toBe(1);
      expect(i).toBeLessThan(2);
    }
    const [someone] = await Promise.all([person('client')]);
    const month = new Date(Date.UTC(2031, 5, 10, 8));
    const at = (days: number) => ({ startsAt: new Date(month.getTime() + days * DAY) });
    const reliefs: number[] = [];
    for (const days of [0, 1, 31]) {
      reliefs.push((await book(someone.id, chef, {}, at(days))).commissionReliefBps);
    }
    expect(reliefs).toEqual([500, 0, 500]);
  });

  it('gives both batch cookers their share when one brings the other', async () => {
    const [sponsor, referee, client] = await Promise.all([
      cook(),
      cook(),
      person('client'),
    ]);
    const mine = await codes.referralCodeOf(sponsor.user);
    await prisma.$transaction((tx) => codes.redeemChefCode(tx, referee.user.id, mine));
    const first = await book(client.id, referee, {});
    expect(first).toMatchObject({ commissionReliefBps: 500, discountCents: 0 });
    await finish(first, 15_000);
    await settlement.settleReferrals();
    expect((await book(client.id, sponsor, {})).commissionReliefBps).toBe(500);
    const { data } = await admin.referrals({ limit: 100 });
    expect(data.find((row) => row.referee.name === 'Camille R.')).toBeDefined();
  });

  // ── Gift cards ──

  it('pays with a gift card first, and pays the batch cooker the same net', async () => {
    const [client, chef, { card, code: typed }] = await Promise.all([
      person('client'),
      cook(),
      giftCard(5_000),
    ]);
    await ledger.attach(client.id, typed);
    const campaign = await promo();
    const booking = await book(client.id, chef, {
      promoCode: campaign.code,
      useGiftCard: true,
    });
    expect(booking.amountTtc).toBe(13_500);
    expect(await balanceOf(card.id)).toBe(0);
    expect(await bookingCoverage(prisma, booking)).toMatchObject({
      coveredAmountCents: 5_000,
      remainingAmountCents: 8_500,
    });

    // Not before the session took place.
    await settlement.settleGiftCards();
    expect(
      await prisma.chefPayout.count({ where: { chefProfileId: chef.profile.id } }),
    ).toBe(0);
    await finish(booking, 0);
    await settlement.settleGiftCards();
    await prisma.payment.create({
      data: {
        bookingId: booking.id,
        method: 'cb',
        status: 'succeeded',
        amountTtc: 8_500,
        paidAt: new Date(),
        commission: {
          create: {
            chefProfileId: chef.profile.id,
            ...withheldCommission(8_500, 1_500, discountShare(booking, 8_500)),
            status: 'pending',
          },
        },
      },
    });
    await settlement['payouts'].sync();
    const paid = await prisma.chefPayout.findMany({
      where: { chefProfileId: chef.profile.id },
    });
    expect(paid.map((row) => row.method).sort()).toEqual(['carte_cadeau', 'cb']);
    // 150 € TTC, 136,36 € before VAT, 15 % kept: what they get without any code.
    const net = paid.reduce((sum, row) => sum + row.netCents, 0);
    expect(Math.abs(net - 11_591)).toBeLessThanOrEqual(1);
  });

  it('spends a balance once when two bookings are made at the same moment', async () => {
    const [client, chef, { card, code: typed }] = await Promise.all([
      person('client'),
      cook(),
      giftCard(20_000),
    ]);
    await ledger.attach(client.id, typed);
    const both = await Promise.all([
      book(client.id, chef, { useGiftCard: true }),
      book(client.id, chef, { useGiftCard: true }),
    ]);
    expect(await balanceOf(card.id)).toBe(0);
    const held = await prisma.payment.aggregate({
      where: { bookingId: { in: both.map((b) => b.id) } },
      _sum: { amountTtc: true },
    });
    expect(held._sum.amountTtc).toBe(20_000);

    await prisma.booking.update({
      where: { id: both[0].id },
      data: { status: 'cancelled' },
    });
    await bookings.releaseCancelled();
    await bookings.releaseCancelled();
    const back = await balanceOf(card.id);
    expect([5_000, 15_000]).toContain(back);
  });

  it('belongs to the first account that adds it', async () => {
    const [a, b, { code: typed, card }] = await Promise.all([
      person('client'),
      person('client'),
      giftCard(),
    ]);
    expect(
      JSON.stringify(await prisma.giftCard.findUnique({ where: { id: card.id } })),
    ).not.toContain(typed.slice(3, 12));
    await ledger.attach(a.id, typed.replace(/-/g, '').toLowerCase());
    await expect(ledger.attach(b.id, typed)).rejects.toMatchObject({
      response: { code: 'CODE_NOT_VALID' },
    });
  });

  it('sells, sends once, and refunds an unused card within fourteen days', async () => {
    sessions.mockResolvedValue({ id: `cs_${suffix()}`, url: 'https://pay' });
    await sales.buy({
      amountCents: 10_000,
      recipientName: 'Inès Bernard',
      recipientEmail: 'ines@exemple.fr',
      buyerName: 'Hugo Bernard',
      buyerEmail: 'hugo@exemple.fr',
      returnUrl: 'https://batchcooking.labsfood.fr/carte-cadeau',
    });
    const [{ metadata }] = sessions.mock.calls.at(-1) as [
      { metadata: { purpose: string; giftCardId: string } },
    ];
    expect(metadata.purpose).toBe(GIFT_CARD_PURPOSE);
    expect(sendTemplate).not.toHaveBeenCalled();
    const intent = { id: `pi_${suffix()}`, metadata } as never;
    await sales.handleIntent('payment_intent.succeeded', intent);
    await sales.handleIntent('payment_intent.succeeded', intent);
    expect(sendTemplate).toHaveBeenCalledTimes(2); // The gift, and the receipt.
    const receipt = (
      sendTemplate.mock.calls as [{ label: string; params: Record<string, string> }][]
    ).find(([mail]) => mail.label === 'gift-card-buyer')![0].params;
    expect(receipt).toMatchObject({
      reference: expect.stringMatching(/^CC-[0-9A-F]{8}$/),
      vatRate: '10',
      seller: expect.stringContaining('Lab’s Food Batchcooking SAS'),
    });
    expect([receipt.amountHt, receipt.amountVat, receipt.amountTtc].join('|')).toMatch(
      /^90,91\s€\|9,09\s€\|100,00\s€$/,
    );
    expect(await balanceOf(metadata.giftCardId)).toBe(10_000);

    await sales.refund(adminId, metadata.giftCardId);
    expect(refunds).toHaveBeenCalledTimes(1);
    expect(await balanceOf(metadata.giftCardId)).toBe(0);
    await expect(sales.refund(adminId, metadata.giftCardId)).rejects.toMatchObject({
      response: { code: 'GIFT_CARD_NOT_REFUNDABLE' },
    });
  });

  it('opens one page when the form is sent twice, and a new one for another purchase', async () => {
    const buyerEmail = `twice-${suffix().toLowerCase()}@exemple.fr`;
    const form = {
      amountCents: 5_000,
      recipientName: 'Inès Bernard',
      recipientEmail: 'ines@exemple.fr',
      buyerName: 'Hugo Bernard',
      buyerEmail,
      returnUrl: 'https://batchcooking.labsfood.fr/carte-cadeau',
    };
    const open = new Map<string, string>();
    sessions.mockImplementation(async () => {
      const id = `cs_${suffix()}`;
      open.set(id, 'open');
      return { id, url: `https://pay/${id}` };
    });
    page.mockImplementation(async (id: string) => ({
      status: open.get(id),
      url: `https://pay/${id}`,
    }));
    closePage.mockImplementation(async (id: string) => open.set(id, 'expired'));

    const [first, second] = await Promise.all([sales.buy(form), sales.buy(form)]);
    expect(second.url).toBe(first.url);
    expect((await sales.buy(form)).url).toBe(first.url);
    expect([...open.values()].filter((state) => state === 'open')).toHaveLength(1);
    expect(await prisma.giftCard.count({ where: { buyerEmail } })).toBe(1);

    // Paid: the same gift again is a second purchase.
    open.set(first.url.split('/').pop()!, 'complete');
    expect((await sales.buy(form)).url).not.toBe(first.url);
    expect(await prisma.giftCard.count({ where: { buyerEmail } })).toBe(2);
    await prisma.giftCard.deleteMany({ where: { buyerEmail } });
  });

  it('gives new codes when the secret changes, but not to cards on an account', async () => {
    const [client, free, owned] = await Promise.all([
      person('client'),
      giftCard(),
      giftCard(),
    ]);
    await ledger.attach(client.id, owned.code);
    const secret = config.get<string>('giftCards.secret');
    config.set('giftCards.secret', 'another-secret-of-32-characters!!!');
    try {
      expect(await sales.renewCodes()).toBe(0); // Just sold: a deployment may be running.
      const later = new Date(Date.now() + 2 * 3_600_000);
      expect(await sales.renewCodes(later)).toBeGreaterThanOrEqual(1);
      expect(await sales.renewCodes(later)).toBe(0);
      sendTemplate.mockClear();
      await sales.sendDue(later);
      const fresh = ledger.codeOf(free.card.id);
      expect(fresh).not.toBe(free.code);
      expect(sendTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          params: expect.objectContaining({ code: fresh, renewed: true }),
        }),
      );
      await expect(ledger.attach(client.id, free.code)).rejects.toMatchObject({
        response: { code: 'CODE_NOT_VALID' },
      });
      await ledger.attach(client.id, fresh);
      const uses = await ledger.preview(client.id, 100_000);
      expect(uses.map((use) => use.id).sort()).toEqual(
        [free.card.id, owned.card.id].sort(),
      );
    } finally {
      config.set('giftCards.secret', secret);
    }
  });

  it('expires what is left, and warns before', async () => {
    const { card } = await giftCard();
    await prisma.giftCard.update({
      where: { id: card.id },
      data: { expiresAt: new Date(Date.now() + 10 * DAY) },
    });
    sendTemplate.mockClear();
    expect(await sales.remindExpiring()).toBeGreaterThanOrEqual(1);
    expect(await sales.remindExpiring()).toBe(0);
    await ledger.expireDue(new Date(Date.now() + 11 * DAY));
    expect(await balanceOf(card.id)).toBe(0);
  });

  // ── The team, for a client ──

  it('applies a code to a booking, or keeps it for the next one', async () => {
    const [client, chef, now, later, { code: gift }] = await Promise.all([
      person('client'),
      cook(),
      promo({ value: 500 }),
      promo(),
      giftCard(5_000),
    ]);
    const profileId = client.clientProfile!.id;
    const booking = await book(client.id, chef, {});
    const dto = { code: now.code, bookingId: booking.id };
    expect(await clients.preview(profileId, dto)).toMatchObject({
      beforeTtcCents: 15_000,
      reductionCents: 750,
      totalTtcCents: 14_250,
      totalHtCents: 12_955,
      toPayCents: 14_250,
      afterTaxCreditCents: 7_125,
    });
    await clients.apply(adminId, profileId, dto);
    await expect(
      clients.apply(adminId, profileId, { ...dto, code: later.code }),
    ).rejects.toMatchObject({ response: { code: 'BOOKING_HAS_CODE' } });
    await clients.apply(adminId, profileId, { code: gift, bookingId: booking.id });
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(await bookingCoverage(prisma, row)).toMatchObject({
      amountTtcCents: 14_250,
      remainingAmountCents: 9_250,
    });

    await clients.apply(adminId, profileId, { code: later.code });
    expect((await clients.of(profileId)).waiting).toMatchObject([{ code: later.code }]);
    expect((await book(client.id, chef, {})).discountCents).toBe(1_500);
    expect(notify).toHaveBeenCalledTimes(3);

    await finish(booking, 9_250);
    await expect(
      clients.preview(profileId, { code: later.code, bookingId: booking.id }),
    ).rejects.toMatchObject({ response: { code: 'BOOKING_PRICE_LOCKED' } });
  });

  // ── The switches of the console ──

  it('is all off until the team switches it on', async () => {
    const none = { platformSetting: { findUnique: () => Promise.resolve(null) } };
    expect(await codesOnline(none as never)).toEqual({
      referral: false,
      promo: false,
      giftCards: false,
    });
  });

  it('starts nothing new while off, and keeps what people already hold', async () => {
    const [sponsor, chefSponsor, client, chef, campaign, forChefs, { code: gift }] =
      await Promise.all([
        person('client'),
        person('chef'),
        person('client'),
        cook(),
        promo({ value: 500 }),
        promo({ kind: 'commission', audience: 'new_chefs' }),
        giftCard(5_000),
      ]);
    const theirs = await codes.referralCodeOf(sponsor);
    const cooks = await codes.referralCodeOf(chefSponsor);
    const profileId = client.clientProfile!.id;
    // Granted while on: it waits for the next booking.
    await clients.apply(adminId, profileId, { code: campaign.code });
    const refused = { response: { code: 'CODE_NOT_VALID' } };
    try {
      await admin.setOnline(adminId, { ...ALL_ON, referral: false });
      await expect(book(client.id, chef, { promoCode: theirs })).rejects.toMatchObject(
        refused,
      );
      await expect(codes.checkChefCode(cooks)).rejects.toMatchObject(refused);
      expect(await codes.checkChefCode(forChefs.code)).toBe(forChefs.code);

      await admin.setOnline(adminId, { ...ALL_ON, promo: false });
      await expect(
        book(client.id, chef, { promoCode: campaign.code }),
      ).rejects.toMatchObject(refused);
      await expect(codes.checkChefCode(forChefs.code)).rejects.toMatchObject(refused);
      await expect(
        clients.apply(adminId, profileId, { code: campaign.code }),
      ).rejects.toMatchObject(refused);
      expect(await codes.checkChefCode(cooks)).toBe(cooks);

      await admin.setOnline(adminId, { referral: false, promo: false, giftCards: false });
      sessions.mockClear();
      await expect(
        sales.buy({
          amountCents: 10_000,
          recipientName: 'Inès Bernard',
          recipientEmail: 'ines@exemple.fr',
          buyerName: 'Hugo Bernard',
          buyerEmail: 'hugo@exemple.fr',
          returnUrl: 'https://batchcooking.labsfood.fr/carte-cadeau',
        }),
      ).rejects.toMatchObject({ response: { code: 'GIFT_CARDS_NOT_SOLD' } });
      expect(sessions).not.toHaveBeenCalled();

      // The card already out, and the reduction already given, both serve.
      await ledger.attach(client.id, gift);
      const booking = await book(client.id, chef, { useGiftCard: true });
      expect(booking.discountCents).toBe(750);
      expect(await bookingCoverage(prisma, booking)).toMatchObject({
        remainingAmountCents: 9_250,
      });
    } finally {
      await admin.setOnline(adminId, ALL_ON);
    }
  });
});
