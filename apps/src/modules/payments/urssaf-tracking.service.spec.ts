import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import type { BookingPaymentsService } from './booking-payments.service';
import { UrssafGateway } from './urssaf.gateway';
import type { UrssafRegistrationService } from './urssaf-registration.service';
import { UrssafTrackingService } from './urssaf-tracking.service';

function setup(mode: string) {
  const config = { get: () => mode } as unknown as ConfigService;
  const registration = { refreshPending: jest.fn().mockResolvedValue({ active: 1 }) };
  const bookingPayments = {
    refreshUrssafPayments: jest.fn().mockResolvedValue({ in_progress: 2 }),
  };
  const audit = { record: jest.fn() };
  const users = {
    ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin-1' }),
  };
  const service = new UrssafTrackingService(
    {} as PrismaService,
    new UrssafGateway(config),
    registration as unknown as UrssafRegistrationService,
    bookingPayments as unknown as BookingPaymentsService,
    config,
    audit as unknown as AuditService,
    users as unknown as UsersService,
  );
  return { service, registration, bookingPayments, audit };
}

describe('UrssafTrackingService.refresh', () => {
  it('runs both jobs now and audits who asked', async () => {
    const { service, registration, bookingPayments, audit } = setup('sandbox');
    await expect(service.refresh('user_clerk')).resolves.toEqual({
      links: { active: 1 },
      requests: { in_progress: 2 },
    });
    expect(registration.refreshPending).toHaveBeenCalled();
    expect(bookingPayments.refreshUrssafPayments).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'urssaf.refresh_requested',
        actorUserId: 'admin-1',
      }),
    );
  });

  it('refuses when this server does not call the API', async () => {
    const { service, registration } = setup('simulated');
    await expect(service.refresh('user_clerk')).rejects.toMatchObject({
      response: { code: 'URSSAF_API_OFF' },
    });
    expect(registration.refreshPending).not.toHaveBeenCalled();
  });
});
