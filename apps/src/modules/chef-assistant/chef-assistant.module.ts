import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module';
import { MessagingModule } from '../messaging/messaging.module';
import { QuotesModule } from '../quotes/quotes.module';
import { ShoppingListsModule } from '../shopping-lists/shopping-lists.module';
import { UsersModule } from '../users/users.module';
import { ChefAssistantController } from './chef-assistant.controller';
import { ChefReader } from './chef-reader.service';
import { DraftsService } from './drafts.service';
import { InsightsService } from './insights.service';
import { SessionPlanService } from './session-plan.service';
import { TodayService } from './today.service';

/** Artemis on the batch cooker's side: it prepares, they decide. */
@Module({
  imports: [UsersModule, AiModule, ShoppingListsModule, MessagingModule, QuotesModule],
  controllers: [ChefAssistantController],
  providers: [
    ChefReader,
    TodayService,
    SessionPlanService,
    DraftsService,
    InsightsService,
  ],
})
export class ChefAssistantModule {}
