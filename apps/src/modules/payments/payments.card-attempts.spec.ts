import type { ConfigService } from '@nestjs/config';

import type { StripeService } from '../../integrations/stripe.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import type { PaymentInvoicesService } from './payment-invoices.service';
import type { CancellationFeesService } from './cancellation-fees.service';
import { PaymentsService } from './payments.service';
import type { ChefPayoutsService } from './payouts/chef-payouts.service';

/** 07/12/2026: a card page left open blocked the immediate advance. */
function setup(attempts: object[]) {
  const tx = {
    payment: { update: jest.fn() },
    commission: { updateMany: jest.fn() },
  };
  const prisma = {
    payment: { findMany: jest.fn().mockResolvedValue(attempts) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const client = {
    checkout: { sessions: { retrieve: jest.fn(), expire: jest.fn() } },
    paymentIntents: { retrieve: jest.fn(), cancel: jest.fn() },
  };
  const stripe = { getClient: () => client };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    stripe as unknown as StripeService,
    {} as ConfigService,
    {} as UsersService,
    {} as PaymentInvoicesService,
    {} as ChefPayoutsService,
    {} as unknown as CancellationFeesService,
    {
      recordRefund: jest.fn(),
      recordReprise: jest.fn(),
      lostToDisputes: jest.fn().mockResolvedValue(0),
    } as never,
  );
  return { service, client, tx };
}

const page = {
  id: 'p1',
  status: 'pending',
  stripePaymentIntentId: null,
  metadata: { checkoutSessionId: 'cs_1' },
};

describe('PaymentsService.closeOpenCardAttempts', () => {
  it('expires an abandoned Checkout page and retires its row', async () => {
    const { service, client, tx } = setup([page]);
    client.checkout.sessions.retrieve.mockResolvedValue({
      status: 'open',
      payment_status: 'unpaid',
    });

    await service.closeOpenCardAttempts('b1');

    expect(client.checkout.sessions.expire).toHaveBeenCalledWith('cs_1');
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({ status: 'failed' }),
    });
    expect(tx.commission.updateMany).toHaveBeenCalled();
  });

  it('retires a page Stripe already expired without calling expire', async () => {
    const { service, client, tx } = setup([page]);
    client.checkout.sessions.retrieve.mockResolvedValue({
      status: 'expired',
      payment_status: 'unpaid',
    });

    await service.closeOpenCardAttempts('b1');

    expect(client.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(tx.payment.update).toHaveBeenCalled();
  });

  it('refuses when the page was paid: no second billing through URSSAF', async () => {
    const { service, client, tx } = setup([page]);
    client.checkout.sessions.retrieve.mockResolvedValue({
      status: 'complete',
      payment_status: 'paid',
    });

    await expect(service.closeOpenCardAttempts('b1')).rejects.toMatchObject({
      response: { code: 'CARD_PAYMENT_UNDER_WAY' },
    });
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it('cancels an unconfirmed intent, refuses one being paid', async () => {
    const intentRow = {
      id: 'p2',
      status: 'pending',
      stripePaymentIntentId: 'pi_1',
      metadata: null,
    };

    const open = setup([intentRow]);
    open.client.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      status: 'requires_payment_method',
    });
    await open.service.closeOpenCardAttempts('b1');
    expect(open.client.paymentIntents.cancel).toHaveBeenCalledWith('pi_1');
    expect(open.tx.payment.update).toHaveBeenCalled();

    const paying = setup([intentRow]);
    paying.client.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      status: 'processing',
    });
    await expect(paying.service.closeOpenCardAttempts('b1')).rejects.toMatchObject({
      response: { code: 'CARD_PAYMENT_UNDER_WAY' },
    });
    expect(paying.client.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it('does nothing when no card attempt is open', async () => {
    const { service, tx } = setup([]);
    await service.closeOpenCardAttempts('b1');
    expect(tx.payment.update).not.toHaveBeenCalled();
  });
});
