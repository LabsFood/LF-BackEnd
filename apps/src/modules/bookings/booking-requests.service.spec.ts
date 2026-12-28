import { BookingRequestsService } from './booking-requests.service';

const H = 60 * 60 * 1000;
const NOW = new Date('2026-12-01T10:00:00Z');

const row = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  reference: 'LF-1',
  status: 'pending',
  clientId: 'client-1',
  chefProfileId: 'chef-1',
  startsAt: new Date(NOW.getTime() + 10 * 24 * H),
  endsAt: new Date(NOW.getTime() + 10 * 24 * H + 3 * H),
  amountTtc: 8400,
  priceCents: 8400,
  currency: 'EUR',
  paymentMethod: 'cb',
  stripeCustomerId: 'cus_1',
  cardSetupSessionId: null,
  cardSavedAt: NOW,
  cardFailedAt: null,
  cardFailureCode: null,
  createdAt: NOW,
  requestedAt: NOW,
  acceptBy: new Date(NOW.getTime() + 48 * H),
  acceptedAt: null,
  autoChargedAt: null,
  cesuReminderSentAt: null,
  client: { email: 'c@x.fr', fullName: 'Claire Martin' },
  chefProfile: {
    displayName: 'BatchCo',
    userId: 'chef-user',
    user: { email: 'k@x.fr', fullName: 'Karim' },
  },
  ...over,
});

