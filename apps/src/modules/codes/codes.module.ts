import { Module } from '@nestjs/common';

import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { ServiceOffersModule } from '../service-offers/service-offers.module';
import { UsersModule } from '../users/users.module';
import { AdminCodesController } from './admin-codes.controller';
import { AdminCodesService } from './admin-codes.service';
import { ClientCodesService } from './client-codes.service';
import { CodesCoreModule } from './codes-core.module';
import { CodesSettlementService } from './codes-settlement.service';
import {
  GiftCardsController,
  MyCodesController,
  OfferedCodesController,
} from './codes.controller';
import { CodesCron } from './codes.cron';
import { GiftCardSalesService } from './gift-card-sales.service';
import { MyCodesService } from './my-codes.service';
import { PromoCodesService } from './promo-codes.service';

/** Promo codes, referral and gift cards: the screens, the sale, the clock. */
@Module({
  imports: [
    CodesCoreModule,
    NotificationsModule,
    PaymentsModule,
    PlatformSettingsModule,
    ServiceOffersModule,
    UsersModule,
  ],
  controllers: [
    OfferedCodesController,
    GiftCardsController,
    MyCodesController,
    AdminCodesController,
  ],
  providers: [
    AdminCodesService,
    ClientCodesService,
    CodesCron,
    CodesSettlementService,
    GiftCardSalesService,
    MyCodesService,
    PromoCodesService,
  ],
  exports: [GiftCardSalesService],
})
export class CodesModule {}
