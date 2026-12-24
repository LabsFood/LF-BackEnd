import { Module } from '@nestjs/common';

import { UsersModule } from '../users/users.module';
import { BookingPushCron } from './booking-push.cron';
import { PushController } from './push.controller';
import { PushService } from './push.service';

/** Notifications on the phone. Exported for whoever has something to tell. */
@Module({
  imports: [UsersModule],
  controllers: [PushController],
  providers: [PushService, BookingPushCron],
  exports: [PushService],
})
export class PushModule {}
