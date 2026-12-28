import { Module } from '@nestjs/common';

import { BookingsModule } from '../bookings/bookings.module';
import { ChefOnboardingModule } from '../chef-onboarding/chef-onboarding.module';
import { CodesCoreModule } from '../codes/codes-core.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import {
  AdminGroceriesController,
  BrevoWebhookController,
  GroceriesController,
} from './groceries.controller';
import { GroceriesCron } from './groceries.cron';
import { GroceriesAccessService } from './groceries-access.service';
import { GroceryCardService } from './grocery-card.service';
import { GroceryHoldsService } from './grocery-holds.service';
import { GroceryNoticeService } from './grocery-notice.service';
import { GroceryReceiptsService } from './grocery-receipts.service';
import { GrocerySettlementService } from './grocery-settlement.service';
import { GroceryDisputesService } from './grocery-disputes.service';
import { GroceriesStripe } from './groceries-stripe';

/**
 * Recettes lot 6: the groceries paid apart by card, under the débours mandate. The
 * Stripe webhooks reach it through `StripeWebhooksModule`, which imports it.
 */
@Module({
  imports: [
    UsersModule,
    NotificationsModule,
    BookingsModule,
    ChefOnboardingModule,
    CodesCoreModule,
  ],
  controllers: [GroceriesController, AdminGroceriesController, BrevoWebhookController],
  providers: [
    GroceriesAccessService,
    GroceryCardService,
    GroceryHoldsService,
    GroceryNoticeService,
    GroceryReceiptsService,
    GrocerySettlementService,
    GroceryDisputesService,
    GroceriesStripe,
    GroceriesCron,
  ],
  exports: [GroceryCardService, GroceryHoldsService, GroceryDisputesService],
})
export class GroceriesModule {}
