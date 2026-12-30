import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { parisMonthOf, parisToday } from '../../common/paris-time';
import type {
  DiscountSource,
  Prisma,
  PromoCodeKind,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { legacyInvoicingEnabled, saleVatRateBps } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import { chefCommissionInForce } from '../platform-settings/chef-tier-grid';
import { CodeAttemptsService } from './code-attempts.service';
import { codeRefused, isInvalidCode } from './domain/code-errors';
import { codesOnline } from './domain/codes-online';
import {
  discountCents,
  lettersOf,
  minOrderOf,
  promoState,
  readCode,
  referralCodeFor,
  sameCity,
} from './domain/codes.rules';
import { rateOn, referralRatesInForce } from './domain/referral-rates';

export type CodesDb = Prisma.TransactionClient;

/** The booking a client's code is asked for. */
export interface ReductionContext {
  clientId: string;
  chefProfileId: string;
  addressCity: string | null;
  grossTtcCents: number;
  /** Set when the booking exists already: it is not « another booking » of the client. */
  bookingId?: string;
}

/** What a client's code, or the reduction waiting for them, would take off. */
export interface ClientReduction {
  source: DiscountSource;
  kind: PromoCodeKind;
  value: number;
  /** The code typed; null for a reduction that was waiting. */
  code: string | null;
  amountCents: number;
  newcomer: boolean;
  promoCodeId?: string;
  grantId?: string;
  referralId?: string | null;
  /** A referral about to be written, with its rates as of today. */
  referral?: {
    sponsorUserId: string;
    sponsorRole: 'client' | 'chef';
    sponsorBps: number;
  };
}

const LIVE = { releasedAt: null } as const;

/**
 * Promo and referral codes on a booking. Lab’s Food pays for them: `amountTtc` goes down
 * and the batch cooker's net does not move (`netPrice`, `discountTtcCents`).
 *
 * A code is looked up before the booking is written, so a wrong one is counted, and read
 * again inside the transaction that writes it, where the client's row is locked: two
 * bookings at once cannot both be the first one.
 */
@Injectable()
export class CodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly attempts: CodeAttemptsService,
  ) {}

  // ── Codes people share ────────────────────────────────────────────────────

  /** A person's own code, drawn the first time it is asked for. */
  async referralCodeOf(user: { id: string; fullName: string | null }): Promise<string> {
    const known = await this.prisma.referralCode.findUnique({
      where: { userId: user.id },
      select: { code: true },
    });
    if (known) return known.code;
    for (let left = 5; ; left -= 1) {
      const code = referralCodeFor(user.fullName, lettersOf(randomBytes(4), 4));
      // A campaign may already be called that; a clash of letters is drawn again.
      const taken = await this.prisma.promoCode.count({ where: { code } });
      if (!taken) {
        await this.prisma.referralCode.createMany({
          data: { userId: user.id, code },
          skipDuplicates: true,
        });
        const kept = await this.prisma.referralCode.findUnique({
          where: { userId: user.id },
          select: { code: true },
        });
        if (kept) return kept.code;
      }
      if (left === 0) throw new Error('No free referral code after six draws.');
    }
  }

  // ── A client's reduction ──────────────────────────────────────────────────

  /**
   * The typed code checked for this booking, a wrong one counted. Nothing typed: the
   * reduction waiting for the client, if there is one. Null: no reduction.
   */
  async check(
    context: ReductionContext,
    typed: string | null | undefined,
    options: { skipWaiting?: boolean } = {},
  ): Promise<ClientReduction | null> {
    if (!typed) {
      return options.skipWaiting ? null : this.waiting(this.prisma, context);
    }
    await this.attempts.assertAllowed(context.clientId);
    try {
      const reduction = await this.read(this.prisma, context, typed);
      await this.attempts.clear(context.clientId);
      return reduction;
    } catch (error) {
      if (isInvalidCode(error)) await this.attempts.failed(context.clientId);
      throw error;
    }
  }

  /** The same, for the team: their typing mistakes are not the client's attempts. */
  peek(context: ReductionContext, typed: string): Promise<ClientReduction> {
    return this.read(this.prisma, context, typed);
  }

  /**
   * Takes the reduction, in the transaction that writes the booking (or on a booking an
   * admin applies it to). Returns null when nothing applied.
   */
  async redeem(
    tx: CodesDb,
    bookingId: string,
    typed: string | null | undefined,
    options: { skipWaiting?: boolean; appliedByUserId?: string; now?: Date } = {},
  ): Promise<ClientReduction | null> {
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: {
        clientId: true,
        chefProfileId: true,
        addressCity: true,
        amountTtc: true,
        priceCents: true,
        commissionBps: true,
      },
    });
    const { clientId } = booking;
    // NO KEY: the booking just written already holds the client's key, and two bookings
    // at once would wait for each other for ever.
    await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${clientId}::uuid FOR NO KEY UPDATE`;
    const gross = booking.amountTtc ?? booking.priceCents;
    const context: ReductionContext = {
      ...booking,
      bookingId,
      grossTtcCents: gross,
    };
    const reduction = typed
      ? await this.read(tx, context, typed)
      : options.skipWaiting
        ? null
        : await this.waiting(tx, context);
    if (!reduction || reduction.amountCents <= 0) return null;

    if (reduction.promoCodeId && !reduction.grantId) {
      const taken = await tx.promoCode.updateMany({
        where: {
          id: reduction.promoCodeId,
          usedCount: { lt: tx.promoCode.fields.maxUses },
        },
        data: { usedCount: { increment: 1 } },
      });
      if (taken.count !== 1) throw codeRefused('CODE_NOT_VALID');
    }
    if (reduction.grantId) {
      const taken = await tx.codeGrant.updateMany({
        where: { id: reduction.grantId, usedAt: null },
        data: { usedAt: options.now ?? new Date() },
      });
      if (taken.count !== 1) return null;
    }
    let referralId = reduction.referralId ?? null;
    if (reduction.referral) {
      const { sponsorUserId, sponsorRole, sponsorBps } = reduction.referral;
      const referral = await tx.referral.create({
        data: {
          sponsorUserId,
          sponsorRole,
          sponsorBps,
          refereeUserId: clientId,
          refereeRole: 'client',
          refereeBps: reduction.value,
          bookingId,
        },
        select: { id: true },
      });
      referralId = referral.id;
    }
    await tx.bookingDiscount.create({
      data: {
        bookingId,
        userId: clientId,
        side: 'client',
        source: reduction.source,
        kind: reduction.kind,
        value: reduction.value,
        code: reduction.code,
        amountCents: reduction.amountCents,
        promoCodeId: reduction.promoCodeId ?? null,
        referralId,
        grantId: reduction.grantId ?? null,
        newcomer: reduction.newcomer,
        appliedByUserId: options.appliedByUserId ?? null,
      },
    });
    const amountTtc = gross - reduction.amountCents;
    await tx.booking.update({
      where: { id: bookingId },
      data: {
        discountCents: reduction.amountCents,
        amountTtc,
        amountAfterTax: afterTaxCredit(amountTtc),
        // Brought by a batch cooker's code, a client counts as a showcase client for
        // this first session, even when the team marked them as an own client (23/12).
        ...(reduction.referral?.sponsorRole === 'chef' &&
          booking.commissionBps !== null && {
            commissionBps: (await chefCommissionInForce(tx, booking.chefProfileId))
              .showcaseBps,
          }),
      },
    });
    return reduction;
  }

  /**
   * A booking whose price moved: a percentage follows the new price, an amount stays.
   * `amountTtc` is the new total with the old reduction still off it.
   */
  async reprice(tx: CodesDb, bookingId: string): Promise<void> {
    const discount = await tx.bookingDiscount.findFirst({
      where: { bookingId, side: 'client', ...LIVE },
    });
    if (!discount) return;
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { amountTtc: true, priceCents: true, discountCents: true },
    });
    const gross = (booking.amountTtc ?? booking.priceCents) + booking.discountCents;
    const amountCents = discountCents(discount, gross);
    if (amountCents === booking.discountCents) return;
    await tx.bookingDiscount.update({
      where: { id: discount.id },
      data: { amountCents },
    });
    await tx.booking.update({
      where: { id: bookingId },
      data: {
        discountCents: amountCents,
        amountTtc: gross - amountCents,
        amountAfterTax: afterTaxCredit(gross - amountCents),
      },
    });
  }

  // ── A batch cooker's ──────────────────────────────────────────────────────

  /**
   * The share of the commission a batch cooker is let off, on the prestation just
   * created: what brought them here first (a referral, a campaign), then what they earned
   * by bringing someone, one prestation a month at most (18/12).
   */
  async applyChefRelief(tx: CodesDb, bookingId: string, now = new Date()): Promise<void> {
    if (legacyInvoicingEnabled(this.config)) return;
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: {
        chefProfileId: true,
        startsAt: true,
        amountTtc: true,
        priceCents: true,
        discountCents: true,
        commissionBps: true,
        chefProfile: { select: { userId: true } },
      },
    });
    const { userId } = booking.chefProfile;
    const waiting = { userId, side: 'chef', usedAt: null } as const;
    const grant =
      (await tx.codeGrant.findFirst({
        where: { ...waiting, source: { not: 'referral_sponsor' } },
        orderBy: { createdAt: 'asc' },
      })) ??
      ((await this.sponsorReliefThatMonth(tx, userId, booking.startsAt))
        ? null
        : await tx.codeGrant.findFirst({
            where: { ...waiting, source: 'referral_sponsor' },
            orderBy: { createdAt: 'asc' },
          }));
    if (!grant) return;
    const taken = await tx.codeGrant.updateMany({
      where: { id: grant.id, usedAt: null },
      data: { usedAt: now },
    });
    if (taken.count !== 1) return;

    const rateBps =
      booking.commissionBps ??
      (await chefCommissionInForce(tx, booking.chefProfileId)).commissionBps;
    const gross = (booking.amountTtc ?? booking.priceCents) + booking.discountCents;
    const commission = (htOf(gross, saleVatRateBps(this.config)) * rateBps) / 10_000;
    await tx.bookingDiscount.create({
      data: {
        bookingId,
        userId,
        side: 'chef',
        source: grant.source,
        kind: 'commission',
        value: grant.value,
        amountCents: Math.round((commission * grant.value) / 10_000),
        promoCodeId: grant.promoCodeId,
        referralId: grant.referralId,
        grantId: grant.id,
        newcomer: grant.source !== 'referral_sponsor',
      },
    });
    await tx.booking.update({
      where: { id: bookingId },
      data: { commissionReliefBps: grant.value },
    });
    // The first prestation of a batch cooker someone brought: once paid, it settles.
    if (grant.source === 'referral_referee' && grant.referralId) {
      await tx.referral.update({ where: { id: grant.referralId }, data: { bookingId } });
    }
  }

  private async sponsorReliefThatMonth(tx: CodesDb, userId: string, startsAt: Date) {
    const used = await tx.bookingDiscount.count({
      where: {
        userId,
        side: 'chef',
        source: 'referral_sponsor',
        ...LIVE,
        booking: {
          startsAt: { gte: parisMonthOf(startsAt), lt: parisMonthOf(startsAt, 1) },
        },
      },
    });
    return used > 0;
  }

  /**
   * The code of a candidature: a batch cooker's own, or a campaign for new batch
   * cookers. What it gives waits for their first prestation.
   */
  async checkChefCode(typed: string): Promise<string> {
    await this.attempts.assertAllowed(null);
    try {
      return (await this.readChefCode(this.prisma, typed)).code;
    } catch (error) {
      if (isInvalidCode(error)) await this.attempts.failed(null);
      throw error;
    }
  }

  async redeemChefCode(tx: CodesDb, userId: string, typed: string): Promise<void> {
    const found = await this.readChefCode(tx, typed);
    if (found.promo) {
      const taken = await tx.promoCode.updateMany({
        where: { id: found.promo.id, usedCount: { lt: tx.promoCode.fields.maxUses } },
        data: { usedCount: { increment: 1 } },
      });
      if (taken.count !== 1) throw codeRefused('CODE_NOT_VALID');
      await tx.codeGrant.create({
        data: {
          userId,
          side: 'chef',
          source: 'campaign',
          kind: 'commission',
          value: found.promo.value,
          promoCodeId: found.promo.id,
        },
      });
      return;
    }
    const rates = await referralRatesInForce(tx);
    const today = parisToday();
    const refereeBps = rateOn(rates, 'chefReferee', today);
    const referral = await tx.referral.create({
      data: {
        sponsorUserId: found.sponsorUserId!,
        sponsorRole: 'chef',
        refereeUserId: userId,
        refereeRole: 'chef',
        refereeBps,
        sponsorBps: rateOn(rates, 'chefSponsor', today),
      },
      select: { id: true },
    });
    await tx.codeGrant.create({
      data: {
        userId,
        side: 'chef',
        source: 'referral_referee',
        kind: 'commission',
        value: refereeBps,
        referralId: referral.id,
      },
    });
  }

  private async readChefCode(db: CodesDb, typed: string) {
    const input = readCode(typed);
    if (input.type !== 'promo') throw codeRefused('CODE_FORMAT');
    const [promo, online] = await Promise.all([
      db.promoCode.findUnique({ where: { code: input.code } }),
      codesOnline(db),
    ]);
    if (promo) {
      if (
        !online.promo ||
        promo.archivedAt ||
        promo.audience !== 'new_chefs' ||
        promoState(promo, parisToday()) !== 'active'
      ) {
        throw codeRefused('CODE_NOT_VALID');
      }
      return { code: input.code, promo };
    }
    const owner = await db.referralCode.findUnique({
      where: { code: input.code },
      select: { user: { select: { id: true, role: true, deletedAt: true } } },
    });
    if (!online.referral || owner?.user.role !== 'chef' || owner.user.deletedAt) {
      throw codeRefused('CODE_NOT_VALID');
    }
    return { code: input.code, promo: null, sponsorUserId: owner.user.id };
  }

  // ── Back to where it was ──────────────────────────────────────────────────

  /** The booking is cancelled: its codes and reductions can be used again. */
  async release(tx: CodesDb, bookingId: string, now = new Date()): Promise<void> {
    const discounts = await tx.bookingDiscount.findMany({
      where: { bookingId, ...LIVE },
    });
    for (const discount of discounts) {
      const moved = await tx.bookingDiscount.updateMany({
        where: { id: discount.id, ...LIVE },
        data: { releasedAt: now },
      });
      if (moved.count !== 1) continue;
      if (discount.grantId) {
        await tx.codeGrant.updateMany({
          where: { id: discount.grantId },
          data: { usedAt: null },
        });
      } else if (discount.promoCodeId) {
        await tx.promoCode.updateMany({
          where: { id: discount.promoCodeId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      }
      if (discount.source !== 'referral_referee' || !discount.referralId) continue;
      if (discount.side === 'chef') {
        await tx.referral.updateMany({
          where: { id: discount.referralId, status: 'pending', bookingId },
          data: { bookingId: null },
        });
        continue;
      }
      // A client's first session did not happen: they can still be brought by someone.
      const pending = await tx.referral.count({
        where: { id: discount.referralId, status: 'pending' },
      });
      if (pending) {
        await tx.bookingDiscount.updateMany({
          where: { referralId: discount.referralId },
          data: { referralId: null },
        });
        await tx.referral.delete({ where: { id: discount.referralId } });
      }
    }
  }

  // ── Reading a code ────────────────────────────────────────────────────────

  private async read(
    db: CodesDb,
    context: ReductionContext,
    typed: string,
  ): Promise<ClientReduction> {
    const input = readCode(typed);
    if (input.type !== 'promo') throw codeRefused('CODE_FORMAT');
    // The former invoicing has the batch cooker sell: a reduction would cost them.
    if (legacyInvoicingEnabled(this.config)) throw codeRefused('CODE_NOT_VALID');
    const [promo, newcomer, online] = await Promise.all([
      db.promoCode.findUnique({ where: { code: input.code } }),
      this.isNewcomer(db, context),
      codesOnline(db),
    ]);
    if (!(promo ? online.promo : online.referral)) throw codeRefused('CODE_NOT_VALID');
    if (promo) return this.readPromo(db, context, promo, newcomer);

    const owner = await db.referralCode.findUnique({
      where: { code: input.code },
      select: { user: { select: { id: true, role: true, deletedAt: true } } },
    });
    if (!owner || owner.user.deletedAt || owner.user.role === 'admin') {
      throw codeRefused('CODE_NOT_VALID');
    }
    if (owner.user.id === context.clientId) throw codeRefused('CODE_IS_YOURS');
    const known = await db.referral.count({ where: { refereeUserId: context.clientId } });
    if (!newcomer || known) throw codeRefused('CODE_NEW_CLIENTS_ONLY');
    const sponsorRole = owner.user.role === 'chef' ? 'chef' : 'client';
    if (sponsorRole === 'client') await this.assertShowcase(db, context);

    const rates = await referralRatesInForce(db);
    const today = parisToday();
    const value = rateOn(rates, 'clientReferee', today);
    if (value <= 0) throw codeRefused('CODE_NOT_VALID');
    return {
      source: 'referral_referee',
      kind: 'percent',
      value,
      code: input.code,
      amountCents: discountCents({ kind: 'percent', value }, context.grossTtcCents),
      newcomer: true,
      referral: {
        sponsorUserId: owner.user.id,
        sponsorRole,
        sponsorBps: rateOn(
          rates,
          sponsorRole === 'chef' ? 'chefSponsor' : 'clientSponsor',
          today,
        ),
      },
    };
  }

  private async readPromo(
    db: CodesDb,
    context: ReductionContext,
    promo: Prisma.PromoCodeGetPayload<object>,
    newcomer: boolean,
  ): Promise<ClientReduction> {
    if (
      promo.archivedAt ||
      promo.audience === 'new_chefs' ||
      promoState(promo, parisToday()) !== 'active'
    ) {
      throw codeRefused('CODE_NOT_VALID');
    }
    if (promo.maxPerPerson !== null) {
      const used = await db.bookingDiscount.count({
        where: { promoCodeId: promo.id, userId: context.clientId, ...LIVE },
      });
      if (used >= promo.maxPerPerson) throw codeRefused('CODE_NOT_VALID');
    }
    if (promo.audience === 'new_clients' && !newcomer) {
      throw codeRefused('CODE_NEW_CLIENTS_ONLY');
    }
    if (
      (promo.chefProfileId && promo.chefProfileId !== context.chefProfileId) ||
      (promo.city && !sameCity(promo.city, context.addressCity))
    ) {
      throw codeRefused('CODE_NOT_HERE');
    }
    await this.assertShowcase(db, context);
    const minOrderCents = minOrderOf(promo);
    if (context.grossTtcCents < minOrderCents) {
      throw codeRefused('CODE_MIN_ORDER', { minOrderCents });
    }
    return {
      source: 'campaign',
      kind: promo.kind,
      value: promo.value,
      code: promo.code,
      amountCents: discountCents(promo, context.grossTtcCents),
      newcomer,
      promoCodeId: promo.id,
    };
  }

  /** The oldest reduction waiting for this client: theirs as a sponsor, or the team's. */
  private async waiting(
    db: CodesDb,
    context: ReductionContext,
  ): Promise<ClientReduction | null> {
    if (legacyInvoicingEnabled(this.config)) return null;
    const grant = await db.codeGrant.findFirst({
      where: { userId: context.clientId, side: 'client', usedAt: null },
      orderBy: { createdAt: 'asc' },
      include: { promoCode: { select: { code: true } } },
    });
    if (!grant || context.grossTtcCents < minOrderOf(grant)) return null;
    if (await this.isOwnClient(db, context)) return null;
    return {
      source: grant.source,
      kind: grant.kind,
      value: grant.value,
      code: grant.promoCode?.code ?? null,
      amountCents: discountCents(grant, context.grossTtcCents),
      newcomer: false,
      promoCodeId: grant.promoCodeId ?? undefined,
      grantId: grant.id,
      referralId: grant.referralId,
    };
  }

  /** No other booking that stands: cancelled ones never happened. */
  private async isNewcomer(db: CodesDb, context: ReductionContext): Promise<boolean> {
    const others = await db.booking.count({
      where: {
        clientId: context.clientId,
        status: { not: 'cancelled' },
        ...(context.bookingId && { id: { not: context.bookingId } }),
      },
    });
    return others === 0;
  }

  private async isOwnClient(db: CodesDb, context: ReductionContext): Promise<boolean> {
    const { chefProfileId, clientId } = context;
    return (await db.chefOwnClient.count({ where: { chefProfileId, clientId } })) > 0;
  }

  /** Codes are for the clients the showcase brings (MajorD, 23/12). */
  private async assertShowcase(db: CodesDb, context: ReductionContext): Promise<void> {
    if (await this.isOwnClient(db, context)) throw codeRefused('CODE_OWN_CLIENT');
  }
}
