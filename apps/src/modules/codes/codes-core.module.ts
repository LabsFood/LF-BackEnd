import { Module } from '@nestjs/common';

import { BookingCodesService } from './booking-codes.service';
import { CodeAttemptsService } from './code-attempts.service';
import { CodesService } from './codes.service';
import { GiftCardLedgerService } from './gift-card-ledger.service';

/**
 * The codes themselves, without a route: bookings, custom requests and candidatures use
 * them, so this imports none of their modules. The screens' side is `CodesModule`.
 */
@Module({
  providers: [
    CodeAttemptsService,
    CodesService,
    GiftCardLedgerService,
    BookingCodesService,
  ],
  exports: [
    CodeAttemptsService,
    CodesService,
    GiftCardLedgerService,
    BookingCodesService,
  ],
})
export class CodesCoreModule {}
