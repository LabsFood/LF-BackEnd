import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../prisma/prisma.service';
import { BookingCodesService } from '../codes/booking-codes.service';
import { CodesService } from '../codes/codes.service';
import { GiftCardLedgerService } from '../codes/gift-card-ledger.service';
import { GroceriesAccessService } from './groceries-access.service';
import { GroceryCardService } from './grocery-card.service';
import { GroceryHoldsService } from './grocery-holds.service';
import { GroceryNoticeService } from './grocery-notice.service';
import { GroceryReceiptsService } from './grocery-receipts.service';
import { GrocerySettlementService } from './grocery-settlement.service';
import { GroceriesStripe } from './groceries-stripe';

/**
 * Recettes lot 6 against a real Postgres, Stripe faked: the « Terminé quand » of the
 * plan, run through the service and the database constraints. Skipped unless
 * `GROCERIES_IT_DB` names a migrated database (it writes and deletes its own rows):
 *
 *   GROCERIES_IT_DB=postgresql://… SUPABASE_DB_URL=$GROCERIES_IT_DB npx jest groceries.integration
 */
const DB = process.env.GROCERIES_IT_DB;
const suite = DB ? describe : describe.skip;

const H = 60 * 60 * 1000;

suite('groceries on a real database (lot 6)', () => {
  let prisma: PrismaService;
  let groceries: GroceriesAccessService;
  let cards: GroceryCardService;
  let holds: GroceryHoldsService;
  let notices: GroceryNoticeService;
  let receiptLines: GroceryReceiptsService;
  let settlement: GrocerySettlementService;
  const stripe = {
    configured: true,
    createCustomer: jest.fn().mockResolvedValue('cus_test'),
    createSetupSession: jest
      .fn()
      .mockResolvedValue({ id: 'cs_test', url: 'https://checkout.stripe.com/c/cs_test' }),
    setupIntentOfSession: jest.fn(),
    retrieveSetupIntent: jest.fn(),
    placeHold: jest.fn(),
    findHold: jest.fn().mockResolvedValue(null),
    capture: jest.fn().mockResolvedValue({}),
    cancelHold: jest.fn().mockResolvedValue({}),
    refund: jest.fn().mockResolvedValue({ id: 're_test' }),
    instantPayout: jest.fn().mockResolvedValue({ id: 'po_test', status: 'pending' }),
    refundInstantFee: jest.fn(),
    reverseTransfer: jest.fn().mockResolvedValue({ id: 'trr_test' }),
  };
  const notifications = { notify: jest.fn().mockResolvedValue({ id: randomUUID() }) };
  const alerts = { alert: jest.fn().mockResolvedValue(undefined) };
  const brevo = {
    templates: { groceriesNotice: 42 },
    sendTemplate: jest.fn().mockResolvedValue({ sent: true, messageId: '<msg-1@brevo>' }),
  };
  const audit = { record: jest.fn() };
  const documents = {
    mandatePdf: jest.fn().mockResolvedValue(Buffer.from('%PDF mandate')),
  };
  const storage = {
    buildPath: (prefix: string, type: string, id: string) => `${prefix}/${type}/${id}`,
    statObject: jest.fn().mockResolvedValue({ sizeBytes: 1000, mimeType: 'image/jpeg' }),
    assertAcceptable: jest.fn(),
    createUploadUrl: jest.fn(),
    createDownloadUrl: jest.fn(),
  };

  const ids = {
    client: '',
    chef: '',
    admin: '',
    chefProfile: '',
    offer: '',
    booking: '',
  };
  const tag = randomUUID().slice(0, 8);
  const users = {
    findByClerkId: (clerk: string) =>
      prisma.user.findUnique({ where: { clerkUserId: clerk } }),
    ensurePersistedFromClerk: (clerk: string) =>
      prisma.user.findUniqueOrThrow({ where: { clerkUserId: clerk } }),
    chefIdentity: async () => ({ userId: ids.chef, chefProfileId: ids.chefProfile }),
  };

  beforeAll(async () => {
    const config = new ConfigService({ supabase: { dbUrl: DB } });
    prisma = new PrismaService(config);
    await prisma.$connect();
    const stripeDoor = stripe as unknown as GroceriesStripe;
    groceries = new GroceriesAccessService(
      prisma,
      users as never,
      notifications as never,
    );
    holds = new GroceryHoldsService(prisma, stripeDoor, groceries);
    cards = new GroceryCardService(
      prisma,
      stripeDoor,
      documents as never,
      audit as never,
      new ConfigService({}),
      groceries,
      holds,
    );
    notices = new GroceryNoticeService(
      prisma,
      brevo as never,
      audit as never,
      new ConfigService({}),
      alerts as never,
      new BookingCodesService(
        prisma,
        new CodesService(prisma, config, null as never),
        new GiftCardLedgerService(prisma, config, null as never),
      ),
      groceries,
      holds,
    );
    receiptLines = new GroceryReceiptsService(
      prisma,
      stripeDoor,
      storage as never,
      audit as never,
      groceries,
    );
    settlement = new GrocerySettlementService(
      prisma,
      stripeDoor,
      audit as never,
      groceries,
    );
    const client = await prisma.user.create({
      data: {
        clerkUserId: `cl_${tag}`,
        email: `client-${tag}@test.fr`,
        fullName: 'Sophie Test',
      },
    });
    const chef = await prisma.user.create({
      data: { clerkUserId: `ch_${tag}`, email: `chef-${tag}@test.fr` },
    });
    const admin = await prisma.user.create({
      data: { clerkUserId: `ad_${tag}`, email: `admin-${tag}@test.fr`, role: 'admin' },
    });
    const profile = await prisma.chefProfile.create({
      data: {
        userId: chef.id,
        displayName: 'Chef Test',
        stripeAccountId: 'acct_test',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    });
    const offer = await prisma.serviceOffer.create({
      data: {
        chefProfileId: profile.id,
        name: 'Batch cooking 4 repas',
        durationMinutes: 180,
        priceCents: 15_000,
        shoppingIncluded: true,
      },
    });
    Object.assign(ids, {
      client: client.id,
      chef: chef.id,
      admin: admin.id,
      chefProfile: profile.id,
      offer: offer.id,
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    const bookings = await prisma.booking.findMany({
      where: { clientId: ids.client },
      select: { id: true },
    });
    const bookingIds = bookings.map((b) => b.id);
    await prisma.groceryRun.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.payment.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.bookingDiscount.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.serviceOffer.deleteMany({ where: { id: ids.offer } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.chefProfile } });
    await prisma.user.deleteMany({
      where: { id: { in: [ids.client, ids.chef, ids.admin] } },
    });
    await prisma.$disconnect();
  });

  /** A confirmed prestation `inHours` from now, mandate accepted, forfait 15 €. */
  async function booking(inHours: number) {
    const startsAt = new Date(Date.now() + inHours * H);
    const row = await prisma.booking.create({
      data: {
        reference: `LF-IT-${randomUUID().slice(0, 6)}`,
        clientId: ids.client,
        chefProfileId: ids.chefProfile,
        serviceOfferId: ids.offer,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3 * H),
        status: 'confirmed',
        priceCents: 16_500,
        amountTtc: 16_500,
        shoppingFeeCents: 1_500,
        deboursMandateAcceptedAt: new Date(),
      },
    });
    return row;
  }

  async function savedCard(bookingId: string) {
    await cards.startCard(
      `cl_${tag}`,
      bookingId,
      { ip: '203.0.113.7', userAgent: 'jest' },
      {
        successUrl: 'http://localhost:3005/espace-client/commandes/x',
        cancelUrl: 'http://localhost:3005/espace-client/commandes/x',
      },
    );
    stripe.setupIntentOfSession.mockResolvedValue({
      id: 'seti_test',
      status: 'succeeded',
      payment_method: {
        id: 'pm_test',
        card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
      },
    });
  }

  it('records the mandate proof with the ceiling as Budget, and holds it once at the lock', async () => {
    const b = await booking(60);
    await savedCard(b.id);
    await cards.confirmCard(`cl_${tag}`, b.id, 'cs_test');
    let run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(run).toMatchObject({
      status: 'card_saved',
      budgetCents: 10_000,
      mandateVersion: '2.1',
      mandateIp: '203.0.113.7',
      cardLast4: '4242',
    });
    expect(run.mandateDocumentSha256).toMatch(/^[a-f0-9]{64}$/);

    // Before the lock (T-48h), nothing.
    expect(await holds.placeDueHolds(new Date())).toBe(0);

    stripe.placeHold.mockResolvedValue({
      ok: true,
      intent: { id: `pi_${tag}_1` },
      captureBefore: null,
    });
    const atLock = new Date(b.startsAt.getTime() - 47 * H);
    // Two runs of the clock at once: one hold.
    const [first, second] = await Promise.all([
      holds.placeDueHolds(atLock),
      holds.placeDueHolds(atLock),
    ]);
    expect(first + second).toBe(1);
    expect(stripe.placeHold).toHaveBeenCalledTimes(1);
    expect(stripe.placeHold).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 10_000 }),
    );
    // And again after a « restart »: still one.
    expect(await holds.placeDueHolds(atLock)).toBe(0);
    run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(run.status).toBe('hold_placed');
    const hold = await prisma.payment.findUniqueOrThrow({
      where: { id: run.holdPaymentId! },
    });
    expect(hold).toMatchObject({
      purpose: 'courses',
      status: 'pending',
      amountTtc: 10_000,
    });
    // Never a commission on a courses payment.
    expect(await prisma.commission.count({ where: { paymentId: hold.id } })).toBe(0);
  });

  it('takes over the hold of an attempt left without an answer, never a second one', async () => {
    const b = await booking(400);
    await savedCard(b.id);
    await cards.confirmCard(`cl_${tag}`, b.id, 'cs_test');
    stripe.placeHold.mockClear();
    stripe.placeHold.mockResolvedValue({
      ok: false,
      code: 'no_answer',
      paymentIntentId: null,
      needsAuthentication: false,
      unanswered: true,
    });
    const atLock = new Date(b.startsAt.getTime() - 47 * H);
    expect(await holds.placeDueHolds(atLock)).toBe(0);
    let run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(run.status).toBe('card_saved');

    // Stripe had placed it: the next attempt finds it.
    stripe.findHold.mockResolvedValueOnce({
      ok: true,
      intent: { id: `pi_${tag}_found` },
      captureBefore: null,
    });
    const retry = new Date(atLock.getTime() + 11 * 60_000);
    expect(await holds.placeDueHolds(retry)).toBe(1);
    expect(stripe.placeHold).toHaveBeenCalledTimes(1);
    run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(run.status).toBe('hold_placed');
    const payments = await prisma.payment.findMany({ where: { bookingId: b.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0].stripePaymentIntentId).toBe(`pi_${tag}_found`);
  });

  it('opens the groceries of an accepted prestation with the booking card and the box proof', async () => {
    const withCard = await booking(100);
    await prisma.booking.update({
      where: { id: withCard.id },
      data: {
        stripeCustomerId: 'cus_booking',
        stripePaymentMethodId: 'pm_booking',
        cardBrand: 'visa',
        cardLast4: '1111',
        cardSavedAt: new Date(),
        deboursMandateIp: '198.51.100.4',
        deboursMandateUserAgent: 'booking-browser',
      },
    });
    const withoutCard = await booking(104);

    // Before the clock: the client already sees the booking card.
    const before = await groceries.view(`cl_${tag}`, withCard.id);
    expect(before).toMatchObject({ status: 'card_saved', card: { last4: '1111' } });

    notifications.notify.mockClear();
    expect(await cards.openDueRuns(new Date())).toBeGreaterThanOrEqual(2);
    const opened = await prisma.groceryRun.findUniqueOrThrow({
      where: { bookingId: withCard.id },
    });
    expect(opened).toMatchObject({
      status: 'card_saved',
      stripePaymentMethodId: 'pm_booking',
      cardLast4: '1111',
      mandateIp: '198.51.100.4',
      mandateUserAgent: 'booking-browser',
    });
    const waiting = await prisma.groceryRun.findUniqueOrThrow({
      where: { bookingId: withoutCard.id },
    });
    expect(waiting.status).toBe('awaiting_card');
    const asked = notifications.notify.mock.calls.filter(
      ([, type]) => type === 'groceries.card_needed',
    );
    expect(asked.map(([, , subject]) => subject.id)).toEqual([withoutCard.id]);

    // The next clock opens nothing more for them.
    await cards.openDueRuns(new Date());
    expect(await prisma.groceryRun.count({ where: { bookingId: withCard.id } })).toBe(1);
    expect(
      notifications.notify.mock.calls.filter(
        ([, type]) => type === 'groceries.card_needed',
      ),
    ).toHaveLength(1);
  });

  it('waits for the batch cooker’s account without telling the client the card failed', async () => {
    const b = await booking(64);
    await savedCard(b.id);
    await cards.confirmCard(`cl_${tag}`, b.id, 'cs_test');
    await prisma.chefProfile.update({
      where: { id: ids.chefProfile },
      data: { stripeChargesEnabled: false },
    });
    stripe.placeHold.mockClear();
    notifications.notify.mockClear();
    const atLock = new Date(b.startsAt.getTime() - 47 * H);
    try {
      await holds.placeDueHolds(atLock);
      await holds.placeDueHolds(atLock);
      expect(stripe.placeHold).not.toHaveBeenCalled();
      const run = await prisma.groceryRun.findUniqueOrThrow({
        where: { bookingId: b.id },
      });
      expect(run).toMatchObject({
        status: 'card_saved',
        holdFailureCode: 'chef_account_not_ready',
        holdPaymentId: null,
      });
      const types = notifications.notify.mock.calls.map(([, type]) => type);
      expect(types).toEqual(['groceries.chef_account_needed']);
      expect(await groceries.view(`cl_${tag}`, b.id)).toMatchObject({
        status: 'card_saved',
        waitingChefAccount: true,
      });
    } finally {
      await prisma.chefProfile.update({
        where: { id: ids.chefProfile },
        data: { stripeChargesEnabled: true },
      });
    }
    // The account ready, the next clock places the hold.
    stripe.placeHold.mockResolvedValue({
      ok: true,
      intent: { id: `pi_${tag}_wait` },
      captureBefore: null,
    });
    await holds.placeDueHolds(atLock);
    const run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(run).toMatchObject({ status: 'hold_placed', holdFailureCode: null });
  });

  it('runs the notice, the receipts, the capture of the exact total and a contest', async () => {
    const b = await booking(30);
    await savedCard(b.id);
    stripe.placeHold.mockResolvedValue({
      ok: true,
      intent: { id: `pi_${tag}_2` },
      captureBefore: null,
    });
    await cards.confirmCard(`cl_${tag}`, b.id, 'cs_test');
    expect(
      (await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } })).status,
    ).toBe('hold_placed');

    const now = Date.now();
    await notices.sendNotice(`ch_${tag}`, b.id, {
      shoppingAt: new Date(now + 10 * H),
      cancelDeadline: new Date(now + 3 * H),
    });
    expect(brevo.sendTemplate).toHaveBeenCalled();
    // Brevo says the e-mail was delivered; the silence is off: the client must click.
    await notices.handleBrevoEvent({ event: 'delivered', 'message-id': '<msg-1@brevo>' });
    expect(await notices.handleDeadlines(new Date(now + 4 * H))).toBe(1);
    let run = await prisma.groceryRun.findUniqueOrThrow({
      where: { bookingId: b.id },
      include: { lines: true },
    });
    expect(run.status).toBe('awaiting_client');
    await notices.confirm(`cl_${tag}`, b.id);

    // Above the Budget: refused.
    await expect(
      receiptLines.submitReceipts(`ch_${tag}`, b.id, {
        receipts: [{ uploadId: 'up_a', purchasedAt: new Date(now - H) }],
        lines: [{ label: 'Tout', amountCents: 10_001, receipt: 0 }],
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GROCERIES_ABOVE_MANDATE' }),
    });

    await receiptLines.submitReceipts(`ch_${tag}`, b.id, {
      receipts: [{ uploadId: 'up_b', purchasedAt: new Date(now - H) }],
      lines: [
        { label: 'Poulet', amountCents: 2_400, receipt: 0 },
        { label: 'Épices', amountCents: 600, receipt: 0 },
        { label: 'Herbes sans ticket', amountCents: 300, receipt: null },
      ],
    });
    run = await prisma.groceryRun.findUniqueOrThrow({
      where: { bookingId: b.id },
      include: { lines: true },
    });
    const epices = run.lines.find((l) => l.label === 'Épices')!;
    await receiptLines.contestLine(`cl_${tag}`, b.id, epices.id, 'Pas sur ma liste');
    // One article of the Poulet ticket only (4 €), not the whole line.
    const poulet = run.lines.find((l) => l.label === 'Poulet')!;
    await receiptLines.contestLine(
      `cl_${tag}`,
      b.id,
      poulet.id,
      'Les cuisses en trop',
      400,
    );

    // 24 h after the deposit: one capture of the lines with a receipt (contested included).
    expect(await settlement.captureDue(new Date(now + 25 * H))).toBe(1);
    expect(stripe.capture).toHaveBeenCalledWith(`pi_${tag}_2`, 3_000, 0, run.id);
    expect(await settlement.captureDue(new Date(now + 26 * H))).toBe(0);
    run = await prisma.groceryRun.findUniqueOrThrow({
      where: { bookingId: b.id },
      include: { lines: true },
    });
    expect(run).toMatchObject({
      status: 'captured',
      capturedCents: 3_000,
      releasedCents: 7_000,
    });

    // The contest upheld: refunded, taken back from the chef's transfer.
    await receiptLines.decideLine(`ad_${tag}`, b.id, epices.id, { decision: 'upheld' });
    expect(stripe.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 600 }),
    );
    // The partial contest upheld: only the article is refunded, the rest stays paid.
    const view = await receiptLines.decideLine(`ad_${tag}`, b.id, poulet.id, {
      decision: 'upheld',
    });
    expect(stripe.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 400, key: poulet.id }),
    );
    expect(view.lines.find((l) => l.id === poulet.id)).toMatchObject({
      contestedCents: 400,
      upheldCents: 400,
      dueCents: 2_000,
      refundedCents: 400,
    });
    // After 48 h, contests are closed; the run settles.
    const later = new Date(now + 49 * H);
    const herbes = run.lines.find((l) => l.label === 'Herbes sans ticket')!;
    await expect(
      (async () => {
        const closes = (
          await prisma.groceryRun.findUniqueOrThrow({ where: { id: run.id } })
        ).contestClosesAt!;
        jest.useFakeTimers({
          now: new Date(closes.getTime() + 1),
          doNotFake: ['nextTick', 'setImmediate'],
        });
        try {
          return await receiptLines.contestLine(
            `cl_${tag}`,
            b.id,
            herbes.id,
            'trop tard',
          );
        } finally {
          jest.useRealTimers();
        }
      })(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GROCERY_CONTEST_CLOSED' }),
    });
    expect(await settlement.settleDue(later)).toBeGreaterThanOrEqual(1);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: run.holdPaymentId! },
    });
    expect(payment).toMatchObject({ purpose: 'courses', refundedAmount: 1_000 });
    expect(await prisma.paymentInvoice.count({ where: { paymentId: payment.id } })).toBe(
      0,
    );
  });

  it('cancels late: the hold is released, the client shops, an unpaid forfait leaves', async () => {
    const b = await booking(34);
    // 10 % off 165,00 €: the code follows the new total.
    await prisma.booking.update({
      where: { id: b.id },
      data: { discountCents: 1_650, amountTtc: 14_850, amountAfterTax: 7_425 },
    });
    await prisma.bookingDiscount.create({
      data: {
        bookingId: b.id,
        userId: ids.client,
        side: 'client',
        source: 'campaign',
        kind: 'percent',
        value: 1_000,
        amountCents: 1_650,
      },
    });
    await savedCard(b.id);
    stripe.placeHold.mockResolvedValue({
      ok: true,
      intent: { id: `pi_${tag}_3` },
      captureBefore: null,
    });
    await cards.confirmCard(`cl_${tag}`, b.id, 'cs_test');
    await notices.cancel(`cl_${tag}`, b.id, 'Je ferai les courses');
    expect(stripe.cancelHold).toHaveBeenCalledWith(`pi_${tag}_3`, expect.any(String));
    const after = await prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(after).toMatchObject({
      shoppingByClient: true,
      shoppingFeeCents: 0,
      discountCents: 1_500,
      amountTtc: 13_500,
      amountAfterTax: 6_750,
    });
  });

  it('refuses a Budget above the ceiling at the database too', async () => {
    const b = await booking(80);
    await savedCard(b.id);
    const run = await prisma.groceryRun.findUniqueOrThrow({ where: { bookingId: b.id } });
    await expect(
      prisma.groceryRun.update({
        where: { id: run.id },
        data: { capturedCents: 10_001 },
      }),
    ).rejects.toThrow();
  });
});
