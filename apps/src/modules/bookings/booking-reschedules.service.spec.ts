import { ConflictException, Logger } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { BookingReschedulesService } from './booking-reschedules.service';
import { BookingsMailer } from './bookings.mailer';

const HOUR = 3_600_000;
// One instant for every fixture, so times read twice are equal to the millisecond.
// On the hour: a new time must start on the hour.
const NOW = Math.floor(Date.now() / HOUR) * HOUR;
const hoursAhead = (h: number) => new Date(NOW + h * HOUR);

const booking = (over: Record<string, unknown> = {}) => {
  const startsAt = hoursAhead(7 * 24);
  return {
    id: 'b1',
    reference: 'LF-2030-0001',
    status: 'confirmed',
    chefProfileId: 'chef-1',
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * HOUR),
    concludedAt: null,
    createdAt: hoursAhead(-30 * 24),
    menuFrozenAt: null,
    groceriesValidatedAt: null,
    clientId: 'client-1',
    client: { email: 'sophie@example.com', fullName: 'Sophie Marchand' },
    chefProfile: {
      displayName: 'Chez Marie',
      userId: 'chef-user',
      user: { email: 'marie@example.com', fullName: 'Marie Durand' },
    },
    ...over,
  };
};

const proposal = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  proposedByRole: 'chef',
  fromStartsAt: booking().startsAt,
  toStartsAt: hoursAhead(8 * 24),
  status: 'pending',
  kind: 'standard',
  reason: 'health',
  reasonNote: null,
  expiresAt: hoursAhead(40),
  decidedAt: null,
  createdAt: hoursAhead(-1),
  ...over,
});

const p2 = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(code, { code, clientVersion: 'test' });

