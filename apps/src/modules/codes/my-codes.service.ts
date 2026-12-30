import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { parisMonthOf, parisToday } from '../../common/paris-time';
import type { User } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { shortName } from '../messaging/domain/messaging.rules';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import { ServiceOffersService } from '../service-offers/service-offers.service';
import { UsersService } from '../users/users.service';
import { CodeAttemptsService } from './code-attempts.service';
import { CodesService } from './codes.service';
import { codesOnline } from './domain/codes-online';
import { rateOn, referralRatesInForce } from './domain/referral-rates';
import type { CheckoutPriceDto } from './dto/codes.dto';
import { GiftCardLedgerService } from './gift-card-ledger.service';

/** Lists on a card show five rows at most (rule of 08/12). */
const ROWS = 5;

/** What a client or a batch cooker reads about their own codes and gift cards. */
@Injectable()
export class MyCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly users: UsersService,
    private readonly offers: ServiceOffersService,
    private readonly codes: CodesService,
    private readonly ledger: GiftCardLedgerService,
    private readonly attempts: CodeAttemptsService,
  ) {}

  /** `POST /me/checkout/price`: the recap of the booking, line by line. */
  async price(clerkUserId: string, dto: CheckoutPriceDto) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const {
      serviceOfferId,
      promoCode,
      skipReduction,
      useGiftCard,
      addressCity,
      ...query
    } = dto;
    const { rules, coveredPortions, ...price } = await this.offers.price(
      serviceOfferId,
      query,
    );
    const { chefProfileId } = await this.prisma.serviceOffer.findUniqueOrThrow({
      where: { id: serviceOfferId },
      select: { chefProfileId: true },
    });
    const gross = price.amountTtc;
    const reduction = await this.codes.check(
      {
        clientId: user.id,
        chefProfileId,
        addressCity: addressCity ?? null,
        grossTtcCents: gross,
      },
      promoCode,
      { skipWaiting: skipReduction },
    );
    const totalTtcCents = gross - (reduction?.amountCents ?? 0);
    const vatRateBps = saleVatRateBps(this.config);
    const totalHtCents = htOf(totalTtcCents, vatRateBps);
    const giftCards = useGiftCard
      ? await this.ledger.preview(user.id, totalTtcCents)
      : [];
    const giftCents = giftCards.reduce((sum, card) => sum + card.usedCents, 0);
    const toPayCents = totalTtcCents - giftCents;
    return {
      ...price,
      coveredPortions,
      rules,
      grossTtcCents: gross,
      /** `code` null: a reduction the client earned, nothing was typed. */
      reduction: reduction && {
        source: reduction.source,
        code: reduction.code,
        kind: reduction.kind,
        value: reduction.value,
        amountCents: reduction.amountCents,
      },
      totalTtcCents,
      totalHtCents,
      vatRateBps,
      vatCents: totalTtcCents - totalHtCents,
      giftCards: giftCards.map(({ last4, usedCents, balanceAfterCents }) => ({
        last4,
        usedCents,
        balanceAfterCents,
      })),
      giftCents,
      /** Due by card, CESU or immediate advance; the credit is on this part only. */
      toPayCents,
      taxCreditCents: toPayCents - afterTaxCredit(toPayCents),
    };
  }

  /** `GET /codes/online`: what the screens show, without an account. */
  async online(now = new Date()) {
    const [online, held] = await Promise.all([
      codesOnline(this.prisma),
      // A card just paid counts before its e-mail leaves.
      this.prisma.giftCard.findFirst({
        where: { status: 'active', balanceCents: { gt: 0 }, expiresAt: { gt: now } },
        select: { id: true },
      }),
    ]);
    return { ...online, giftCardsUsable: online.giftCards || held !== null };
  }

  async addGiftCard(clerkUserId: string, code: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const card = await this.ledger.attach(user.id, code);
    return {
      last4: card.codeLast4,
      balanceCents: card.balanceCents,
      expiresAt: card.expiresAt,
    };
  }

  /** `GET /me/codes`: the « Codes et cartes cadeaux » tab. */
  async mine(clerkUserId: string, now = new Date()) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const ownerUserId = user.id;
    const [code, rates, referrals, referred, grant, cards, movements, attempts] =
      await Promise.all([
        this.codes.referralCodeOf(user),
        referralRatesInForce(this.prisma),
        this.prisma.referral.findMany({
          where: { sponsorUserId: user.id },
          include: {
            referee: { select: { fullName: true, deletedAt: true } },
            booking: { select: { startsAt: true } },
            grants: {
              where: { source: 'referral_sponsor' },
              select: { value: true, usedAt: true },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: ROWS,
        }),
        this.prisma.referral.count({ where: { sponsorUserId: user.id } }),
        this.prisma.codeGrant.findFirst({
          where: { userId: user.id, side: 'client', usedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { source: true, kind: true, value: true },
        }),
        this.prisma.giftCard.findMany({
          where: {
            ownerUserId,
            status: 'active',
            expiresAt: { gt: now },
            balanceCents: { gt: 0 },
          },
          orderBy: { expiresAt: 'asc' },
          select: {
            codeLast4: true,
            buyerName: true,
            balanceCents: true,
            expiresAt: true,
          },
        }),
        this.prisma.giftCardMovement.findMany({
          where: { giftCard: { ownerUserId } },
          orderBy: { createdAt: 'desc' },
          take: ROWS,
          include: { booking: { select: { startsAt: true, reference: true } } },
        }),
        this.attempts.statusOf(user.id, now),
      ]);
    const today = parisToday(now);
    return {
      referral: {
        code,
        refereeBps: rateOn(rates, 'clientReferee', today),
        sponsorBps: rateOn(rates, 'clientSponsor', today),
        total: referred,
        /** The last five people. `reward`: pending, available or used. */
        people: referrals.map((row) => ({
          id: row.id,
          name: row.referee.deletedAt
            ? 'Client supprimé'
            : shortName(row.referee.fullName),
          sessionAt: row.booking?.startsAt ?? null,
          settledAt: row.settledAt,
          rewardBps: row.sponsorBps,
          reward: !row.grants[0]
            ? 'pending'
            : row.grants[0].usedAt
              ? 'used'
              : 'available',
        })),
      },
      /** Applied by itself to the next booking (`skipReduction` keeps it for later). */
      waitingReduction: grant,
      giftCards: {
        balanceCents: cards.reduce((sum, card) => sum + card.balanceCents, 0),
        cards: cards.map(({ codeLast4, ...card }) => ({ last4: codeLast4, ...card })),
        movements: movements.map((row) => ({
          id: row.id,
          kind: row.kind,
          amountCents: row.amountCents,
          at: row.createdAt,
          session: row.booking && {
            startsAt: row.booking.startsAt,
            reference: row.booking.reference,
          },
        })),
      },
      blockedUntil: attempts.blockedUntil,
    };
  }

  /** `GET /me/chef/codes`: « Mon code de parrainage », on the showcase page. */
  async chef(clerkUserId: string, now = new Date()) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    await this.assertApproved(user);
    const today = parisToday(now);
    const month = (offset: number) => parisMonthOf(now, offset);
    const earned = { userId: user.id, side: 'chef', source: 'referral_sponsor' } as const;
    const [code, rates, people, rewards, waiting, usedThisMonth] = await Promise.all([
      this.codes.referralCodeOf(user),
      referralRatesInForce(this.prisma),
      this.prisma.referral.count({ where: { sponsorUserId: user.id } }),
      this.prisma.codeGrant.count({ where: earned }),
      this.prisma.codeGrant.count({ where: { ...earned, usedAt: null } }),
      this.prisma.bookingDiscount.count({
        where: {
          ...earned,
          releasedAt: null,
          booking: { startsAt: { gte: month(0), lt: month(1) } },
        },
      }),
    ]);
    return {
      code,
      clientRefereeBps: rateOn(rates, 'clientReferee', today),
      chefRefereeBps: rateOn(rates, 'chefReferee', today),
      sponsorBps: rateOn(rates, 'chefSponsor', today),
      people,
      rewards,
      /** One prestation a month at most (18/12). */
      leftThisMonth: usedThisMonth ? 0 : Math.min(1, waiting),
    };
  }

  private async assertApproved(user: User): Promise<void> {
    const approved = await this.prisma.chefProfile.count({
      where: { userId: user.id, isVerified: true },
    });
    if (!approved) {
      throw new NotFoundException({
        code: 'CHEF_PROFILE_NOT_FOUND',
        message: 'No approved batch cooker profile on this account.',
      });
    }
  }
}
