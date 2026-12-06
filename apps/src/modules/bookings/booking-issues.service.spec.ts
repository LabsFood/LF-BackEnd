import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/services/messaging.service';
import { UsersService } from '../users/users.service';
import { BookingIssuesService, issueMessage } from './booking-issues.service';

const BOOKING = {
  id: 'booking-1',
  reference: 'LF-2026-0025',
  startsAt: new Date('2026-12-05T13:00:00.000Z'),
  status: 'confirmed',
};

describe('BookingIssuesService', () => {
  let prisma: { booking: { findFirst: jest.Mock } };
  let users: { ensurePersistedFromClerk: jest.Mock };
  let messaging: { writeToTeam: jest.Mock };
  let audit: { record: jest.Mock };
  let service: BookingIssuesService;

  beforeEach(() => {
    prisma = { booking: { findFirst: jest.fn().mockResolvedValue(BOOKING) } };
    users = {
      ensurePersistedFromClerk: jest
        .fn()
        .mockResolvedValue({ id: 'chef-user', role: 'chef' }),
    };
    messaging = { writeToTeam: jest.fn().mockResolvedValue(undefined) };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    service = new BookingIssuesService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      messaging as unknown as MessagingService,
      audit as unknown as AuditService,
    );
  });

  it('writes the report to the team in the batch cooker’s thread', async () => {
    await service.report('clerk_chef', 'booking-1', {
      reason: 'done_not_recorded',
      details: '  J’ai oublié de pointer.  ',
    });

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking-1', chefProfile: { userId: 'chef-user' } },
      }),
    );
    const [user, body] = messaging.writeToTeam.mock.calls[0];
    expect(user).toEqual({ id: 'chef-user', role: 'chef' });
    expect(body).toContain('prestation LF-2026-0025 du samedi 5 décembre');
    expect(body).toContain('Motif : Prestation faite, mais pas pointée');
    expect(body).toContain('Précision : J’ai oublié de pointer.');
  });

  it('keeps the reason in the audit log, never the batch cooker’s words', async () => {
    await service.report('clerk_chef', 'booking-1', {
      reason: 'client_absent',
      details: 'Personne au 12 rue des Lilas',
    });

    const entry = audit.record.mock.calls[0][0];
    expect(entry).toMatchObject({
      actorType: 'chef',
      action: 'booking.issue_reported',
      subjectId: 'booking-1',
      metadata: { reason: 'client_absent', withDetails: true },
    });
    expect(JSON.stringify(entry)).not.toContain('Lilas');
  });

  it('answers 404 for a prestation that is not theirs', async () => {
    prisma.booking.findFirst.mockResolvedValue(null);

    await expect(
      service.report('clerk_chef', 'booking-1', { reason: 'chef_absent' }),
    ).rejects.toMatchObject({ response: { code: 'BOOKING_NOT_FOUND' } });
    expect(messaging.writeToTeam).not.toHaveBeenCalled();
  });

  it('refuses a cancelled prestation', async () => {
    prisma.booking.findFirst.mockResolvedValue({ ...BOOKING, status: 'cancelled' });

    await expect(
      service.report('clerk_chef', 'booking-1', { reason: 'client_wants_cancel' }),
    ).rejects.toMatchObject({ response: { code: 'BOOKING_LOCKED' } });
  });

  it('leaves the precision out when there is none', () => {
    expect(issueMessage(BOOKING, { reason: 'chef_absent' })).not.toContain('Précision');
  });
});
