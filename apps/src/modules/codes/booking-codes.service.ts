import { Injectable, Logger } from '@nestjs/common';

import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { CodesService, type CodesDb, type ReductionContext } from './codes.service';
import { GiftCardLedgerService } from './gift-card-ledger.service';

export interface BookingCodesInput {
  promoCode?: string | null;
  /** The client took the reduction waiting for them off this booking. */
  skipWaiting?: boolean;
  useGiftCard?: boolean;
}

/**
 * What the booking flows call: codes and gift cards follow the life of a prestation
 * (booked, repriced, cancelled) without those flows knowing how they work.
 */
@Injectable()
export class BookingCodesService {
  private readonly logger = new Logger(BookingCodesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodesService,
    private readonly giftCards: GiftCardLedgerService,
  ) {}

  /** Before the booking is written: a wrong code is refused, and counted. */
  async check(context: ReductionContext, code: string | undefined): Promise<void> {
    if (code) await this.codes.check(context, code);
  }

  /** In the transaction that creates the booking, once its price is written. */
  async onCreated(tx: CodesDb, bookingId: string, input: BookingCodesInput | null) {
    // Only a client uses their codes: a batch cooker's or an admin's booking has none.
    if (input) {
      await this.codes.redeem(tx, bookingId, input.promoCode, input);
      if (input.useGiftCard) await this.giftCards.reserve(tx, bookingId);
    }
    await this.codes.applyChefRelief(tx, bookingId);
  }

  /** `fixed`: an admin typed the total, the reduction is left as it is. */
  async onRepriced(tx: CodesDb, bookingId: string, options: { fixed?: boolean } = {}) {
    if (!options.fixed) await this.codes.reprice(tx, bookingId);
    await this.giftCards.reprice(tx, bookingId);
  }

  /**
   * The booking is cancelled: codes and balance go back. Never fails the cancellation;
   * the job takes what is left.
   */
  async onCancelled(bookingId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.codes.release(tx, bookingId);
        await this.giftCards.shrink(tx, bookingId, 0);
      });
    } catch (error) {
      this.logger.error({ event: 'codes.release_failed', bookingId }, stackOf(error));
    }
  }

  /** Cancelled by a job, an expiry, a refusal: every way out ends here. */
  releaseCancelled(): Promise<number> {
    return eachDue(
      ({ after, take }) =>
        this.prisma.booking.findMany({
          where: {
            id: after,
            status: 'cancelled',
            OR: [
              { discounts: { some: { releasedAt: null } } },
              { payments: { some: { method: 'carte_cadeau', status: 'pending' } } },
            ],
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take,
        }),
      async ({ id }) => {
        await this.onCancelled(id);
        return true;
      },
      () => undefined,
    );
  }
}
