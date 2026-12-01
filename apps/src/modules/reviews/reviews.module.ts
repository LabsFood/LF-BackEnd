import { Module } from '@nestjs/common';

import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import {
  AdminReviewsController,
  MeBookingReviewController,
  MeReviewsController,
  PublicReviewsController,
} from './reviews.controller';
import { ReviewsCron } from './reviews.cron';
import { ReviewsMailer } from './reviews.mailer';
import { ReviewsService } from './reviews.service';

/** Avis clients (FLOW-06, CGU art. 9). Exports the summaries for the vitrine cards. */
@Module({
  imports: [UsersModule, NotificationsModule],
  controllers: [
    MeBookingReviewController,
    MeReviewsController,
    PublicReviewsController,
    AdminReviewsController,
  ],
  providers: [ReviewsService, ReviewsMailer, ReviewsCron],
  exports: [ReviewsService],
})
export class ReviewsModule {}
