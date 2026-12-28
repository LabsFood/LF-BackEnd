import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../../common/audit/audit.service';
import type { GeoService } from '../../../integrations/geo.service';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { AvailabilityService } from '../../calendar/availability.service';
import type { BookingCodesService } from '../../codes/booking-codes.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { ShoppingListsService } from '../../shopping-lists/shopping-lists.service';
import type { UsersService } from '../../users/users.service';
import { BookingAccessService } from '../booking-access.service';
import type { BookingAlertsService } from '../booking-alerts.service';
import type { BookingCancellationsService } from '../booking-cancellations.service';
import { BookingChangesService } from '../booking-changes.service';
import { BookingCreationService } from '../booking-creation.service';
import { BookingHoldsService } from '../booking-holds.service';
import { BookingMenuService } from '../booking-menu.service';
import { BookingProposalsService } from '../booking-proposals.service';
import type { BookingsMailer } from '../bookings.mailer';
import { BookingsService } from '../bookings.service';

/** The booking services wired as Nest does, on the doubles a test gives. */
export function bookingsServices(
  prisma: PrismaService,
  users: UsersService,
  lists: ShoppingListsService,
  availability: AvailabilityService,
  audit: AuditService,
  mailer: BookingsMailer,
  config: ConfigService,
  geo: GeoService,
  notifications: NotificationsService,
  alerts: BookingAlertsService,
  cancellations: BookingCancellationsService,
  codes: BookingCodesService,
) {
  const access = new BookingAccessService(prisma, users, audit, config);
  const menu = new BookingMenuService(
    prisma,
    lists,
    audit,
    notifications,
    alerts,
    access,
  );
  const creation = new BookingCreationService(
    prisma,
    lists,
    availability,
    audit,
    config,
    geo,
    notifications,
    codes,
    access,
    menu,
  );
  const changes = new BookingChangesService(
    prisma,
    lists,
    availability,
    audit,
    geo,
    notifications,
    alerts,
    cancellations,
    codes,
    access,
    menu,
  );
  const proposals = new BookingProposalsService(prisma, audit, notifications, access);
  return {
    bookings: new BookingsService(prisma, access, creation, changes, menu, proposals),
    holds: new BookingHoldsService(prisma, audit, mailer, changes, proposals),
    proposals,
  };
}
