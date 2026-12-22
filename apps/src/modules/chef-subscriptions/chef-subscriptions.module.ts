import { Module } from '@nestjs/common';

import { ChefOnboardingModule } from '../chef-onboarding/chef-onboarding.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChefSubscriptionsController } from './chef-subscriptions.controller';
import { ChefSubscriptionsCron } from './chef-subscriptions.cron';
import { ChefSubscriptionsService } from './chef-subscriptions.service';
import { SubscriptionBillingService } from './subscription-billing.service';

/** The batch cookers' subscriptions: Pilote, Atelier, Master, and the pause. */
@Module({
  imports: [ChefOnboardingModule, NotificationsModule],
  controllers: [ChefSubscriptionsController],
  providers: [
    ChefSubscriptionsService,
    SubscriptionBillingService,
    ChefSubscriptionsCron,
  ],
  exports: [SubscriptionBillingService],
})
export class ChefSubscriptionsModule {}