describe('BookingRequestsService', () => {
  let prisma: Record<string, Record<string, jest.Mock>>;
  let payments: { chargeSavedCard: jest.Mock; recoverSavedCardCharges: jest.Mock };
  let queryRaw: jest.Mock;
  let bookingPayments: { settleWithUrssafFor: jest.Mock };
  let mailer: Record<string, jest.Mock>;
  let service: BookingRequestsService;
  let sessions: { expire: jest.Mock; retrieve: jest.Mock };
  let notify: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    prisma = {
      booking: {
        findFirst: jest.fn().mockResolvedValue(row()),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row()),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      payment: {
        count: jest.fn().mockResolvedValue(0),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountTtc: 0 } }),
      },
      urssafLink: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    payments = {
      chargeSavedCard: jest.fn().mockResolvedValue({ ok: true }),
      recoverSavedCardCharges: jest.fn().mockResolvedValue([]),
    };
    queryRaw = jest.fn().mockResolvedValue([]);
    bookingPayments = { settleWithUrssafFor: jest.fn().mockResolvedValue({}) };
    mailer = {
      requestDeclined: jest.fn(),
      cardNotSaved: jest.fn(),
      chargeFailed: jest.fn(),
      cesuReminder: jest.fn(),
      requestChef: jest.fn(),
    };
    sessions = { expire: jest.fn().mockResolvedValue({}), retrieve: jest.fn() };
    notify = jest.fn().mockResolvedValue(undefined);
    service = new BookingRequestsService(
      {
        ...prisma,
        $queryRaw: queryRaw,
        $transaction: (work: (tx: unknown) => unknown) => work(prisma),
      } as never,
      { chefIdentity: jest.fn().mockResolvedValue({ chefProfileId: 'chef-1' }) } as never,
      { configured: true, getClient: () => ({ checkout: { sessions } }) } as never,
      {} as never,
      { record: jest.fn() } as never,
      { notify } as never,
      mailer as never,
      { detailFor: jest.fn().mockResolvedValue({ id: 'b1' }) } as never,
      payments as never,
      bookingPayments as never,
    );
  });

  /** The first read looks for stopped claims, the second for money left to take. */
  const withMoneyLeft = (id: string) =>
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id }]);

  afterEach(() => jest.useRealTimers());

  it('accepting concludes the contract and charges nothing before the session', async () => {
    await service.accept('clerk', 'b1');
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', status: 'pending', acceptedAt: null, refusedAt: null },
      data: { status: 'confirmed', acceptedAt: NOW, concludedAt: NOW },
    });
    // In the transaction that accepts: the client is told, or nothing is accepted.
    expect(notify).toHaveBeenCalledWith(
      row().clientId,
      'booking.accepted',
      { type: 'booking', id: 'b1' },
      prisma,
    );
    expect(payments.chargeSavedCard).not.toHaveBeenCalled();
  });

  it('charges a card booking made on short notice at acceptance (7.3)', async () => {
    const soon = {
      startsAt: new Date(NOW.getTime() + 10 * H),
      endsAt: new Date(NOW.getTime() + 13 * H),
    };
    prisma.booking.findFirst.mockResolvedValue(row(soon));
    prisma.booking.findUniqueOrThrow.mockResolvedValue(row({ ...soon, acceptedAt: NOW }));
    await service.accept('clerk', 'b1');
    expect(payments.chargeSavedCard).toHaveBeenCalledWith('b1');
  });

  it('refuses an answer after the 48 h', async () => {
    prisma.booking.findFirst.mockResolvedValue(
      row({ acceptBy: new Date(NOW.getTime() - 1) }),
    );
    await expect(service.accept('clerk', 'b1')).rejects.toMatchObject({
      response: { code: 'REQUEST_EXPIRED' },
    });
  });

  describe('a card the bank refused', () => {
    const waiting = (over: Record<string, unknown> = {}) =>
      row({
        cardSavedAt: null,
        requestedAt: null,
        acceptBy: null,
        cardSetupSessionId: 'cs_1',
        ...over,
      });
    const ago = (ms: number) => new Date(NOW.getTime() - ms);
    const refused = { cardFailureCode: 'setup_intent_authentication_failure' };
    /** The job reads: cards to retry, requests to drop, then the two older lists. */
    const jobReads = (retry: unknown[], drop: unknown[]) =>
      prisma.booking.findMany.mockResolvedValueOnce(retry).mockResolvedValueOnce(drop);
    const failed = (metadata: Record<string, string>) =>
      service.handleSetupIntentFailed({
        id: 'seti_1',
        metadata,
        last_setup_error: { code: refused.cardFailureCode },
      } as never);

    it('is noted on a request still waiting for its card', async () => {
      await expect(failed({ purpose: 'booking_card', bookingId: 'b1' })).resolves.toBe(
        true,
      );
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({
        where: { id: 'b1', status: 'pending', cardSavedAt: null },
        data: { cardFailedAt: NOW, cardFailureCode: refused.cardFailureCode },
      });
    });

    it('leaves a grocery card or a mandate alone', async () => {
      await expect(failed({ purpose: 'courses', groceryRunId: 'g1' })).resolves.toBe(
        false,
      );
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });

    it('invites the client to try again until the hour is over', async () => {
      const createdAt = ago(H / 2);
      jobReads([waiting({ ...refused, createdAt, cardFailedAt: ago(H / 3) })], []);
      await expect(service.expireRequests(NOW)).resolves.toMatchObject({
        retried: 1,
        abandoned: 0,
      });
      expect(notify).toHaveBeenCalledWith(
        'client-1',
        'booking.card_failed',
        { type: 'booking', id: 'b1' },
        prisma,
      );
      expect(mailer.cardNotSaved).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'authentication',
          deadline: new Date(createdAt.getTime() + H),
        }),
      );
      expect(sessions.expire).not.toHaveBeenCalled();
    });

    it('writes once when two instances run the job', async () => {
      jobReads([waiting({ ...refused, cardFailedAt: ago(H / 3) })], []);
      prisma.booking.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.expireRequests(NOW)).resolves.toMatchObject({ retried: 0 });
      expect(mailer.cardNotSaved).not.toHaveBeenCalled();
    });

    it('closes the card page, drops the request and tells the client', async () => {
      jobReads([], [waiting({ createdAt: ago(2 * H) })]);
      await expect(service.expireRequests(NOW)).resolves.toMatchObject({ abandoned: 1 });
      expect(sessions.expire).toHaveBeenCalledWith('cs_1');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'cancelled' } }),
      );
      expect(mailer.cardNotSaved).toHaveBeenCalledWith(
        expect.objectContaining({ reason: null, deadline: null }),
      );
    });

    it('keeps a request whose card was saved at the last minute', async () => {
      jobReads([], [waiting({ createdAt: ago(2 * H) })]);
      sessions.expire.mockRejectedValue(new Error('already complete'));
      sessions.retrieve.mockResolvedValue({
        status: 'complete',
        setup_intent: {
          id: 'seti_1',
          status: 'succeeded',
          payment_method: { id: 'pm_1', card: { brand: 'visa', last4: '4242' } },
        },
      });
      prisma.booking.findUniqueOrThrow.mockResolvedValue(waiting());
      await expect(service.expireRequests(NOW)).resolves.toMatchObject({ abandoned: 0 });
      expect(mailer.requestChef).toHaveBeenCalled();
      expect(mailer.cardNotSaved).not.toHaveBeenCalled();
    });

    it('waits for the next run when Stripe does not answer', async () => {
      jobReads([], [waiting({ createdAt: ago(2 * H) })]);
      sessions.expire.mockRejectedValue(new Error('network'));
      sessions.retrieve.mockRejectedValue(new Error('network'));
      await expect(service.expireRequests(NOW)).resolves.toMatchObject({ abandoned: 0 });
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });
  });

  it('a refusal cancels and tells the client nothing was charged', async () => {
    await service.refuse('clerk', 'b1', ' Complet ');
    expect(prisma.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'cancelled', refusedAt: NOW, refusalReason: 'Complet' },
      }),
    );
    expect(mailer.requestDeclined).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Complet', expired: false }),
    );
  });

  it('after the session: sends the advance to URSSAF when the link is active', async () => {
    const ended = {
      startsAt: new Date(NOW.getTime() - 4 * H),
      endsAt: new Date(NOW.getTime() - H),
    };
    withMoneyLeft('b1');
    prisma.booking.findUniqueOrThrow.mockResolvedValue(
      row({
        ...ended,
        status: 'confirmed',
        paymentMethod: 'avance_immediate',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
      }),
    );
    prisma.urssafLink.findUnique.mockResolvedValue({ status: 'active' });
    await service.settleDue(NOW);
    expect(bookingPayments.settleWithUrssafFor).toHaveBeenCalledWith('b1');
    expect(payments.chargeSavedCard).not.toHaveBeenCalled();
  });

  it('after the session: a refused card warns the client, once', async () => {
    const ended = {
      startsAt: new Date(NOW.getTime() - 4 * H),
      endsAt: new Date(NOW.getTime() - H),
    };
    withMoneyLeft('b1');
    prisma.booking.findUniqueOrThrow.mockResolvedValue(
      row({
        ...ended,
        status: 'confirmed',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
      }),
    );
    payments.chargeSavedCard.mockResolvedValue({ ok: false, code: 'card_declined' });
    await service.settleDue(NOW);
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', autoChargedAt: null },
      data: { autoChargedAt: NOW },
    });
    expect(mailer.chargeFailed).toHaveBeenCalledWith(
      expect.objectContaining({ bookingId: 'b1', amountCents: 8400 }),
    );
  });

  it('after the session: Stripe silent, nobody is asked to pay', async () => {
    withMoneyLeft('b1');
    prisma.booking.findUniqueOrThrow.mockResolvedValue(
      row({
        startsAt: new Date(NOW.getTime() - 4 * H),
        endsAt: new Date(NOW.getTime() - H),
        status: 'confirmed',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
      }),
    );
    payments.chargeSavedCard.mockResolvedValue({
      ok: false,
      code: 'CHARGE_UNANSWERED',
      unanswered: true,
    });
    await service.settleDue(NOW);
    expect(mailer.chargeFailed).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('after the session: a page being paid, the card is left for the next run', async () => {
    withMoneyLeft('b1');
    prisma.booking.findUniqueOrThrow.mockResolvedValue(
      row({
        startsAt: new Date(NOW.getTime() - 4 * H),
        endsAt: new Date(NOW.getTime() - H),
        status: 'confirmed',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
      }),
    );
    payments.chargeSavedCard.mockResolvedValue({
      ok: false,
      code: 'CARD_PAYMENT_UNDER_WAY',
      notStarted: true,
    });
    await service.settleDue(NOW);
    expect(prisma.booking.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { autoChargedAt: null },
    });
    expect(mailer.chargeFailed).not.toHaveBeenCalled();
  });

  it('a charge looked up later: refused is told, never sent is taken again', async () => {
    payments.recoverSavedCardCharges.mockResolvedValue([
      { bookingId: 'b1', outcome: 'refused' },
      { bookingId: 'b2', outcome: 'retry' },
      { bookingId: 'b3', outcome: 'paid' },
    ]);
    queryRaw.mockResolvedValueOnce([{ id: 'b4' }]);
    await service.settleDue(NOW);
    expect(mailer.chargeFailed).toHaveBeenCalledTimes(1);
    expect(prisma.booking.update.mock.calls.map(([call]) => call)).toEqual([
      { where: { id: 'b2' }, data: { autoChargedAt: null } },
      { where: { id: 'b4' }, data: { autoChargedAt: null } },
    ]);
  });

  it('after the session: reminds a CESU client instead of charging', async () => {
    const ended = {
      startsAt: new Date(NOW.getTime() - 4 * H),
      endsAt: new Date(NOW.getTime() - H),
    };
    withMoneyLeft('b1');
    prisma.booking.findUniqueOrThrow.mockResolvedValue(
      row({
        ...ended,
        status: 'confirmed',
        paymentMethod: 'cesu',
        acceptedAt: new Date(NOW.getTime() - 9 * 24 * H),
      }),
    );
    await service.settleDue(NOW);
    expect(mailer.cesuReminder).toHaveBeenCalled();
    expect(payments.chargeSavedCard).not.toHaveBeenCalled();
  });
});
