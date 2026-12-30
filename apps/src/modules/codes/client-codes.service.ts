import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { DAY_MS, parisToday } from '../../common/paris-time';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { legacyInvoicingEnabled, saleVatRateBps } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { CodeAttemptsService } from './code-attempts.service';
import { CodesService, type CodesDb } from './codes.service';
import { codeRefused } from './domain/code-errors';
import { codesOnline } from './domain/codes-online';
import { giftCardShare, promoState, readCode } from './domain/codes.rules';
import type { ApplyCodeDto } from './dto/codes.dto';
import { GiftCardLedgerService } from './gift-card-ledger.service';

const BOOKING = {
  id: true,
  clientId: true,
  chefProfileId: true,
  addressCity: true,
  status: true,
  startsAt: true,
  timeSlot: true,
  amountTtc: true,
  priceCents: true,
  discountCents: true,
  chefProfile: { select: { displayName: true } },
} as const;

/**
 * The codes of one client, for the team (MajorD, 23/12): unblock the entry of a code, or
 * apply one for them, on a booking or for the next. The same rules as the client's own.
 */
@Injectable()
export class ClientCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly codes: CodesService,
    private readonly ledger: GiftCardLedgerService,
    private readonly attempts: CodeAttemptsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The card « Codes et cartes cadeaux » of the client page. */
  async of(clientProfileId: string, now = new Date()) {
    const { userId } = await this.client(clientProfileId);
    const owned = {
      ownerUserId: userId,
      status: 'active',
      balanceCents: { gt: 0 },
      expiresAt: { gt: now },
    } as const;
    const [attempts, cards, last, waiting, bookings] = await Promise.all([
      this.attempts.statusOf(userId, now),
      this.prisma.giftCard.aggregate({
        where: owned,
        _count: true,
        _sum: { balanceCents: true },
        _min: { expiresAt: true },
      }),
      this.prisma.bookingDiscount.findFirst({
        where: { userId, side: 'client', releasedAt: null },
        orderBy: { createdAt: 'desc' },
        select: {
          code: true,
          source: true,
          kind: true,
          value: true,
          amountCents: true,
          createdAt: true,
          booking: { select: { startsAt: true } },
        },
      }),
      this.prisma.codeGrant.findMany({
        where: { userId, side: 'client', usedAt: null },
        orderBy: { createdAt: 'asc' },
        take: 5,
        select: {
          source: true,
          kind: true,
          value: true,
          promoCode: { select: { code: true } },
        },
      }),
      this.openBookings(userId, now),
    ]);
    return {
      attempts,
      giftCards: {
        count: cards._count,
        balanceCents: cards._sum.balanceCents ?? 0,
        firstExpiresAt: cards._min.expiresAt,
      },
      lastReduction: last && {
        ...last,
        booking: undefined,
        sessionAt: last.booking.startsAt,
      },
      waiting: waiting.map(({ promoCode, ...row }) => ({
        ...row,
        code: promoCode?.code ?? null,
      })),
      /** Where a code can still be applied: nothing paid, nothing being paid. */
      bookings,
    };
  }

  async unblock(adminUserId: string, clientProfileId: string) {
    const { userId } = await this.client(clientProfileId);
    const unblocked = await this.attempts.clear(userId);
    await this.log(adminUserId, 'codes.attempts_unblocked', userId, { unblocked });
    return this.attempts.statusOf(userId);
  }

  /** What the client would pay, before anything is written. */
  async preview(clientProfileId: string, dto: ApplyCodeDto, now = new Date()) {
    const { userId } = await this.client(clientProfileId);
    const input = readCode(dto.code);
    if (input.type === 'invalid') throw codeRefused('CODE_FORMAT');
    if (!dto.bookingId) {
      if (input.type === 'gift') {
        const card = await this.card(userId, input.code, now);
        return { type: 'gift' as const, balanceCents: card.balanceCents };
      }
      const promo = await this.promoForLater(this.prisma, input.code);
      return { type: 'promo' as const, kind: promo.kind, value: promo.value };
    }

    const booking = await this.booking(userId, dto.bookingId, now);
    const total = booking.amountTtc ?? booking.priceCents;
    if (input.type === 'gift') {
      const card = await this.card(userId, input.code, now);
      const [held, others] = await Promise.all([
        this.heldFor(booking.id),
        this.prisma.giftCard.aggregate({
          where: {
            ownerUserId: userId,
            status: 'active',
            expiresAt: { gt: now },
            id: { not: card.id },
          },
          _sum: { balanceCents: true },
        }),
      ]);
      const owed = Math.max(0, total - held);
      const usedCents = giftCardShare(
        owed,
        card.balanceCents + (others._sum.balanceCents ?? 0),
      );
      return {
        type: 'gift' as const,
        beforeTtcCents: total,
        reductionCents: 0,
        ...this.recap(total, held + usedCents),
      };
    }
    this.assertNoReduction(booking);
    const reduction = await this.codes.peek(this.contextOf(booking), dto.code);
    const after = total - reduction.amountCents;
    const held = await this.heldFor(booking.id);
    return {
      type: 'promo' as const,
      kind: reduction.kind,
      value: reduction.value,
      beforeTtcCents: total,
      reductionCents: reduction.amountCents,
      ...this.recap(after, held > 0 ? giftCardShare(after, held) : 0),
    };
  }

  async apply(
    adminUserId: string,
    clientProfileId: string,
    dto: ApplyCodeDto,
    now = new Date(),
  ) {
    const { userId } = await this.client(clientProfileId);
    const input = readCode(dto.code);
    if (input.type === 'invalid') throw codeRefused('CODE_FORMAT');
    const booking = dto.bookingId ? await this.booking(userId, dto.bookingId, now) : null;
    if (input.type === 'gift') {
      const card = await this.ledger.attach(userId, dto.code, { byTeam: true, now });
      if (booking) {
        await this.prisma.$transaction(async (tx) => {
          await this.lock(tx, booking.id, now);
          await this.ledger.reserve(tx, booking.id, now);
        });
      }
      await this.told(adminUserId, userId, booking?.id, { giftCard: card.codeLast4 });
      return this.of(clientProfileId, now);
    }

    await this.prisma.$transaction(async (tx) => {
      if (booking) {
        this.assertNoReduction(await this.lock(tx, booking.id, now));
        await this.codes.redeem(tx, booking.id, dto.code, {
          appliedByUserId: adminUserId,
          now,
        });
        await this.ledger.reprice(tx, booking.id);
        return;
      }
      const promo = await this.promoForLater(tx, input.code);
      const taken = await tx.promoCode.updateMany({
        where: { id: promo.id, usedCount: { lt: tx.promoCode.fields.maxUses } },
        data: { usedCount: { increment: 1 } },
      });
      if (taken.count !== 1) throw codeRefused('CODE_NOT_VALID');
      await tx.codeGrant.create({
        data: {
          userId,
          side: 'client',
          source: 'campaign',
          kind: promo.kind,
          value: promo.value,
          promoCodeId: promo.id,
          grantedByUserId: adminUserId,
        },
      });
    });
    await this.told(adminUserId, userId, booking?.id, { code: input.code });
    return this.of(clientProfileId, now);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async client(id: string) {
    const client = await this.prisma.clientProfile.findUnique({
      where: { id },
      select: { userId: true, user: { select: { deletedAt: true } } },
    });
    if (!client) {
      throw new NotFoundException({
        code: 'CLIENT_NOT_FOUND',
        message: 'No such client.',
      });
    }
    if (client.user.deletedAt) {
      throw new ConflictException({
        code: 'ACCOUNT_ARCHIVED',
        message: 'This account is deleted: it is read-only.',
      });
    }
    return client;
  }

  private open(now: Date) {
    return {
      status: { in: ['pending', 'confirmed'] as ('pending' | 'confirmed')[] },
      // Paid, declared, sent to URSSAF, or a card page open right now with its amount.
      payments: {
        none: {
          purpose: 'service' as const,
          method: { not: 'carte_cadeau' as const },
          OR: [
            { status: { in: ['succeeded' as const, 'paid' as const] } },
            { status: 'pending' as const, method: { not: 'cb' as const } },
            {
              status: 'pending' as const,
              createdAt: { gt: new Date(now.getTime() - DAY_MS) },
            },
          ],
        },
      },
    };
  }

  private async openBookings(clientId: string, now: Date) {
    const rows = await this.prisma.booking.findMany({
      where: { clientId, ...this.open(now) },
      orderBy: { startsAt: 'desc' },
      take: 20,
      select: BOOKING,
    });
    return rows.map((row) => ({
      id: row.id,
      startsAt: row.startsAt,
      timeSlot: row.timeSlot,
      chefName: row.chefProfile.displayName,
      totalTtcCents: row.amountTtc ?? row.priceCents,
      hasReduction: row.discountCents > 0,
    }));
  }

  private async booking(
    clientId: string,
    id: string,
    now: Date,
    db: CodesDb = this.prisma,
  ) {
    const row = await db.booking.findFirst({
      where: { id, clientId, ...this.open(now) },
      select: BOOKING,
    });
    if (!row) {
      throw new ConflictException({
        code: 'BOOKING_PRICE_LOCKED',
        message: 'This booking is over, cancelled, paid or being paid.',
      });
    }
    return row;
  }

  private async lock(tx: CodesDb, id: string, now: Date) {
    await tx.$queryRaw`SELECT 1 FROM "bookings" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const { clientId } = await tx.booking.findUniqueOrThrow({
      where: { id },
      select: { clientId: true },
    });
    return this.booking(clientId, id, now, tx);
  }

  private assertNoReduction(booking: { discountCents: number }): void {
    if (booking.discountCents > 0) {
      throw new ConflictException({
        code: 'BOOKING_HAS_CODE',
        message: 'This booking already has a code: one at most.',
      });
    }
  }

  private contextOf(booking: {
    id: string;
    clientId: string;
    chefProfileId: string;
    addressCity: string | null;
    amountTtc: number | null;
    priceCents: number;
  }) {
    return {
      clientId: booking.clientId,
      chefProfileId: booking.chefProfileId,
      addressCity: booking.addressCity,
      grossTtcCents: booking.amountTtc ?? booking.priceCents,
      bookingId: booking.id,
    };
  }

  private async heldFor(bookingId: string): Promise<number> {
    const held = await this.prisma.payment.aggregate({
      where: { bookingId, method: 'carte_cadeau', status: 'pending' },
      _sum: { amountTtc: true },
    });
    return held._sum.amountTtc ?? 0;
  }

  private async card(userId: string, code: string, now: Date) {
    const card = await this.prisma.giftCard.findUnique({
      where: { codeHash: this.ledger.hashOf(code) },
    });
    if (
      card?.status !== 'active' ||
      !card.expiresAt ||
      card.expiresAt <= now ||
      card.balanceCents <= 0 ||
      (card.ownerUserId !== null && card.ownerUserId !== userId)
    ) {
      throw codeRefused('CODE_NOT_VALID');
    }
    return card;
  }

  /** A campaign kept for the next booking; a referral code needs the first session. */
  private async promoForLater(db: CodesDb, code: string) {
    const promo = await db.promoCode.findUnique({ where: { code } });
    if (!promo && (await db.referralCode.count({ where: { code } }))) {
      throw new UnprocessableEntityException({
        code: 'CODE_NEEDS_BOOKING',
        message: 'A referral code is applied to a booking.',
      });
    }
    if (
      !promo ||
      promo.archivedAt ||
      promo.audience === 'new_chefs' ||
      legacyInvoicingEnabled(this.config) ||
      !(await codesOnline(db)).promo ||
      promoState(promo, parisToday()) !== 'active'
    ) {
      throw codeRefused('CODE_NOT_VALID');
    }
    return promo;
  }

  private recap(totalTtcCents: number, giftCents: number) {
    const vatRateBps = saleVatRateBps(this.config);
    const toPayCents = totalTtcCents - giftCents;
    return {
      totalTtcCents,
      totalHtCents: htOf(totalTtcCents, vatRateBps),
      vatRateBps,
      giftCents,
      toPayCents,
      afterTaxCreditCents: afterTaxCredit(toPayCents),
    };
  }

  /** The client is told, and the journal keeps who did it. */
  private async told(
    adminUserId: string,
    userId: string,
    bookingId: string | undefined,
    what: { code?: string; giftCard?: string },
  ) {
    const gift = what.giftCard !== undefined;
    await this.notifications.notify(
      userId,
      gift ? 'gift_card.added_by_team' : 'code.applied_by_team',
      bookingId ? { type: 'booking', id: bookingId } : { type: 'user', id: userId },
    );
    await this.log(adminUserId, 'codes.applied', userId, { ...what, bookingId });
  }

  private log(
    actorUserId: string,
    action: string,
    subjectId: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record({
      actorType: 'admin',
      actorUserId,
      action,
      subjectType: 'user',
      subjectId,
      metadata,
    });
  }
}
