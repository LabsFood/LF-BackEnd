import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module';
import { AllergiesModule } from '../allergies/allergies.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AssistantReader } from './assistant/assistant-reader.service';
import { MenuAssistantController } from './assistant/menu-assistant.controller';
import { MenuAssistantService } from './assistant/menu-assistant.service';
import { MealPlansController } from './meal-plans.controller';
import { MealPlansService } from './meal-plans.service';
import { PreparedMenuCron } from './memory/prepared-menu.cron';
import { TasteMemoryController } from './memory/taste-memory.controller';
import { TasteMemoryService } from './memory/taste-memory.service';
import { TasteReader } from './memory/taste-reader.service';

/** « Votre menu de la semaine »: the draft a client prepares, then books. */
@Module({
  imports: [UsersModule, AiModule, AllergiesModule, NotificationsModule],
  controllers: [MealPlansController, MenuAssistantController, TasteMemoryController],
  providers: [
    MealPlansService,
    MenuAssistantService,
    AssistantReader,
    TasteReader,
    TasteMemoryService,
    PreparedMenuCron,
  ],
  exports: [MealPlansService, TasteMemoryService],
})
export class MealPlansModule {}
