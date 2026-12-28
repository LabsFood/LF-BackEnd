import { jobFailed } from '../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { commissionForPayment } from '../payments/commission-policy';
import { COVERING_PAYMENT, settlePayment } from '../payments/payment-settlement';
import { ChefPayoutsService } from '../payments/payouts/chef-payouts.service';
import { withheldCommission } from '../payments/payouts/net-price';
import { discountShare } from './domain/codes.rules';
import { GiftCardLedgerService } from './gift-card-ledger.service';

/** The session took place, or is being argued about once it did. */
const TOOK_PLACE = {
  notIn: ['pending', 'cancelled', 'disputed'],
} satisfies Prisma.EnumBookingStatusFilter;

/**
 * What happens once a session is over: the gift card set aside becomes a payment, the
 * batch cooker is paid their share of it from the platform's balance, and a referral
 * whose first session is paid gives its reduction to the one who brought them.
 */
@Injectable()
export class CodesSettlementService {
  private readonly logger = new Logger(CodesSettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly ledger: GiftCardLedgerService,
    private readonly payouts: ChefPayoutsService,
    private readonly notifications: NotificationsService,
  ) {}

  async settleGiftCards(now = new Date()): Promise<number> {
    return eachDue(
      ({ after, take }) =>
        this.prisma.payment.findMany({
          where: {
            id: after,
            method: 'carte_cadeau',
            status: 'pending',
            booking: { endsAt: { lte: now }, status: TOOK_PLACE },
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take,
        }),
      async ({ id }) => {
        if (!(await this.settleOne(id, now))) return false;
        await this.payouts.payCardNow(id);
        return true;
      },
      (error, { id }) => {
        jobFailed(error);
        this.logger.error(
          { event: 'gift_card.settle_failed', paymentId: id },
          stackOf(error),
        );
      },
    );
  }

  private settleOne(paymentId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { bookingId: true },
      });
      // One settlement of a booking at a time.
      await tx.$queryRaw`SELECT 1 FROM "bookings" WHERE "id" = ${row.bookingId}::uuid FOR UPDATE`;
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: row.bookingId },
        select: {
          id: true,
          chefProfileId: true,
          amountTtc: true,
          priceCents: true,
          discountCents: true,
          commissionBps: true,
          commissionReliefBps: true,
        },
      });
      const paid = await tx.payment.aggregate({
        where: { bookingId: booking.id, purpose: 'service', ...COVERING_PAYMENT },
        _sum: { amountTtc: true },
      });
      // Paid otherwise meanwhile: the card gives back what is no longer owed.
      const owed = (booking.amountTtc ?? booking.priceCents) - (paid._sum.amountTtc ?? 0);
      await this.ledger.shrink(tx, booking.id, Math.max(0, owed), now);

      const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      if (payment.status !== 'pending') return false;
      const commission = await commissionForPayment(tx, booking, payment.amountTtc, {
        rateBps: this.config.get<number>('payments.commissionRateBps', 1500),
        vatRateBps: this.config.get<number>('payments.commissionVatRateBps', 2000),
      });
      await tx.commission.create({
        data: {
          paymentId,
          chefProfileId: booking.chefProfileId,
          ...withheldCommission(
            payment.amountTtc,
            commission.rateBps,
            discountShare(booking, payment.amountTtc),
          ),
          status: 'pending',
        },
      });
      await settlePayment(tx, payment, { paidAt: now });
      return true;
    });
  }

  async settleReferrals(now = new Date()): Promise<number> {
    return eachDue(
      ({ after, take }) =>
        this.prisma.referral.findMany({
          where: {
            id: after,
            status: 'pending',
            booking: { endsAt: { lte: now }, status: TOOK_PLACE },
          },
          include: {
            sponsor: { select: { deletedAt: true } },
            booking: {
              select: {
                amountTtc: true,
                priceCents: true,
                payments: {
                  where: {
                    purpose: 'service',
                    status: { in: ['succeeded', 'partially_refunded'] },
                  },
                  select: { amountTtc: true },
                },
              },
            },
          },
          orderBy: { id: 'asc' },
          take,
        }),
      async ({ booking, sponsor, ...referral }) => {
        const paid = booking!.payments.reduce((sum, p) => sum + p.amountTtc, 0);
        if (paid < (booking!.amountTtc ?? booking!.priceCents)) return false;
        const rewarded = !sponsor.deletedAt && referral.sponsorBps > 0;
        const chef = referral.sponsorRole === 'chef';
        return this.prisma.$transaction(async (tx) => {
          const moved = await tx.referral.updateMany({
            where: { id: referral.id, status: 'pending' },
            data: { status: 'settled', settledAt: now },
          });
          if (moved.count !== 1) return false;
          if (!rewarded) return true;
          await tx.codeGrant.create({
            data: {
              userId: referral.sponsorUserId,
              side: chef ? 'chef' : 'client',
              source: 'referral_sponsor',
              kind: chef ? 'commission' : 'percent',
              value: referral.sponsorBps,
              referralId: referral.id,
            },
          });
          await this.notifications.notify(
            referral.sponsorUserId,
            chef ? 'referral.rewarded_chef' : 'referral.rewarded',
            { type: 'referral', id: referral.id },
            tx,
          );
          return true;
        });
      },
      (error, { id }) => {
        jobFailed(error);
        this.logger.error(
          { event: 'referral.settle_failed', referralId: id },
          stackOf(error),
        );
      },
    );
  }
}
