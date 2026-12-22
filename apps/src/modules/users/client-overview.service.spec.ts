import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { PrismaService } from '../../prisma/prisma.service';
import { ClientOverviewService } from './client-overview.service';

const AT = new Date('2026-12-10T08:00:00Z');

const payment = (over: Record<string, unknown> = {}) => ({
  id: 'p-1',
  bookingId: 'b-1',
  purpose: 'service',
  method: 'cb',
  status: 'succeeded',
  amountTtc: 11000,
  refundedAmount: null,
  paidAt: AT,
  createdAt: AT,
  cesuSettlement: null,
  chefPayout: null,
  cancellationCharge: null,
  invoice: null,
  booking: { startsAt: AT, quote: null, sessionInvoice: null },
  ...over,
});

function setup(payments: unknown[] = [], user: Record<string, unknown> | null = {}) {
  const none = () => ({ findMany: jest.fn().mockResolvedValue([]) });
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(
        user && {
          id: 'u-1',
          email: 'marie@exemple.fr',
          archivedEmail: null,
          deletedAt: null,
          ...user,
        },
      ),
    },
    payment: { findMany: jest.fn().mockResolvedValue(payments) },
    conversation: none(),
    contactMessage: none(),
    quote: none(),
    bookingIssue: none(),
    review: none(),
    bookingCancellationCharge: none(),
    chefProfile: none(),
    urssafClientDossier: { findUnique: jest.fn().mockResolvedValue(null) },
    urssafCall: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const service = new ClientOverviewService(
    prisma as unknown as PrismaService,
    { get: (_: string, fallback?: unknown) => fallback } as unknown as ConfigService,
  );
  return { service, prisma };
}

describe('ClientOverviewService', () => {
  it('answers 404 for an unknown client', async () => {
    await expect(setup([], null).service.read('x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('reads the VAT rate frozen with the money before the one in force', async () => {
    const { service } = setup([
      payment({ id: 'payout', chefPayout: { vatRateBps: 2000 } }),
      payment({ id: 'fee', cancellationCharge: { vatRateBps: 550 } }),
      payment({
        id: 'former',
        invoice: { id: 'inv', invoiceNumber: 'LF-1', snapshot: {} },
      }),
      payment({ id: 'today' }),
    ]);
    const { payments } = await service.read('u-1');
    expect(payments.map((p) => [p.id, p.vatRateBps])).toEqual([
      ['payout', 2000],
      ['fee', 550],
      // Sold by the batch cooker, in VAT franchise.
      ['former', 0],
      ['today', 1000],
    ]);
  });

  it('gives the uploaded invoice to the prestation, never to the groceries', async () => {
    const booking = {
      startsAt: AT,
      quote: { id: 'q-1' },
      sessionInvoice: { invoiceNumber: 'F-12' },
    };
    const { service } = setup([
      payment({ booking }),
      payment({ id: 'p-2', purpose: 'courses', booking }),
    ]);
    const { payments } = await service.read('u-1');
    expect(payments[0]).toMatchObject({
      custom: true,
      invoice: { source: 'session', id: 'b-1', number: 'F-12' },
    });
    expect(payments[1].invoice).toBeNull();
  });

  it('looks for contact messages under the real address of an archived account', async () => {
    const archived = { email: 'archived-1@deleted.invalid', deletedAt: AT };
    const kept = setup([], { ...archived, archivedEmail: 'marie@exemple.fr' });
    await kept.service.read('u-1');
    expect(kept.prisma.contactMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: 'marie@exemple.fr', mode: 'insensitive' } },
      }),
    );
    const erased = setup([], archived);
    await erased.service.read('u-1');
    expect(erased.prisma.contactMessage.findMany).not.toHaveBeenCalled();
  });

  it('says a client without a dossier never asked for the immediate advance', async () => {
    const { urssaf } = await setup().service.read('u-1');
    expect(urssaf).toEqual({ state: 'none', registeredAt: null });
  });
});
