import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../../generated/prisma/client';
import { MonthlyStatementsService } from './monthly-statements.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

/**
 * The statements on a real database:
 * `SUBSCRIPTIONS_IT_DB=postgresql://… npx jest monthly-statements.integration`.
 */
const url = process.env.SUBSCRIPTIONS_IT_DB;
const suite = url ? describe : describe.skip;
/** A month no other test uses. */
const NOW = new Date('2031-02-01T07:00:00Z');

suite('monthly statements (database)', () => {
  let prisma: PrismaClient;
  let service: MonthlyStatementsService;
  let invoices: SubscriptionInvoicesService;
  let clerkId: string;
  let chefId: string;
  const sendTemplate = jest.fn();
  const notify = jest.fn();

  const charge = (paidAt: string, over: object = {}) =>
    prisma.chefSubscriptionCharge.create({
      data: {
        chefProfileId: chefId,
        kind: 'start',
        status: 'paid',
        tier: 'tier_2',
        plan: 'committed',
        monthlyTtcCents: 2999,
        amountTtcCents: 2999,
        vatRateBps: 2000,
        paidAt: new Date(paidAt),
        periodStart: new Date(paidAt),
        ...over,
      },
    });

  beforeAll(() => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const config = { get: (_: string, fallback?: unknown) => fallback };
    service = new MonthlyStatementsService(
      prisma as never,
      { notify } as never,
      { templates: { chefMonthlyStatement: 7 }, sendTemplate } as never,
      config as never,
    );
    invoices = new SubscriptionInvoicesService(
      prisma as never,
      {} as never,
      {} as never,
      config as never,
      {} as never,
      {} as never,
    );
  });

  beforeEach(async () => {
    sendTemplate.mockReset().mockResolvedValue({ sent: true });
    notify.mockReset();
    await prisma.chefMonthlyStatement.deleteMany();
    await prisma.chefSubscriptionCharge.deleteMany();
    clerkId = `it_${randomUUID()}`;
    const user = await prisma.user.create({
      data: { clerkUserId: clerkId, email: `${clerkId}@exemple.fr`, role: 'chef' },
    });
    const profile = await prisma.chefProfile.create({
      data: { userId: user.id, displayName: 'Camille' },
    });
    chefId = profile.id;
  });

  afterAll(() => prisma.$disconnect());

  it('writes the month that ended once, tells the batch cooker once', async () => {
    const paid = await charge('2031-01-31T22:30:00Z');
    await charge('2031-01-31T23:30:00Z'); // February in Paris.
    await charge('2031-01-10T10:00:00Z', { status: 'failed', paidAt: null });

    expect(await service.run(NOW)).toEqual({ written: 1, emailed: 1 });
    expect(await service.run(NOW)).toEqual({ written: 0, emailed: 0 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ month: 'janvier 2031' }) as unknown,
      }),
    );

    const months = await service.mine(clerkId);
    expect(months).toMatchObject([
      { month: '2031-02', statementReady: false },
      {
        month: '2031-01',
        statementReady: true,
        sessionsCount: 0,
        subscription: [{ id: paid.id, amountTtcCents: 2999, invoiceNumber: null }],
      },
    ]);
    const { pdf, fileName } = await service.pdf(clerkId, '2031-01');
    expect(fileName).toBe('releve-2031-01.pdf');
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    await expect(service.pdf(clerkId, '2031-02')).rejects.toMatchObject({
      response: { code: 'STATEMENT_NOT_FOUND' },
    });
  });

  it('sends again the next morning an e-mail that did not leave', async () => {
    await charge('2031-01-05T10:00:00Z');
    sendTemplate.mockResolvedValueOnce({ sent: false });
    expect(await service.run(NOW)).toEqual({ written: 1, emailed: 0 });
    expect(await service.run(NOW)).toEqual({ written: 0, emailed: 1 });
  });

  it('counts the invoices missing per Paris month', async () => {
    await charge('2031-01-31T23:30:00Z');
    await charge('2031-01-05T10:00:00Z', {
      invoiceNumber: `FA-${randomUUID().slice(0, 8)}`,
    });
    await charge('2031-01-06T10:00:00Z', { amountTtcCents: 0 });
    const latest = await invoices.list();
    expect(latest).toMatchObject({
      month: '2031-02',
      missing: 1,
      months: [
        { month: '2031-02', missing: 1 },
        { month: '2031-01', missing: 0 },
      ],
    });
    const january = await invoices.list('2031-01');
    expect(january.items).toMatchObject([
      {
        chefName: 'Camille',
        amountHtCents: 2499,
        amountVatCents: 500,
        tierLabel: 'Atelier',
      },
    ]);
  });
});
