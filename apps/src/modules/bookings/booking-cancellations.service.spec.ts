import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CancellationFeesService } from '../payments/cancellation-fees.service';
import type { UsersService } from '../users/users.service';
import { BookingCancellationsService } from './booking-cancellations.service';

describe('BookingCancellationsService, a fee held for a proof (art. 16.5)', () => {
  const now = new Date('2027-01-20T10:00:00.000Z');
  let charges: {
    findMany: jest.Mock;
    updateMany: jest.Mock;
    findUniqueOrThrow: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
  };
  let fees: Record<'chargeSavedCard' | 'recover' | 'closeOpenPages', jest.Mock>;
  let team: { send: jest.Mock };
  let notifications: { notify: jest.Mock };
  let service: BookingCancellationsService;

  beforeEach(() => {
    charges = {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'charge-1', booking: { id: 'booking-1', clientId: 'client-1' } },
        ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    };
    fees = {
      chargeSavedCard: jest.fn().mockResolvedValue('charged'),
      recover: jest.fn().mockResolvedValue([]),
      closeOpenPages: jest.fn().mockResolvedValue('paid'),
    };
    team = { send: jest.fn() };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    service = new BookingCancellationsService(
      { bookingCancellationCharge: charges } as unknown as PrismaService,
      {
        ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin' }),
      } as unknown as UsersService,
      fees as unknown as CancellationFeesService,
      notifications as unknown as NotificationsService,
      { record: jest.fn() } as unknown as AuditService,
      team as never,
    );
  });

  it('does not waive a fee whose page was just paid', async () => {
    charges.findUnique.mockResolvedValue({ id: 'c', status: 'due', bookingId: 'b1' });
    await expect(service.waive('clerk', 'c', 'Force majeure')).rejects.toMatchObject({
      response: { code: 'CANCELLATION_CHARGE_PROCESSING' },
    });
    expect(fees.closeOpenPages).toHaveBeenCalledWith('b1');
    expect(charges.update).not.toHaveBeenCalled();
  });

  it('charges the saved card once the 5 days are over', async () => {
    await expect(service.chargeHeld(now)).resolves.toBe(1);

    expect(charges.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'due', holdUntil: { lte: now } },
      }),
    );
    expect(charges.updateMany).toHaveBeenCalledWith({
      where: { id: 'charge-1', holdUntil: { not: null } },
      data: { holdUntil: null },
    });
    expect(fees.chargeSavedCard).toHaveBeenCalledWith('charge-1');
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('leaves a fee another run already claimed, or the team waived', async () => {
    fees.chargeSavedCard.mockResolvedValue('busy');

    await service.chargeHeld(now);

    expect(charges.updateMany).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('tells the client when the card is refused', async () => {
    fees.chargeSavedCard.mockResolvedValue('refused');

    await service.chargeHeld(now);

    expect(notifications.notify).toHaveBeenCalledWith(
      'client-1',
      'booking.cancellation_fee_due',
      { type: 'booking', id: 'booking-1' },
    );
  });

  it('says nothing while Stripe has not answered, tells once it is known', async () => {
    fees.chargeSavedCard.mockResolvedValue('unanswered');
    await service.chargeHeld(now);
    expect(notifications.notify).not.toHaveBeenCalled();

    charges.findMany.mockResolvedValue([]);
    fees.recover.mockResolvedValue(['charge-1']);
    charges.findUniqueOrThrow.mockResolvedValue({
      booking: { id: 'booking-1', clientId: 'client-1' },
    });
    await service.chargeHeld(now);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it('tells the team at once, with the deadline, when a serious reason is given', async () => {
    charges.findUniqueOrThrow.mockResolvedValue({
      amountTtcCents: 4200,
      shareBps: 5000,
      holdUntil: new Date('2027-01-25T10:00:00.000Z'),
      booking: { id: 'booking-1', clientId: 'client-1', reference: 'LF-1' },
    });
    await service.afterCancel('charge-1');
    expect(team.send).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/reservations/booking-1',
        message: expect.stringContaining('25 janvier 2027'),
      }),
    );
    expect(fees.chargeSavedCard).not.toHaveBeenCalled();
  });
});
