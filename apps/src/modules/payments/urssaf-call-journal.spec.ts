import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { runInJobContext } from '../../common/logging/request-context';
import type { PrismaService } from '../../prisma/prisma.service';
import { UrssafCallJournal } from './urssaf-call-journal';

function setup() {
  const prisma = {
    urssafCall: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
  };
  const config = { get: () => 'sandbox' } as unknown as ConfigService;
  const journal = new UrssafCallJournal(prisma as unknown as PrismaService, config);
  return { journal, prisma };
}

const ENTRY = {
  at: new Date('2026-12-16T10:00:00Z'),
  operation: '050' as const,
  method: 'POST' as const,
  path: '/demandePaiement',
  httpStatus: 500,
  errorCode: 'ERREUR_TECHNIQUE',
  errorMessage: 'Erreur',
  durationMs: 120,
  attempts: 1,
  urssafRequestId: 'r-1',
  subject: { userId: 'u1', paymentIds: ['p1'] },
};

describe('UrssafCallJournal', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it('writes a failed call with the mode and the run that made it', async () => {
    const { journal, prisma } = setup();
    await runInJobContext('urssaf-payments-refresh', () => journal.record(ENTRY));
    expect(prisma.urssafCall.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        mode: 'sandbox',
        operation: '050',
        outcome: 'failed',
        errorCode: 'ERREUR_TECHNIQUE',
        correlationId: expect.stringMatching(/^job-urssaf-payments-refresh-/),
        userId: 'u1',
        paymentIds: ['p1'],
      }),
    });
  });

  it('never fails the call it describes', async () => {
    const { journal, prisma } = setup();
    prisma.urssafCall.create.mockRejectedValue(new Error('db down'));
    await expect(
      journal.record({ ...ENTRY, errorCode: undefined }),
    ).resolves.toBeUndefined();
  });

  it('purges rows older than 180 days', async () => {
    const { journal, prisma } = setup();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await expect(journal.purge()).resolves.toBe(2);
    const { where } = prisma.urssafCall.deleteMany.mock.calls[0][0] as {
      where: { at: { lt: Date } };
    };
    expect(Date.now() - where.at.lt.getTime()).toBeGreaterThan(179 * 86_400_000);
  });
});
