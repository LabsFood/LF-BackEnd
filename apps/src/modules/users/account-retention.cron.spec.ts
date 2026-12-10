import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountRetentionCron } from './account-retention.cron';
import { UsersService } from './users.service';

describe('AccountRetentionCron', () => {
  const now = new Date('2036-12-03T04:00:00.000Z');
  let prisma: { user: { findMany: jest.Mock } };
  let users: { anonymiseArchived: jest.Mock };
  let audit: { record: jest.Mock };
  let cron: AccountRetentionCron;

  beforeEach(() => {
    prisma = { user: { findMany: jest.fn() } };
    users = { anonymiseArchived: jest.fn() };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    cron = new AccountRetentionCron(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      audit as unknown as AuditService,
    );
  });

  it('anonymises the archives whose retention ended, and journals each', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'u-1' }, { id: 'u-2' }]);
    users.anonymiseArchived.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(cron.runDaily(now)).resolves.toBe(1);

    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: { not: null },
          anonymisedAt: null,
          retentionUntil: { lte: now },
        },
      }),
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'user.anonymised', subjectId: 'u-1' }),
    );
  });

  it('carries on past one failure', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'u-1' }, { id: 'u-2' }]);
    users.anonymiseArchived
      .mockRejectedValueOnce(new Error('lock timeout'))
      .mockResolvedValueOnce(true);

    await expect(cron.runDaily(now)).resolves.toBe(1);
  });
});
