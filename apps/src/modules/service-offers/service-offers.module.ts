import { Module } from '@nestjs/common';

import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import {
  AdminServiceOffersController,
  PublicServiceOffersController,
  ServiceOffersController,
} from './service-offers.controller';
import { ServiceOffersService } from './service-offers.service';

/** a batch cooker's own service offers (length and price of a visit). */
@Module({
  imports: [UsersModule, NotificationsModule],
  controllers: [
    ServiceOffersController,
    PublicServiceOffersController,
    AdminServiceOffersController,
  ],
  providers: [ServiceOffersService],
  exports: [ServiceOffersService],
})
export class ServiceOffersModule {}
