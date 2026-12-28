import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient, type Prisma } from '../../generated/prisma/client';
import { BookingRequestsService } from '../bookings/booking-requests.service';
import { AdminAttentionService } from '../stats/admin-attention.service';
import { StatsService } from '../stats/stats.service';
import { PaymentIncidentsService } from './payment-incidents.service';
import { ChefPayoutsService } from './payouts/chef-payouts.service';

/**
 * The charge after the session, a refund and the revenue on a real database, migrated
 * and otherwise empty: `PAYMENTS_IT_DB=postgresql://… npx jest money-safety.integration`.
 */
const url = process.env.PAYMENTS_IT_DB;
const suite = url ? describe : describe.skip;
const NOW = new Date('2030-03-10T12:00:00Z');
const H = 3_600_000;

suite('money safety (database)', () => {
  let prisma: PrismaClient;
  let requests: BookingRequestsService;
  let incidents: PaymentIncidentsService;
  let ids: { client: string; chef: string; offer: string };
  const payments = { recoverSavedCardCharges: jest.fn(), chargeSavedCard: jest.fn() };
  const createReversal = jest.fn();
  const noop = { record: jest.fn(), notify: jest.fn(), send: jest.fn() };

  /** A batch cooker's sessions never overlap: each one starts after the last. */
  let slot = 0;
  const booking = (over: Partial<Prisma.BookingUncheckedCreateInput> = {}) =>
    prisma.booking.create({
      data: {
        clientId: ids.client,
        chefProfileId: ids.chef,
        serviceOfferId: ids.offer,
        startsAt: new Date(NOW.getTime() - (400 - 5 * slot) * H),
        endsAt: new Date(NOW.getTime() - (396 - 5 * slot++) * H),
        status: 'delivered',
        priceCents: 11_000,
        amountTtc: 11_000,
        paymentMethod: 'cb',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
        ...over,
      },
    });
  const pay = (
    bookingId: string,
    over: Partial<Prisma.PaymentUncheckedCreateInput> = {},
  ) =>
    prisma.payment.create({
      data: {
        bookingId,
        method: 'cb',
        status: 'succeeded',
        amountTtc: 11_000,
        paidAt: NOW,
        ...over,
      },
    });

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = (role: 'client' | 'chef') =>
      prisma.user.create({
        data: {
          clerkUserId: `it_${randomUUID()}`,
          email: `${randomUUID()}@exemple.fr`,
          role,
        },
      });
    const [client, chef] = [await user('client'), await user('chef')];
    const profile = await prisma.chefProfile.create({
      data: { userId: chef.id, displayName: 'Camille' },
    });
    const offer = await prisma.serviceOffer.create({
      data: {
        chefProfileId: profile.id,
        name: 'Session',
        durationMinutes: 240,
        priceCents: 11_000,
      },
    });
    ids = { client: client.id, chef: profile.id, offer: offer.id };
    requests = new BookingRequestsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      noop as never,
      noop as never,
      { chargeFailed: jest.fn() } as never,
      {} as never,
      payments as never,
      {} as never,
    );
    const payouts = new ChefPayoutsService(
      prisma as never,
      {} as never,
      noop as never,
      {} as never,
      { getClient: () => ({ transfers: { createReversal } }) } as never,
      { issueNow: jest.fn() } as never,
      { send: jest.fn(), tellTeam: jest.fn(), tellChef: jest.fn() } as never,
    );
    incidents = new PaymentIncidentsService(
      prisma as never,
      payouts,
      noop as never,
      {} as never,
      noop as never,
      noop as never,
    );
  });

  beforeEach(async () => {
    slot = 0;
    await prisma.paymentIncident.deleteMany();
    await prisma.chefPayout.deleteMany();
    await prisma.commission.deleteMany();
    await prisma.payment.deleteMany();
    // Whatever the other suites left behind on the same database goes with them.
    await prisma.$executeRaw`TRUNCATE bookings CASCADE`;
    payments.recoverSavedCardCharges.mockReset().mockResolvedValue([]);
    payments.chargeSavedCard.mockReset().mockResolvedValue({ ok: true });
    createReversal.mockReset().mockResolvedValue({ id: 'trr_1' });
  });

  afterAll(() => prisma.$disconnect());

  const charged = () => payments.chargeSavedCard.mock.calls.map(([id]) => id as string);

  it('sixty paid or waiting bookings no longer hide the one to charge', async () => {
    for (let i = 0; i < 60; i += 1) {
      const { id } = await booking();
      await pay(id, i % 2 ? { refundedAmount: 11_000, status: 'refunded' } : {});
    }
    const waiting = await booking();
    await pay(waiting.id, { status: 'pending', method: 'cesu', paidAt: null });
    const due = await booking();
    await pay(due.id, { status: 'failed', paidAt: null });

    await requests.settleDue(NOW);
    expect(charged()).toEqual([due.id]);
  });

  it('a request URSSAF took back is due again, a claim with nothing behind it too', async () => {
    const reprise = await booking({ paymentMethod: 'cb' });
    await pay(reprise.id, {
      method: 'avance_immediate',
      status: 'refunded',
      refundedAmount: 11_000,
    });
    const stopped = await booking({ autoChargedAt: new Date(NOW.getTime() - H) });
    const running = await booking({ autoChargedAt: new Date(NOW.getTime() - 60_000) });

    await requests.settleDue(NOW);
    expect(charged().sort()).toEqual([reprise.id, stopped.id].sort());
    expect(charged()).not.toContain(running.id);
  });

  it('a refund after the payout takes the same share back once, revenue follows', async () => {
    const { id } = await booking();
    const payment = await pay(id, {
      status: 'partially_refunded',
      refundedAmount: 5500,
    });
    await prisma.chefPayout.create({
      data: {
        paymentId: payment.id,
        chefProfileId: ids.chef,
        method: 'cb',
        status: 'paid',
        paidAt: NOW,
        paidReference: 'tr_1',
        receivedAt: NOW,
        amountTtcCents: 11_000,
        vatRateBps: 1000,
        amountHtCents: 10_000,
        amountVatCents: 1000,
        commissionRateBps: 2000,
        commissionCents: 2000,
        cesuFeeBps: 0,
        cesuFeeCents: 0,
        discountHtCents: 0,
        netCents: 8000,
      },
    });
    const refund = { payment, chargeId: 'ch_1', cumulativeCents: 5500 };
    await incidents.recordRefund(refund);
    await incidents.recordRefund(refund);
    expect(createReversal).toHaveBeenCalledTimes(1);
    expect(await incidents.list(true)).toMatchObject({
      openCount: 1,
      items: [
        {
          amountCents: 5500,
          chefShareCents: 4000,
          recoveryStatus: 'recovered',
          creditNoteDue: true,
          vatRateBps: 1000,
          amountHtCents: 5000,
          amountVatCents: 500,
        },
      ],
    });

    const { revenue } = await new StatsService(
      prisma as never,
      {} as never,
    ).getAdminDashboard();
    expect(revenue).toMatchObject({
      amountTtc: 5500,
      amountHt: 5000,
      amountVat: 500,
      vat: [{ rateBps: 1000, amountTtc: 5500, amountHt: 5000, amountVat: 500 }],
    });
  });

  it('tells the team what waits, until it is dealt with', async () => {
    const attention = new AdminAttentionService(prisma as never);
    const before = await attention.read();
    const refused = await booking();
    await pay(refused.id, { method: 'avance_immediate', status: 'failed', paidAt: null });
    // Paid by card since: nothing left to do.
    const settled = await booking();
    await pay(settled.id, { method: 'avance_immediate', status: 'failed', paidAt: null });
    await pay(settled.id);
    const issue = await prisma.bookingIssue.create({
      data: { bookingId: refused.id, reason: 'client_absent' },
    });
    await prisma.quote.create({
      data: {
        reference: `DEM-${randomUUID().slice(0, 8)}`,
        clientId: ids.client,
        title: 'Anniversaire',
        persons: 4,
        mealsCount: 3,
        cuisine: 'Italienne',
        brief: 'Un repas de famille.',
      },
    });

    expect(await attention.read()).toEqual({
      ...before,
      urssafRefused: before.urssafRefused + 1,
      openIssues: before.openIssues + 1,
      quotesNeedingChef: before.quotesNeedingChef + 1,
    });

    await pay(refused.id);
    await prisma.bookingIssue.update({
      where: { id: issue.id },
      data: { resolvedAt: NOW, resolution: 'dismissed' },
    });
    expect(await attention.read()).toMatchObject({
      urssafRefused: before.urssafRefused,
      openIssues: before.openIssues,
    });
  });
});
