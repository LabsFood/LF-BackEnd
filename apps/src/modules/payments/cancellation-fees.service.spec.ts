import { ConfigService } from '@nestjs/config';

import type { StripeService } from '../../integrations/stripe.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { CancellationFeesService } from './cancellation-fees.service';
import type { PaymentInvoicesService } from './payment-invoices.service';
import type { ChefPayoutsService } from './payouts/chef-payouts.service';

const CHARGE = {
  id: 'charge-1',
  kind: 'client_fee',
  status: 'due',
  amountTtcCents: 11_000,
  paymentId: null,
  booking: {
    id: 'booking-1',
    reference: 'LF-2027-0001',
    currency: 'EUR',
    clientId: 'client-1',
    chefProfileId: 'chef-1',
    stripeCustomerId: 'cus_1',
    stripePaymentMethodId: 'pm_1',
    client: { email: 'client@example.com' },
  },
};

describe('CancellationFeesService', () => {
  let prisma: Record<string, Record<string, jest.Mock> | jest.Mock>;
  let intents: { create: jest.Mock };
  let invoices: { issue: jest.Mock; archive: jest.Mock };
  let payouts: { payCardNow: jest.Mock };
  let reportOverpayment: jest.Mock;
  let sessions: Record<'retrieve' | 'expire', jest.Mock>;
  let service: CancellationFeesService;

  beforeEach(() => {
    prisma = {
      bookingCancellationCharge: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(CHARGE),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      payment: {
        create: jest.fn().mockResolvedValue({ id: 'payment-1' }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      commission: { updateMany: jest.fn() },
      quote: { findUnique: jest.fn().mockResolvedValue(null) },
      platformSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(),
    };
    (prisma.$transaction as jest.Mock).mockImplementation(
      (work: (tx: unknown) => unknown) => work(prisma),
    );
    intents = {
      create: jest.fn().mockResolvedValue({ id: 'pi_1', status: 'succeeded' }),
    };
    sessions = { retrieve: jest.fn(), expire: jest.fn() };
    reportOverpayment = jest.fn();
    const stripe = {
      configured: true,
      getClient: () => ({ paymentIntents: intents, checkout: { sessions } }),
    };
    const config = { get: (_key: string, fallback?: unknown) => fallback };
    invoices = {
      issue: jest.fn().mockResolvedValue({ id: 'invoice-1' }),
      archive: jest.fn(),
    };
    payouts = { payCardNow: jest.fn() };
    service = new CancellationFeesService(
      prisma as unknown as PrismaService,
      stripe as unknown as StripeService,
      config as unknown as ConfigService,
      invoices as unknown as PaymentInvoicesService,
      payouts as unknown as ChefPayoutsService,
      { reportOverpayment } as never,
    );
  });

  it('charges the saved card on the SAS, a fee payment with its commission withheld', async () => {
    await expect(service.chargeSavedCard('charge-1')).resolves.toBe('charged');

    const payments = prisma.payment as Record<string, jest.Mock>;
    expect(payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        purpose: 'cancellation_fee',
        method: 'cb',
        amountTtc: 11_000,
        taxCreditEligibleAmount: 0,
        commission: {
          create: expect.objectContaining({ collectionMethod: 'payout_withholding' }),
        },
      }),
    });
    expect(intents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 11_000,
        off_session: true,
        payment_method: 'pm_1',
        transfer_group: 'booking-1',
        metadata: expect.objectContaining({ purpose: 'cancellation_fee' }),
      }),
      { idempotencyKey: 'cancellation-fee-payment-1' },
    );
  });

  it('leaves the fee to pay from the screen when the card is refused', async () => {
    intents.create.mockRejectedValue({
      type: 'StripeCardError',
      code: 'card_declined',
      decline_code: 'insufficient_funds',
    });

    await expect(service.chargeSavedCard('charge-1')).resolves.toBe('refused');
    expect(
      (prisma.bookingCancellationCharge as Record<string, jest.Mock>).updateMany,
    ).toHaveBeenLastCalledWith({
      where: { id: 'charge-1', status: { in: ['due', 'processing', 'failed'] } },
      data: { status: 'failed' },
    });
  });

  it('leaves the fee being charged when Stripe does not answer', async () => {
    intents.create.mockRejectedValue(new Error('socket hang up'));
    await expect(service.chargeSavedCard('charge-1')).resolves.toBe('unanswered');
    expect(
      (prisma.bookingCancellationCharge as Record<string, jest.Mock>).updateMany,
    ).toHaveBeenCalledTimes(1);
  });

  it('charges nothing without a saved card', async () => {
    (
      prisma.bookingCancellationCharge as Record<string, jest.Mock>
    ).findUniqueOrThrow.mockResolvedValue({
      ...CHARGE,
      booking: { ...CHARGE.booking, stripePaymentMethodId: null },
    });

    await expect(service.chargeSavedCard('charge-1')).resolves.toBe('no_card');
    expect(intents.create).not.toHaveBeenCalled();
  });

  it('settles a paid fee: invoice, then the batch cooker’s net', async () => {
    await service.handleSucceeded(
      { id: 'payment-1', bookingId: 'booking-1', status: 'pending' } as never,
      { id: 'pi_1', latest_charge: 'ch_1' } as never,
    );

    expect(
      (prisma.bookingCancellationCharge as Record<string, jest.Mock>).updateMany,
    ).toHaveBeenCalledWith({
      where: {
        bookingId: 'booking-1',
        status: { in: ['due', 'processing', 'failed'] },
      },
      data: { status: 'paid', paymentId: 'payment-1' },
    });
    expect(invoices.issue).toHaveBeenCalled();
    expect(payouts.payCardNow).toHaveBeenCalledWith('payment-1');
    expect(reportOverpayment).not.toHaveBeenCalled();
  });

  it('tells the team when a fee waived or already paid is paid again', async () => {
    (
      prisma.bookingCancellationCharge as Record<string, jest.Mock>
    ).updateMany.mockResolvedValue({ count: 0 });
    const payment = {
      id: 'payment-1',
      bookingId: 'booking-1',
      status: 'pending',
      amountTtc: 11_000,
    };
    await service.handleSucceeded(
      payment as never,
      { id: 'pi_1', latest_charge: 'ch_1' } as never,
    );
    expect(reportOverpayment).toHaveBeenCalledWith(payment, 11_000);
  });

  it('never charges the card while a page of the fee was paid', async () => {
    (prisma.payment as Record<string, jest.Mock>).findMany.mockResolvedValue([
      { id: 'p0', status: 'pending', metadata: { checkoutSessionId: 'cs_0' } },
    ]);
    sessions.retrieve.mockResolvedValue({ status: 'complete', payment_status: 'paid' });
    await expect(service.chargeSavedCard('charge-1')).resolves.toBe('busy');
    expect(intents.create).not.toHaveBeenCalled();
  });
});
