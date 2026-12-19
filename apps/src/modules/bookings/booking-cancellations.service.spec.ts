import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CancellationFeesService } from '../payments/cancellation-fees.service';
import type { UsersService } from '../users/users.service';
import { BookingCancellationsService } from './booking-cancellations.service';

describe('BookingCancellationsService, a fee held for a proof (art. 16.5)', () => {
  const now = new Date('2027-01-20T10:00:00.000Z');
  let charges: { findMany: jest.Mock; updateMany: jest.Mock };
  let fees: { chargeSavedCard: jest.Mock };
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
    };
    fees = { chargeSavedCard: jest.fn().mockResolvedValue('charged') };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    service = new BookingCancellationsService(
      { bookingCancellationCharge: charges } as unknown as PrismaService,
      {} as UsersService,
      fees as unknown as CancellationFeesService,
      notifications as unknown as NotificationsService,
      { record: jest.fn() } as unknown as AuditService,
    );
  });

  it('charges the saved card once the 5 days are over', async () => {
    await expect(service.chargeHeld(now)).resolves.toBe(1);

    expect(charges.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'due', holdUntil: { lte: now } },
      }),
    );
    expect(charges.updateMany).toHaveBeenCalledWith({
      where: { id: 'charge-1', status: 'due', holdUntil: { lte: now } },
      data: { holdUntil: null },
    });
    expect(fees.chargeSavedCard).toHaveBeenCalledWith('charge-1');
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('leaves a fee another run already claimed, or the team waived', async () => {
    charges.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.chargeHeld(now)).resolves.toBe(0);

    expect(fees.chargeSavedCard).not.toHaveBeenCalled();
  });

  it('tells the client when the card is refused', async () => {
    fees.chargeSavedCard.mockResolvedValue('failed');

    await service.chargeHeld(now);

    expect(notifications.notify).toHaveBeenCalledWith(
      'client-1',
      'booking.cancellation_fee_due',
      { type: 'booking', id: 'booking-1' },
    );
  });
});
