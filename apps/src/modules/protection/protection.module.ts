import { Module } from '@nestjs/common';

import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AttackWatch } from './attack-watch.service';
import { ProtectionController } from './protection.controller';
import { ProtectionService } from './protection.service';

/** Attack mode, blocked accounts, and the alerts that say when to use them. */
@Module({
  imports: [UsersModule, NotificationsModule],
  controllers: [ProtectionController],
  providers: [ProtectionService, AttackWatch],
})
export class ProtectionModule {}
