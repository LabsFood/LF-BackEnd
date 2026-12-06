import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/services/messaging.service';
import { UsersService } from '../users/users.service';
import { BookingIssuesService, issueMessage } from './booking-issues.service';
import { BookingsService } from './bookings.service';

const BOOKING = {
  id: 'booking-1',
  reference: 'LF-2026-0025',
  startsAt: new Date('2026-12-05T13:00:00.000Z'),
  status: 'confirmed',
};

describe('BookingIssuesService', () => {
  let prisma: {
    booking: { findFirst: jest.Mock };
    bookingIssue: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      count: jest.Mock;
    };
  };
  let bookings: { update: jest.Mock };
  let users: { ensurePersistedFromClerk: jest.Mock };
  let messaging: { writeToTeam: jest.Mock };
  let audit: { record: jest.Mock };
  let service: BookingIssuesService;

  beforeEach(() => {
    prisma = {
      booking: { findFirst: jest.fn().mockResolvedValue(BOOKING) },
      bookingIssue: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({
          id: 'issue-1',
          createdAt: new Date('2026-12-06T09:42:00Z'),
        }),
        update: jest.fn().mockImplementation(({ data }: { data: object }) => ({
          id: 'issue-1',
          ...data,
        })),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    bookings = { update: jest.fn().mockResolvedValue({ id: 'booking-1' }) };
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
      bookings as unknown as BookingsService,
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

  it('keeps the report for the console, with the batch cooker’s words', async () => {
    const answer = await service.report('clerk_chef', 'booking-1', {
      reason: 'other',
      details: '  Le client a déménagé.  ',
    });

    expect(prisma.bookingIssue.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          bookingId: 'booking-1',
          reportedByUserId: 'chef-user',
          reason: 'other',
          details: 'Le client a déménagé.',
        },
      }),
    );
    expect(answer).toEqual({ id: 'issue-1', reportedAt: '2026-12-06T09:42:00.000Z' });
  });

  it('refuses a second report while one is open', async () => {
    prisma.bookingIssue.findFirst.mockResolvedValue({ id: 'issue-0' });

    await expect(
      service.report('clerk_chef', 'booking-1', { reason: 'client_absent' }),
    ).rejects.toMatchObject({ response: { code: 'ISSUE_ALREADY_OPEN' } });
    expect(messaging.writeToTeam).not.toHaveBeenCalled();
  });

  describe('in the console', () => {
    const OPEN = { id: 'issue-1', bookingId: 'booking-1', resolvedAt: null };

    it('lists the open reports by default, with the reason in French', async () => {
      prisma.bookingIssue.findMany.mockResolvedValue([
        {
          id: 'issue-1',
          reason: 'client_absent',
          details: null,
          createdAt: new Date(),
          resolution: null,
          resolvedAt: null,
          booking: {
            ...BOOKING,
            endsAt: new Date(),
            client: { id: 'c1', fullName: 'Camille M.' },
            chefProfile: { id: 'p1', displayName: 'Inès' },
          },
        },
      ]);
      prisma.bookingIssue.count.mockResolvedValue(1);

      const list = await service.listForAdmin({});

      expect(prisma.bookingIssue.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { resolvedAt: null } }),
      );
      expect(list.counts).toEqual({ open: 1 });
      expect(list.data[0]).toMatchObject({
        reasonLabel: 'Client absent',
        booking: { reference: 'LF-2026-0025', chef: { displayName: 'Inès' } },
      });
    });

    it('marks the prestation delivered through the admin change, then closes', async () => {
      prisma.bookingIssue.findUnique.mockResolvedValue(OPEN);
      users.ensurePersistedFromClerk.mockResolvedValue({ id: 'admin-user' });

      const done = await service.resolve('clerk_admin', 'issue-1', 'completed');

      expect(bookings.update).toHaveBeenCalledWith('admin', 'clerk_admin', 'booking-1', {
        status: 'delivered',
      });
      expect(done).toMatchObject({
        resolution: 'completed',
        resolvedByUserId: 'admin-user',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'booking.issue_resolved' }),
      );
    });

    it('cancels through the admin change, so both sides are alerted', async () => {
      prisma.bookingIssue.findUnique.mockResolvedValue(OPEN);

      await service.resolve('clerk_admin', 'issue-1', 'cancelled');

      expect(bookings.update).toHaveBeenCalledWith('admin', 'clerk_admin', 'booking-1', {
        status: 'cancelled',
      });
    });

    it('closes without touching the prestation when dismissed', async () => {
      prisma.bookingIssue.findUnique.mockResolvedValue(OPEN);

      await service.resolve('clerk_admin', 'issue-1', 'dismissed');

      expect(bookings.update).not.toHaveBeenCalled();
      expect(prisma.bookingIssue.update).toHaveBeenCalled();
    });

    it('keeps the report open when the status change fails', async () => {
      prisma.bookingIssue.findUnique.mockResolvedValue(OPEN);
      bookings.update.mockRejectedValue(new Error('CHANGED_MEANWHILE'));

      await expect(
        service.resolve('clerk_admin', 'issue-1', 'completed'),
      ).rejects.toThrow();
      expect(prisma.bookingIssue.update).not.toHaveBeenCalled();
    });

    it('refuses a report already settled', async () => {
      prisma.bookingIssue.findUnique.mockResolvedValue({
        ...OPEN,
        resolvedAt: new Date(),
      });

      await expect(
        service.resolve('clerk_admin', 'issue-1', 'dismissed'),
      ).rejects.toMatchObject({ response: { code: 'ISSUE_RESOLVED' } });
    });
  });
});
