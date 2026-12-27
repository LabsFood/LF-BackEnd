import { createHmac } from 'node:crypto';

import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DAY_MS } from '../../common/paris-time';
import type { GiftCard, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CodeAttemptsService } from './code-attempts.service';
import { COVERING_PAYMENT } from '../payments/payment-settlement';
import type { CodesDb } from './codes.service';
import { codeRefused } from './domain/code-errors';
import { formatGiftCode, giftCardShare, lettersOf, readCode } from './domain/codes.rules';

/** Money given back to a card about to expire, or expired since, stays usable a while. */
const GRACE_MS = 30 * DAY_MS;

const usable = (userId: string, now: Date) =>
  ({
    ownerUserId: userId,
    status: 'active',
    expiresAt: { gt: now },
    balanceCents: { gt: 0 },
  }) satisfies Prisma.GiftCardWhereInput;

export interface GiftCardUse {
  id: string;
  last4: string;
  usedCents: number;
  balanceAfterCents: number;
}

/**
 * The balance of the gift cards. Money leaves a card the moment a session is booked, as
 * a `pending` payment of method `carte_cadeau`: the rest is all the client owes, by card,
 * CESU or immediate advance. It settles after the session, and comes back if there is
 * none. Every move is a conditional UPDATE, so two bookings never spend the same euro.
 *
 * The code itself is stored nowhere: it is worked out from `GIFT_CARD_SECRET` and the
 * card's id, and found again by its HMAC.
 */
@Injectable()
export class GiftCardLedgerService {
  private readonly logger = new Logger(GiftCardLedgerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly attempts: CodeAttemptsService,
  ) {}

  get configured(): boolean {
    return (this.config.get<string>('giftCards.secret') ?? '').length >= 32;
  }

  codeOf(cardId: string): string {
    return formatGiftCode(lettersOf(this.hmac(`gift-card:${cardId}`), 12));
  }

  hashOf(code: string): string {
    return this.hmac(`lookup:${code}`).toString('hex');
  }

  private hmac(text: string): Buffer {
    if (!this.configured) {
      throw new ServiceUnavailableException({
        code: 'GIFT_CARDS_UNAVAILABLE',
        message: 'Gift cards need GIFT_CARD_SECRET (32 characters at least).',
      });
    }
    return createHmac('sha256', this.config.get<string>('giftCards.secret')!)
      .update(text)
      .digest();
  }

  // ── On an account ─────────────────────────────────────────────────────────

  /** Adds a card to an account; from then on it is spent there only. */
  async attach(
    userId: string,
    typed: string,
    options: { byTeam?: boolean; now?: Date } = {},
  ): Promise<GiftCard> {
    const { byTeam = false, now = new Date() } = options;
    const input = readCode(typed);
    if (input.type !== 'gift') throw codeRefused('CODE_FORMAT');
    if (!byTeam) await this.attempts.assertAllowed(userId, now);
    const card = await this.prisma.giftCard.findUnique({
      where: { codeHash: this.hashOf(input.code) },
    });
    const open =
      card?.status === 'active' &&
      card.expiresAt !== null &&
      card.expiresAt > now &&
      card.balanceCents > 0 &&
      (card.ownerUserId === null || card.ownerUserId === userId);
    if (!open) {
      if (!byTeam) await this.attempts.failed(userId, now);
      throw codeRefused('CODE_NOT_VALID');
    }
    if (!byTeam) await this.attempts.clear(userId);
    if (card.ownerUserId === userId) return card;
    return this.prisma.$transaction(async (tx) => {
      const taken = await tx.giftCard.updateMany({
        where: { id: card.id, ownerUserId: null, status: 'active' },
        data: { ownerUserId: userId, attachedAt: now },
      });
      if (taken.count !== 1) throw codeRefused('CODE_NOT_VALID');
      await tx.giftCardMovement.create({
        data: { giftCardId: card.id, kind: 'added', amountCents: card.balanceCents },
      });
      return { ...card, ownerUserId: userId, attachedAt: now };
    });
  }

  /** What the client's cards would take off this total, the first to expire first. */
  async preview(
    userId: string,
    totalCents: number,
    db: CodesDb = this.prisma,
    now = new Date(),
  ): Promise<GiftCardUse[]> {
    const cards = await db.giftCard.findMany({
      where: usable(userId, now),
      orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
    });
    const balance = cards.reduce((sum, card) => sum + card.balanceCents, 0);
    let left = giftCardShare(totalCents, balance);
    const uses: GiftCardUse[] = [];
    for (const card of cards) {
      const usedCents = Math.min(left, card.balanceCents);
      if (usedCents <= 0) break;
      left -= usedCents;
      uses.push({
        id: card.id,
        last4: card.codeLast4,
        usedCents,
        balanceAfterCents: card.balanceCents - usedCents,
      });
    }
    return uses;
  }

  // ── On a booking ──────────────────────────────────────────────────────────

