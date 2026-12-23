import { Module } from '@nestjs/common';

import { MealPlansModule } from '../meal-plans/meal-plans.module';
import { UsersModule } from '../users/users.module';
import { FridgeService } from './fridge.service';
import { HouseholdController } from './household.controller';
import { HouseholdStatsService } from './household-stats.service';
import { MemosService } from './memos.service';

@Module({
  imports: [UsersModule, MealPlansModule],
  controllers: [HouseholdController],
  providers: [FridgeService, HouseholdStatsService, MemosService],
})
export class HouseholdModule {}