describe('BookingReschedulesService', () => {
  let prisma: Record<string, Record<string, jest.Mock>> & { $transaction: jest.Mock };
  let availability: { assertNoOtherBooking: jest.Mock };
  let mailer: { rescheduleProposed: jest.Mock; rescheduleAnswered: jest.Mock };
  let notifications: { notify: jest.Mock };
  let service: BookingReschedulesService;
  let current: ReturnType<typeof booking>;

  beforeEach(() => {
    current = booking();
    prisma = {
      booking: {
        findFirst: jest.fn(async () => current),
        update: jest.fn().mockResolvedValue({}),
      },
      bookingReschedule: {
        create: jest.fn(async ({ data }) => ({
          id: 'r1',
          status: 'pending',
          decidedAt: null,
          ...data,
        })),
        findFirst: jest.fn().mockResolvedValue(proposal()),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      bookingMeal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn(),
    } as never;
    prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) =>
      work(prisma),
    );
    availability = { assertNoOtherBooking: jest.fn().mockResolvedValue(undefined) };
    mailer = {
      rescheduleProposed: jest.fn().mockResolvedValue(undefined),
      rescheduleAnswered: jest.fn().mockResolvedValue(undefined),
    };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    const users = {
      ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'client-1' }),
      chefIdentity: jest
        .fn()
        .mockResolvedValue({ userId: 'chef-user', chefProfileId: 'chef-1' }),
    };
    service = new BookingReschedulesService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      availability as unknown as AvailabilityService,
      mailer as unknown as BookingsMailer,
      notifications as unknown as NotificationsService,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('propose', () => {
    it('lets either side propose, keeps the duration, and asks the other side', async () => {
      const to = hoursAhead(8 * 24);

      const view = await service.propose('client', 'clerk_1', 'b1', {
        startsAt: to,
        reason: 'health',
      });

      expect(prisma.booking.findFirst.mock.calls[0][0].where).toEqual({
        id: 'b1',
        clientId: 'client-1',
      });
      expect(availability.assertNoOtherBooking).toHaveBeenCalledWith(
        'chef-1',
        to,
        new Date(to.getTime() + 3 * HOUR),
        'b1',
      );
      expect(prisma.bookingReschedule.create.mock.calls[0][0].data).toMatchObject({
        bookingId: 'b1',
        proposedByRole: 'client',
        proposedByUserId: 'client-1',
        fromStartsAt: current.startsAt,
        toStartsAt: to,
      });
      expect(view).toMatchObject({ proposedBy: 'client', to, status: 'pending' });
      expect(mailer.rescheduleProposed).toHaveBeenCalledWith(
        expect.objectContaining({
          proposerName: 'Sophie M.',
          recipient: expect.objectContaining({
            email: 'marie@example.com',
            side: 'chef',
          }),
        }),
      );
    });

    it('scopes a batch cooker to their own prestations', async () => {
      await service.propose('chef', 'clerk_2', 'b1', {
        startsAt: hoursAhead(8 * 24),
        reason: 'health',
      });

      expect(prisma.booking.findFirst.mock.calls[0][0].where).toEqual({
        id: 'b1',
        chefProfileId: 'chef-1',
      });
    });

    it('gives 48 h to answer, cut short to 48 h before the start', async () => {
      current = booking({
        startsAt: hoursAhead(60),
        endsAt: hoursAhead(63),
      });

      const view = await service.propose('chef', 'clerk_2', 'b1', {
        startsAt: hoursAhead(100),
        reason: 'health',
      });

      expect(view.expiresAt.getTime()).toBeCloseTo(hoursAhead(12).getTime(), -4);
    });

    it('stops 2 h before the start, and moves only a confirmed prestation', async () => {
      current = booking({ startsAt: hoursAhead(1), endsAt: hoursAhead(4) });
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(100),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_TOO_LATE' } });

      current = booking();
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(47),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_NOT_RESCHEDULABLE' } });

      current = booking({ status: 'pending' });
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(100),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_NOT_RESCHEDULABLE' } });
      expect(prisma.bookingReschedule.create).not.toHaveBeenCalled();
    });

    it('makes a late move inside the 48 h: 12 h to answer, its own bell', async () => {
      current = booking({ startsAt: hoursAhead(30), endsAt: hoursAhead(33) });

      const view = await service.propose('chef', 'clerk_2', 'b1', {
        startsAt: hoursAhead(5 * 24),
        reason: 'health',
      });

      expect(prisma.bookingReschedule.create.mock.calls[0][0].data).toMatchObject({
        kind: 'late',
        reason: 'health',
      });
      expect(view.expiresAt.getTime()).toBeCloseTo(Date.now() + 12 * HOUR, -4);
      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'booking.reschedule_proposed_late',
        { type: 'booking', id: 'b1' },
      );
    });

    it('refuses a second move by the same side, and a date past 30 days', async () => {
      prisma.bookingReschedule.findMany.mockResolvedValue([
        { proposedByRole: 'client', kind: 'standard', fromStartsAt: hoursAhead(5 * 24) },
      ]);
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(8 * 24),
          reason: 'travel',
        }),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_LIMIT_REACHED' } });

      prisma.bookingReschedule.findMany.mockResolvedValue([]);
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(40 * 24),
          reason: 'travel',
        }),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_OUT_OF_WINDOW' } });
    });

    it('keeps the note only for another reason', async () => {
      await service.propose('client', 'clerk_1', 'b1', {
        startsAt: hoursAhead(8 * 24),
        reason: 'other',
        reasonNote: '  Travaux dans la cuisine ',
      });

      expect(prisma.bookingReschedule.create.mock.calls[0][0].data).toMatchObject({
        reason: 'other',
        reasonNote: 'Travaux dans la cuisine',
      });
    });

    it('refuses a time that does not start on the hour', async () => {
      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: new Date(hoursAhead(8 * 24).getTime() + 30 * 60_000),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(availability.assertNoOtherBooking).not.toHaveBeenCalled();
    });

    it('refuses a time the batch cooker has another prestation', async () => {
      availability.assertNoOtherBooking.mockRejectedValue(
        new ConflictException({ code: 'CHEF_ALREADY_BOOKED', message: 'busy' }),
      );

      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(8 * 24),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'CHEF_ALREADY_BOOKED' } });
    });

    it('keeps one open proposal per booking', async () => {
      prisma.bookingReschedule.create.mockRejectedValue(p2('P2002'));

      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(8 * 24),
          reason: 'health',
        }),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_PENDING' } });
    });

    it('lets a lapsed proposal go before making a new one', async () => {
      await service.propose('client', 'clerk_1', 'b1', {
        startsAt: hoursAhead(8 * 24),
        reason: 'health',
      });

      expect(prisma.bookingReschedule.updateMany.mock.calls[0][0]).toMatchObject({
        where: { bookingId: 'b1', status: 'pending' },
        data: { status: 'expired' },
      });
    });

    it('still proposes when the email fails, and logs no name or email', async () => {
      const calls: unknown[][] = [];
      for (const level of ['log', 'error'] as const) {
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => void calls.push(args));
      }
      mailer.rescheduleProposed.mockRejectedValue(new Error('brevo down'));

      await expect(
        service.propose('client', 'clerk_1', 'b1', {
          startsAt: hoursAhead(8 * 24),
          reason: 'health',
        }),
      ).resolves.toMatchObject({ status: 'pending' });
      const written = JSON.stringify(calls);
      for (const value of [
        'Sophie',
        'Marchand',
        'marie@example.com',
        'sophie@example.com',
      ]) {
        expect(written).not.toContain(value);
      }
      expect(written).toContain('reschedule.mail_failed');
    });
  });

  describe('decide', () => {
    it('moves the prestation when the other side confirms, and resets its reminders', async () => {
      const to = proposal().toStartsAt;

      await service.decide('client', 'clerk_1', 'b1', 'accepted');

      expect(availability.assertNoOtherBooking).toHaveBeenCalledWith(
        'chef-1',
        to,
        new Date(to.getTime() + 3 * HOUR),
        'b1',
      );
      const update = prisma.booking.update.mock.calls[0][0];
      expect(update.where).toEqual({
        id: 'b1',
        status: 'confirmed',
        startsAt: current.startsAt,
      });
      expect(Object.keys(update.data).sort()).toEqual(
        [
          'bookingDate',
          'endsAt',
          'startsAt',
          'timeSlot',
          'listReminderChefAt',
          'listReminderClientAt',
          'listFrozenNotifiedAt',
          'groceriesReminderAt',
        ].sort(),
      );
      expect(update.data.startsAt).toEqual(to);
      expect(prisma.bookingMeal.updateMany).toHaveBeenCalledWith({
        where: { bookingId: 'b1', eatBefore: { not: null } },
        data: { eatBefore: null, eatBeforeSetAt: null, eatBeforeSetByUserId: null },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        'booking.reschedule_accepted',
        { type: 'booking', id: 'b1' },
      );
      expect(mailer.rescheduleAnswered).toHaveBeenCalledWith(
        expect.objectContaining({
          accepted: true,
          answererName: 'Sophie M.',
          recipient: expect.objectContaining({ side: 'chef' }),
        }),
      );
    });

    it('keeps a frozen menu frozen after a late move', async () => {
      current = booking({ startsAt: hoursAhead(30), endsAt: hoursAhead(33) });
      prisma.bookingReschedule.findFirst.mockResolvedValue(
        proposal({
          fromStartsAt: current.startsAt,
          toStartsAt: hoursAhead(6 * 24),
          kind: 'late',
          expiresAt: hoursAhead(10),
        }),
      );

      await service.decide('client', 'clerk_1', 'b1', 'accepted');

      const { data } = prisma.booking.update.mock.calls[0][0];
      expect(data.menuFrozenAt).toEqual(hoursAhead(30 - 72));
    });

    it('never lets the proposer confirm their own', async () => {
      await expect(
        service.decide('chef', 'clerk_2', 'b1', 'accepted'),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_OWN_PROPOSAL' } });
    });

    it('lets only the proposer withdraw, without an email', async () => {
      await expect(
        service.decide('client', 'clerk_1', 'b1', 'withdrawn'),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_NOT_YOURS' } });

      await service.decide('chef', 'clerk_2', 'b1', 'withdrawn');
      expect(prisma.bookingReschedule.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'withdrawn' }),
        }),
      );
      expect(mailer.rescheduleAnswered).not.toHaveBeenCalled();
    });

    it('refuses an answer after expiresAt, even before the job ran', async () => {
      prisma.bookingReschedule.findFirst.mockResolvedValue(
        proposal({ expiresAt: new Date(Date.now() - 1000) }),
      );

      await expect(
        service.decide('client', 'clerk_1', 'b1', 'accepted'),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_EXPIRED' } });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('fails with CHANGED_MEANWHILE when the booking moved or changed status meanwhile', async () => {
      prisma.booking.update.mockRejectedValue(p2('P2025'));

      await expect(
        service.decide('client', 'clerk_1', 'b1', 'accepted'),
      ).rejects.toMatchObject({ response: { code: 'CHANGED_MEANWHILE' } });
    });

    it('fails with CHANGED_MEANWHILE when two answers race', async () => {
      prisma.bookingReschedule.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.decide('client', 'clerk_1', 'b1', 'declined'),
      ).rejects.toMatchObject({ response: { code: 'CHANGED_MEANWHILE' } });
    });

    it('404s when no new time waits', async () => {
      prisma.bookingReschedule.findFirst.mockResolvedValue(null);

      await expect(
        service.decide('client', 'clerk_1', 'b1', 'declined'),
      ).rejects.toMatchObject({ response: { code: 'RESCHEDULE_NOT_FOUND' } });
    });
  });

  it('lets unanswered proposals lapse and tells both sides', async () => {
    const now = new Date('2030-03-10T12:00:00Z');
    prisma.bookingReschedule.findMany.mockResolvedValue([
      {
        id: 'r1',
        booking: { id: 'b1', clientId: 'client-1', chefProfile: { userId: 'chef-user' } },
      },
    ]);

    await expect(service.expireDue(now)).resolves.toBe(1);
    expect(prisma.bookingReschedule.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', status: 'pending' },
      data: { status: 'expired', decidedAt: now },
    });
    expect(notifications.notify).toHaveBeenCalledTimes(2);
  });
});