  /** Sets the client's gift cards aside for a booking, in the caller's transaction. */
  async reserve(tx: CodesDb, bookingId: string, now = new Date()): Promise<number> {
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { clientId: true, amountTtc: true, priceCents: true, currency: true },
    });
    const { clientId } = booking;
    await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${clientId}::uuid FOR NO KEY UPDATE`;
    // What another card already sets aside, or a payment covers, is not taken twice.
    const covered = await tx.payment.aggregate({
      where: {
        bookingId,
        purpose: 'service',
        OR: [...COVERING_PAYMENT.OR, { status: 'pending', method: 'carte_cadeau' }],
      },
      _sum: { amountTtc: true },
    });
    const total = booking.amountTtc ?? booking.priceCents;
    const uses = await this.preview(
      clientId,
      Math.max(0, total - (covered._sum.amountTtc ?? 0)),
      tx,
      now,
    );
    for (const use of uses) {
      const taken = await tx.giftCard.updateMany({
        where: {
          ...usable(clientId, now),
          id: use.id,
          balanceCents: { gte: use.usedCents },
        },
        data: { balanceCents: { decrement: use.usedCents } },
      });
      if (taken.count !== 1) throw codeRefused('CODE_NOT_VALID');
      await tx.giftCardMovement.create({
        data: {
          giftCardId: use.id,
          kind: 'spent',
          amountCents: use.usedCents,
          bookingId,
        },
      });
      await tx.payment.create({
        data: {
          bookingId,
          method: 'carte_cadeau',
          status: 'pending',
          amountTtc: use.usedCents,
          currency: booking.currency,
          giftCardId: use.id,
        },
      });
    }
    return uses.reduce((sum, use) => sum + use.usedCents, 0);
  }

  /**
   * Brings what is set aside down to `maxCents`, the rest going back to its card. Used
   * when the price of a booking falls, when it is cancelled (0), and at settlement.
   */
  async shrink(
    tx: CodesDb,
    bookingId: string,
    maxCents: number,
    now = new Date(),
  ): Promise<void> {
    const reserved = await tx.payment.findMany({
      where: { bookingId, method: 'carte_cadeau', status: 'pending' },
      orderBy: { createdAt: 'asc' },
    });
    let left = maxCents;
    for (const payment of reserved) {
      const kept = Math.min(payment.amountTtc, Math.max(0, left));
      left -= kept;
      const back = payment.amountTtc - kept;
      if (back <= 0) continue;
      // From the state just read: two calls at once give the money back once.
      const moved = await tx.payment.updateMany({
        where: { id: payment.id, status: 'pending', amountTtc: payment.amountTtc },
        data:
          kept > 0
            ? { amountTtc: kept }
            : { status: 'failed', failureReason: 'gift_card_returned' },
      });
      if (moved.count !== 1 || !payment.giftCardId) continue;
      const until = new Date(now.getTime() + GRACE_MS);
      await tx.giftCard.update({
        where: { id: payment.giftCardId },
        data: { balanceCents: { increment: back } },
      });
      await tx.giftCard.updateMany({
        where: { id: payment.giftCardId, expiresAt: { lt: until } },
        data: { expiresAt: until, expiryReminderSentAt: null },
      });
      await tx.giftCardMovement.create({
        data: {
          giftCardId: payment.giftCardId,
          kind: 'returned',
          amountCents: back,
          bookingId,
        },
      });
    }
  }

  /** The price of the booking moved: never more set aside than it costs. */
  async reprice(tx: CodesDb, bookingId: string): Promise<void> {
    const [booking, reserved] = await Promise.all([
      tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        select: { amountTtc: true, priceCents: true },
      }),
      tx.payment.aggregate({
        where: { bookingId, method: 'carte_cadeau', status: 'pending' },
        _sum: { amountTtc: true },
      }),
    ]);
    const held = reserved._sum.amountTtc ?? 0;
    if (held === 0) return;
    const share = giftCardShare(booking.amountTtc ?? booking.priceCents, held);
    if (share < held) await this.shrink(tx, bookingId, share);
  }

  // ── The end of a card ─────────────────────────────────────────────────────

  async expireDue(now = new Date()): Promise<number> {
    const due = await this.prisma.giftCard.findMany({
      where: { status: 'active', expiresAt: { lte: now }, balanceCents: { gt: 0 } },
      select: { id: true, balanceCents: true },
      take: 200,
    });
    let expired = 0;
    for (const card of due) {
      await this.prisma.$transaction(async (tx) => {
        const moved = await tx.giftCard.updateMany({
          where: {
            id: card.id,
            status: 'active',
            expiresAt: { lte: now },
            balanceCents: card.balanceCents,
          },
          data: { balanceCents: 0 },
        });
        if (moved.count !== 1) return;
        await tx.giftCardMovement.create({
          data: { giftCardId: card.id, kind: 'expired', amountCents: card.balanceCents },
        });
        expired += 1;
      });
    }
    if (expired) this.logger.log({ event: 'gift_card.expired', count: expired });
    return expired;
  }
}
