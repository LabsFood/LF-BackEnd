import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import {
  buildPaginationMeta,
  resolvePageBounds,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto';
import { DAY_MS, parisToday } from '../../common/paris-time';
import type { GiftCard, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { shortName } from '../messaging/domain/messaging.rules';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import { CODES_ONLINE_KEY, codesOnline, type CodesOnline } from './domain/codes-online';
import { GIFT_CARD_WITHDRAWAL_DAYS } from './domain/codes.rules';
import {
  periodOn,
  REFERRAL_RATES_KEY,
  REFERRAL_TARGETS,
  referralRatesInForce,
} from './domain/referral-rates';
import type { CodesOnlineDto, ReferralRatesDto } from './dto/codes.dto';

const SOON_MS = 30 * DAY_MS;

type GiftCardState = 'active' | 'expiring' | 'used' | 'expired' | 'refunded';

/** The referral and the gift cards, as the console reads them. */
@Injectable()
export class AdminCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  // ── Referral ──────────────────────────────────────────────────────────────

  async rates(now = new Date()) {
    const rates = await referralRatesInForce(this.prisma);
    const today = parisToday(now);
    return {
      ...rates,
      /** The period running today for each rate, or null. */
      current: Object.fromEntries(
        REFERRAL_TARGETS.map((target) => [target, periodOn(rates, target, today)]),
      ),
    };
  }

  /** The three switches; every value, every time. */
  async setOnline(adminUserId: string, dto: CodesOnlineDto): Promise<CodesOnline> {
    const from = await codesOnline(this.prisma);
    const value = { referral: dto.referral, promo: dto.promo, giftCards: dto.giftCards };
    await this.prisma.platformSetting.upsert({
      where: { key: CODES_ONLINE_KEY },
      create: { key: CODES_ONLINE_KEY, value, updatedByUserId: adminUserId },
      update: { value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.codes_online_changed',
      subjectType: 'platform_setting',
      metadata: { from: { ...from }, to: value },
    });
    return value;
  }

  online(): Promise<CodesOnline> {
    return codesOnline(this.prisma);
  }

  async setRates(adminUserId: string, dto: ReferralRatesDto) {
    if (dto.periods.some((period) => period.to < period.from)) {
      throw new BadRequestException({
        code: 'REFERRAL_PERIOD_DATES',
        message: 'A period ends before it starts.',
      });
    }
    const from = await referralRatesInForce(this.prisma);
    const value = {
      usual: { ...dto.usual },
      periods: dto.periods.map(({ target, bps, from: start, to }) => ({
        target,
        bps,
        from: start,
        to,
      })),
    };
    await this.prisma.platformSetting.upsert({
      where: { key: REFERRAL_RATES_KEY },
      create: { key: REFERRAL_RATES_KEY, value, updatedByUserId: adminUserId },
      update: { value, updatedByUserId: adminUserId },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'settings.referral_rates_changed',
      subjectType: 'platform_setting',
      metadata: { from, to: value },
    });
    return this.rates();
  }

  async referrals(query: PaginationQueryDto = {}) {
    const bounds = resolvePageBounds(query);
    const person = { select: { fullName: true, deletedAt: true } } as const;
    const discount = {
      where: { releasedAt: null },
      select: { side: true, source: true, amountCents: true },
    } as const;
    const [rows, total] = await Promise.all([
      this.prisma.referral.findMany({
        include: {
          sponsor: person,
          referee: person,
          booking: { select: { startsAt: true } },
          discounts: discount,
        },
        orderBy: { createdAt: 'desc' },
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.referral.count(),
    ]);
    const vatRateBps = saleVatRateBps(this.config);
    return {
      data: rows.map((row) => {
        /** The rate promised, and what it came to once a booking carries it. */
        const reduction = (source: string, bps: number) => {
          const used = row.discounts.find((d) => d.source === source);
          return {
            bps,
            amountTtcCents: used?.side === 'client' ? used.amountCents : null,
            amountHtCents: !used
              ? null
              : used.side === 'client'
                ? htOf(used.amountCents, vatRateBps)
                : used.amountCents,
          };
        };
        const name = (who: typeof row.sponsor) =>
          who.deletedAt ? 'Compte supprimé' : shortName(who.fullName);
        return {
          id: row.id,
          sponsor: { name: name(row.sponsor), role: row.sponsorRole },
          referee: { name: name(row.referee), role: row.refereeRole },
          sessionAt: row.booking?.startsAt ?? null,
          refereeReduction: reduction('referral_referee', row.refereeBps),
          sponsorReduction: reduction('referral_sponsor', row.sponsorBps),
          status: row.status,
          createdAt: row.createdAt,
        };
      }),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  // ── Gift cards ────────────────────────────────────────────────────────────

  async giftCards(query: PaginationQueryDto = {}, now = new Date()) {
    const bounds = resolvePageBounds(query);
    const where: Prisma.GiftCardWhereInput = { status: { in: ['active', 'refunded'] } };
    const [rows, total] = await Promise.all([
      this.prisma.giftCard.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.giftCard.count({ where }),
    ]);
    return {
      data: rows.map((row) => this.cardView(row, now)),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /** Never the code: its last four characters, for the console too. */
  cardView(row: GiftCard, now = new Date()) {
    const withdrawalEnds =
      (row.activatedAt?.getTime() ?? 0) + GIFT_CARD_WITHDRAWAL_DAYS * DAY_MS;
    return {
      id: row.id,
      last4: row.codeLast4,
      buyerName: row.buyerName,
      recipientName: row.recipientName,
      recipientEmail: row.recipientEmail,
      amountCents: row.amountCents,
      amountHtCents: htOf(row.amountCents, row.vatRateBps),
      vatRateBps: row.vatRateBps,
      balanceCents: row.balanceCents,
      issuedByTeam: row.issuedByUserId !== null,
      sendOn: row.sendOn,
      sentAt: row.sentAt,
      expiresAt: row.expiresAt,
      state: this.stateOf(row, now),
      refundable:
        row.status === 'active' &&
        row.balanceCents === row.amountCents &&
        row.stripePaymentIntentId !== null &&
        withdrawalEnds >= now.getTime(),
      createdAt: row.createdAt,
    };
  }

  private stateOf(row: GiftCard, now: Date): GiftCardState {
    if (row.status === 'refunded') return 'refunded';
    if (row.expiresAt && row.expiresAt <= now) return 'expired';
    if (row.balanceCents === 0) return 'used';
    return row.expiresAt && row.expiresAt.getTime() - now.getTime() <= SOON_MS
      ? 'expiring'
      : 'active';
  }

  async giftCardStats(now = new Date()) {
    const open = { status: 'active', balanceCents: { gt: 0 } } as const;
    const sums = { _count: true, _sum: { balanceCents: true } } as const;
    const [sold, toServe, expiring] = await Promise.all([
      this.prisma.giftCard.aggregate({
        where: { status: 'active', stripePaymentIntentId: { not: null } },
        _count: true,
        _sum: { amountCents: true },
      }),
      this.prisma.giftCard.aggregate({
        where: { ...open, expiresAt: { gt: now } },
        ...sums,
      }),
      this.prisma.giftCard.aggregate({
        where: {
          ...open,
          expiresAt: { gt: now, lte: new Date(now.getTime() + SOON_MS) },
        },
        ...sums,
      }),
    ]);
    return {
      sold: { count: sold._count, amountTtcCents: sold._sum.amountCents ?? 0 },
      toServe: { count: toServe._count, balanceCents: toServe._sum.balanceCents ?? 0 },
      expiring: { count: expiring._count, balanceCents: expiring._sum.balanceCents ?? 0 },
    };
  }
}
