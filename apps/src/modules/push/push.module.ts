import { Global, Module } from '@nestjs/common';

import { UsersModule } from '../users/users.module';
import { BellPushCron } from './bell-push.cron';
import { BookingPushCron } from './booking-push.cron';
import { PushController } from './push.controller';
import { PushService } from './push.service';

/** Notifications on the phone. Global: whoever has something to tell sends it from here. */
@Global()
@Module({
  imports: [UsersModule],
  controllers: [PushController],
  providers: [PushService, BookingPushCron, BellPushCron],
  exports: [PushService],
})
export class PushModule {}
