import type { PrismaService } from '../../prisma/prisma.service';
import { PaymentIncidentsService } from './payment-incidents.service';

const incident = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  kind: 'refund',
  amountCents: 5000,
  reason: null,
  status: 'closed',
  chefShareCents: 2727,
  recoveryStatus: 'recovered',
  recoveryReference: 'trr_1',
  creditNoteNumber: null,
  createdAt: new Date('2026-12-27T10:00:00Z'),
  chefProfile: { id: 'chef-1', displayName: 'Camille', userId: 'chef-user' },
  payment: {
    id: 'p1',
    method: 'cb',
    purpose: 'service',
    invoice: null,
    booking: { id: 'b1', reference: 'LF-1' },
  },
  ...over,
});

describe('PaymentIncidentsService', () => {
  let incidents: Record<string, jest.Mock>;
  let payment: Record<string, jest.Mock>;
  let subscriptionCharge: { findUnique: jest.Mock };
  let takeBackShare: jest.Mock;
  let notify: jest.Mock;
  let team: jest.Mock;
  let service: PaymentIncidentsService;

  beforeEach(() => {
    incidents = {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue(incident()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue(incident({ kind: 'dispute', status: 'open' })),
    };
    payment = {
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ booking: { chefProfileId: 'chef-1' } }),
      update: jest.fn(),
    };
    subscriptionCharge = { findUnique: jest.fn().mockResolvedValue(null) };
    takeBackShare = jest
      .fn()
      .mockResolvedValue({ shareCents: 2727, status: 'recovered', reference: 'trr_1' });
    notify = jest.fn();
    team = jest.fn();
    service = new PaymentIncidentsService(
      {
        paymentIncident: incidents,
        payment,
        chefSubscriptionCharge: subscriptionCharge,
      } as unknown as PrismaService,
      { takeBackShare } as never,
      { notify } as never,
      { ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin' }) } as never,
      { record: jest.fn() } as never,
      { send: team } as never,
    );
  });

  const refund = (cumulativeCents: number) =>
    service.recordRefund({
      payment: { id: 'p1', amountTtc: 11000 },
      chargeId: 'ch_1',
      cumulativeCents,
    });

  it('a second partial refund takes back its own share only', async () => {
    incidents.aggregate.mockResolvedValue({ _sum: { amountCents: 3000 } });
    await refund(8000);
    expect(incidents.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          externalId: 'refund:ch_1:8000',
          amountCents: 5000,
          recoveryStatus: 'pending',
        }),
      }),
    );
    expect(takeBackShare).toHaveBeenCalledWith({
      paymentId: 'p1',
      keptBeforeCents: 8000,
      keptAfterCents: 3000,
      key: 'refund:ch_1:8000',
    });
    expect(notify).toHaveBeenCalledWith('chef-user', 'payout.adjusted', {
      type: 'booking',
      id: 'b1',
    });
    expect(team).toHaveBeenCalledTimes(1);
  });

  it('a replayed refund does nothing', async () => {
    incidents.aggregate.mockResolvedValue({ _sum: { amountCents: 5000 } });
    await refund(5000);
    incidents.aggregate.mockResolvedValue({ _sum: { amountCents: null } });
    incidents.createMany.mockResolvedValue({ count: 0 });
    await refund(5000);
    expect(takeBackShare).not.toHaveBeenCalled();
  });

  it('a lost dispute leaves the batch cooker’s net alone and tells the team', async () => {
    payment.findUnique.mockResolvedValue({
      id: 'p1',
      amountTtc: 11000,
      refundedAmount: null,
      booking: { chefProfileId: 'chef-1' },
    });
    const dispute = {
      id: 'dp_1',
      payment_intent: 'pi_1',
      amount: 11000,
      reason: 'fraudulent',
      status: 'lost',
    };
    await expect(service.handleDispute('closed', dispute as never)).resolves.toBe(true);
    expect(payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'refunded', refundedAmount: 11000 }),
      }),
    );
    expect(takeBackShare).not.toHaveBeenCalled();
    expect(team).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Contestation perdue' }),
    );
  });

  it('the team names who bears a lost dispute: the share is taken back from the chef only', async () => {
    const lost = incident({ kind: 'dispute', status: 'lost', fault: null });
    lost.payment.booking = { ...lost.payment.booking, client: {} } as never;
    incidents.findUnique.mockResolvedValue(lost);
    incidents.update.mockResolvedValue({ ...lost, fault: 'chef' });
    payment.findUniqueOrThrow.mockResolvedValue({
      amountTtc: 11000,
      refundedAmount: 5000,
    });

    await expect(service.nameFault('a', 'i1', 'platform')).resolves.toMatchObject({
      fault: 'platform',
      faultDue: false,
    });
    expect(takeBackShare).not.toHaveBeenCalled();

    await service.nameFault('a', 'i1', 'chef');
    expect(takeBackShare).toHaveBeenCalledWith({
      paymentId: 'p1',
      keptBeforeCents: 11000,
      keptAfterCents: 6000,
      key: 'dispute:i1',
    });
    expect(notify).toHaveBeenCalledTimes(1);

    incidents.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.nameFault('a', 'i1', 'chef')).rejects.toMatchObject({
      response: { code: 'FAULT_ALREADY_NAMED' },
    });
    expect(takeBackShare).toHaveBeenCalledTimes(1);

    incidents.findUnique.mockResolvedValue(incident({ kind: 'dispute', status: 'won' }));
    await expect(service.nameFault('a', 'i1', 'chef')).rejects.toMatchObject({
      response: { code: 'NO_FAULT_TO_NAME' },
    });
  });

  it('a dispute on a subscription is followed too, any other charge is not ours', async () => {
    const dispute = { id: 'dp_2', payment_intent: 'pi_2', amount: 2999, reason: 'x' };
    await expect(service.handleDispute('created', dispute as never)).resolves.toBe(false);
    subscriptionCharge.findUnique.mockResolvedValue({ chefProfileId: 'chef-1' });
    await expect(service.handleDispute('created', dispute as never)).resolves.toBe(true);
    expect(incidents.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentId: null, chefProfileId: 'chef-1' }),
      }),
    );
  });

  it('refuses to record a recovery that nothing waits for', async () => {
    incidents.findUnique.mockResolvedValue(incident());
    await expect(
      service.update('clerk', 'i1', { recoveryReference: 'virement' }),
    ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_RECOVER' } });
  });
});
