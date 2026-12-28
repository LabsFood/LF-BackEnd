import { Module } from '@nestjs/common';

import { CalendarModule } from '../calendar/calendar.module';
import { CodesCoreModule } from '../codes/codes-core.module';
import { MessagingModule } from '../messaging/messaging.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { ShoppingListsModule } from '../shopping-lists/shopping-lists.module';
import { UsersModule } from '../users/users.module';
import { AdminBookingsController } from './admin-bookings.controller';
import {
  AdminCancellationChargesController,
  AdminCancellationTermsController,
  MeCancellationController,
} from './cancellation-charges.controller';
import { BookingCancellationsService } from './booking-cancellations.service';
import { BookingAlertsService } from './booking-alerts.service';
import { BookingDocumentsService } from './booking-documents.service';
import { BookingIssuesService } from './booking-issues.service';
import { BookingPhotosService } from './booking-photos.service';
import { BookingRequestsService } from './booking-requests.service';
import { BookingReschedulesService } from './booking-reschedules.service';
import { BookingWithdrawalsService } from './booking-withdrawals.service';
import { BookingsMailer } from './bookings.mailer';
import { BookingsService } from './bookings.service';
import { BookingAccessService } from './booking-access.service';
import { BookingCreationService } from './booking-creation.service';
import { BookingChangesService } from './booking-changes.service';
import { BookingMenuService } from './booking-menu.service';
import { BookingProposalsService } from './booking-proposals.service';
import { BookingHoldsService } from './booking-holds.service';
import { ChefBookingsController } from './chef-bookings.controller';
import { MeBookingsController } from './me-bookings.controller';
import { BookingSeriesService } from './series/booking-series.service';
import { MeBookingSeriesController } from './series/me-booking-series.controller';
import { SeriesNotifier } from './series/series-notifier.service';
import { SeriesCron } from './series/series.cron';
import {
  AdminBookingSeriesController,
  ChefBookingSeriesController,
} from './series/team-booking-series.controller';

/** Bookings by audience: `/me/bookings`, `/chef/bookings`, `/admin/bookings`. */
@Module({
  // PaymentsModule never imports this one: the charge after the session (CGV 7.3) uses
  // its card and URSSAF payments.
  imports: [
    UsersModule,
    ShoppingListsModule,
    CalendarModule,
    NotificationsModule,
    PaymentsModule,
    MessagingModule,
    CodesCoreModule,
  ],
  controllers: [
    MeBookingsController,
    ChefBookingsController,
    AdminBookingsController,
    MeCancellationController,
    AdminCancellationChargesController,
    AdminCancellationTermsController,
    MeBookingSeriesController,
    ChefBookingSeriesController,
    AdminBookingSeriesController,
  ],
  providers: [
    BookingsService,
    BookingAccessService,
    BookingCreationService,
    BookingChangesService,
    BookingMenuService,
    BookingProposalsService,
    BookingHoldsService,
    BookingDocumentsService,
    BookingPhotosService,
    BookingReschedulesService,
    BookingWithdrawalsService,
    BookingRequestsService,
    BookingsMailer,
    BookingAlertsService,
    BookingIssuesService,
    BookingCancellationsService,
    BookingSeriesService,
    SeriesNotifier,
    SeriesCron,
  ],
  // Recettes lot 6: the grocery flow keeps the SHA-256 of the mandate PDF as proof.
  // The critical alerts (MajorD 06/12): the grocery flow sends them too.
  exports: [BookingDocumentsService, BookingRequestsService, BookingAlertsService],
})
export class BookingsModule {}
