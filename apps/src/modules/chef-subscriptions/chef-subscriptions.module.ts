import { Module } from '@nestjs/common';

import { ChefOnboardingModule } from '../chef-onboarding/chef-onboarding.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AdminSubscriptionInvoicesController } from './admin-subscription-invoices.controller';
import { ChefStatementsController } from './chef-statements.controller';
import { ChefSubscriptionsController } from './chef-subscriptions.controller';
import { ChefSubscriptionsCron } from './chef-subscriptions.cron';
import { ChefSubscriptionsService } from './chef-subscriptions.service';
import { MonthlyStatementsService } from './monthly-statements.service';
import { SubscriptionBillingService } from './subscription-billing.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

/** The batch cookers' subscriptions: Pilote, Atelier, Master, the pause, the papers. */
@Module({
  imports: [ChefOnboardingModule, NotificationsModule, UsersModule],
  controllers: [
    ChefSubscriptionsController,
    ChefStatementsController,
    AdminSubscriptionInvoicesController,
  ],
  providers: [
    ChefSubscriptionsService,
    SubscriptionBillingService,
    SubscriptionInvoicesService,
    MonthlyStatementsService,
    ChefSubscriptionsCron,
  ],
  exports: [SubscriptionBillingService],
})
export class ChefSubscriptionsModule {}
