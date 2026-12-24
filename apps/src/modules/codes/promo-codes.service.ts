import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import {
  buildPaginationMeta,
  resolvePageBounds,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto';
import { parisToday, ymd } from '../../common/paris-time';
import type { Prisma, PromoCode } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import { chefTierGridInForce, GRID_TIERS } from '../platform-settings/chef-tier-grid';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { promoState, readCode } from './domain/codes.rules';
import { EXAMPLE_SESSION_TTC_CENTS, promoGains } from './domain/promo-gains';
import type {
  CreatePromoCodeDto,
  PromoGainsQueryDto,
  UpdatePromoCodeDto,
} from './dto/codes.dto';

/** Half the total at most, like `discountCents`; a share of the commission can be all. */
const MAX_VALUE = { percent: 5_000, amount: 30_000, commission: 10_000 } as const;

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const refused = (code: string, message: string) =>
  new BadRequestException({ code, message });

type PromoRow = PromoCode & { chefProfile: { displayName: string } | null };
const WITH_CHEF = { chefProfile: { select: { displayName: true } } } as const;

/** The campaign codes of the console: created, changed, stopped, deleted. */
@Injectable()
export class PromoCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly settings: PlatformSettingsService,
  ) {}

  async list(query: PaginationQueryDto = {}, now = new Date()) {
    const bounds = resolvePageBounds(query);
    const where = { archivedAt: null };
    const [rows, total] = await Promise.all([
      this.prisma.promoCode.findMany({
        where,
        include: WITH_CHEF,
        orderBy: [{ endsOn: 'desc' }, { createdAt: 'desc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.promoCode.count({ where }),
    ]);
    const costs = await this.costs(rows.map((row) => row.id));
    return {
      data: rows.map((row) => this.view(row, costs.get(row.id), now)),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  async create(adminUserId: string, dto: CreatePromoCodeDto) {
    const code = await this.freeCode(dto.code);
    const data = {
      code,
      kind: dto.kind,
      value: dto.value,
      minOrderCents: dto.minOrderCents ?? null,
      startsOn: day(dto.startsOn),
      endsOn: day(dto.endsOn),
      maxUses: dto.maxUses,
      maxPerPerson: dto.maxPerPerson ?? null,
      audience: dto.audience,
      city: dto.city?.trim() || null,
      chefProfileId: dto.chefProfileId ?? null,
    };
    this.assertSound(data);
    const row = await this.prisma.promoCode.create({
      data: { ...data, createdByUserId: adminUserId },
      include: WITH_CHEF,
    });
    await this.log(adminUserId, 'promo_code.created', row.id, { ...dto, code });
    return this.view(row);
  }

  /** What changes counts for later bookings only: a booking keeps its own reduction. */
  async update(adminUserId: string, id: string, dto: UpdatePromoCodeDto) {
    const known = await this.find(id);
    const { code: typed, startsOn, endsOn, city, ...rest } = dto;
    const data: Prisma.PromoCodeUncheckedUpdateInput = {
      ...rest,
      ...(startsOn && { startsOn: day(startsOn) }),
      // A longer campaign that had been stopped runs again.
      ...(endsOn && { endsOn: day(endsOn), stoppedAt: null }),
      ...(city !== undefined && { city: city?.trim() || null }),
    };
    if (typed && readCode(typed).type !== 'invalid') {
      const code = readCode(typed) as { code: string };
      if (code.code !== known.code) {
        if (await this.everUsed(known)) {
          throw new ConflictException({
            code: 'PROMO_CODE_USED',
            message: 'A code someone has used keeps its name.',
          });
        }
        data.code = await this.freeCode(typed);
      }
    } else if (typed) {
      await this.freeCode(typed);
    }
    this.assertSound({ ...known, ...data } as PromoCode);
    const row = await this.prisma.promoCode.update({
      where: { id },
      data,
      include: WITH_CHEF,
    });
    await this.log(adminUserId, 'promo_code.updated', id, {
      from: Object.fromEntries(
        Object.keys(dto).map((key) => [key, known[key as keyof PromoCode] ?? null]),
      ),
      to: dto,
    });
    return this.view(row, (await this.costs([id])).get(id));
  }

  async stop(adminUserId: string, id: string, now = new Date()) {
    await this.find(id);
    const row = await this.prisma.promoCode.update({
      where: { id },
      data: { stoppedAt: now },
      include: WITH_CHEF,
    });
    await this.log(adminUserId, 'promo_code.stopped', id, {});
    return this.view(row, (await this.costs([id])).get(id), now);
  }

  /** Used once, it is only hidden: bookings and invoices refer to it. */
  async remove(adminUserId: string, id: string, now = new Date()): Promise<void> {
    const row = await this.find(id);
    if (await this.everUsed(row)) {
      await this.prisma.promoCode.update({
        where: { id },
        data: { archivedAt: now, stoppedAt: row.stoppedAt ?? now },
      });
    } else {
      await this.prisma.promoCode.delete({ where: { id } });
    }
    await this.log(adminUserId, 'promo_code.deleted', id, { code: row.code });
  }

  /** « Qui gagne quoi »: one session and the whole campaign, per tier. */
  async gains(query: PromoGainsQueryDto) {
    const [grid, platformBps] = await Promise.all([
      chefTierGridInForce(this.prisma),
      this.settings.commissionBps(),
    ]);
    const vatRateBps = saleVatRateBps(this.config);
    const of = (bps: number) => promoGains(query, bps, vatRateBps);
    return {
      sessionTtcCents: EXAMPLE_SESSION_TTC_CENTS,
      vatRateBps,
      /** The grid switched off: one commission for everyone, no tier to compare. */
      tiers: grid.active
        ? GRID_TIERS.map((tier) => ({
            tier,
            ...of(grid.tiers[tier].showcaseCommissionBps),
          }))
        : [{ tier: null, ...of(platformBps) }],
    };
  }

  /** The figures over the list: this month, cancelled bookings left out. */
  async stats(now = new Date()) {
    const today = parisToday(now);
    const since = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const recent = { createdAt: { gte: since } };
    const live = { ...recent, releasedAt: null };
    const [codes, newClients, newChefs, sums] = await Promise.all([
      this.prisma.bookingDiscount.count({ where: { ...live, code: { not: null } } }),
      this.prisma.bookingDiscount.count({
        where: { ...live, side: 'client', newcomer: true },
      }),
      this.prisma.codeGrant.count({
        where: { ...recent, side: 'chef', source: { not: 'referral_sponsor' } },
      }),
      this.prisma.bookingDiscount.groupBy({
        by: ['side'],
        where: live,
        _sum: { amountCents: true },
      }),
    ]);
    const sum = (side: string) =>
      sums.find((row) => row.side === side)?._sum.amountCents ?? 0;
    return {
      since: ymd(since),
      codesUsed: codes + newChefs,
      newClients,
      newChefs,
      costHtCents: htOf(sum('client'), saleVatRateBps(this.config)) + sum('chef'),
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async find(id: string): Promise<PromoCode> {
    const row = await this.prisma.promoCode.findUnique({ where: { id } });
    if (!row || row.archivedAt) {
      throw new NotFoundException({
        code: 'PROMO_CODE_NOT_FOUND',
        message: 'No such promo code.',
      });
    }
    return row;
  }

  private async everUsed(row: PromoCode): Promise<boolean> {
    if (row.usedCount > 0) return true;
    const where = { promoCodeId: row.id };
    const [discounts, grants] = await Promise.all([
      this.prisma.bookingDiscount.count({ where }),
      this.prisma.codeGrant.count({ where }),
    ]);
    return discounts + grants > 0;
  }

  /** The code as it is kept, once nobody else has it. */
  private async freeCode(typed: string): Promise<string> {
    const input = readCode(typed);
    if (input.type !== 'promo') {
      throw refused('PROMO_CODE_FORMAT', 'A code is 4 to 24 letters, digits or dashes.');
    }
    const { code } = input;
    const [promo, referral] = await Promise.all([
      this.prisma.promoCode.count({ where: { code } }),
      this.prisma.referralCode.count({ where: { code } }),
    ]);
    if (promo + referral) {
      throw new ConflictException({
        code: 'PROMO_CODE_TAKEN',
        message: 'This code already exists, or did.',
      });
    }
    return code;
  }

  private assertSound(
    promo: Pick<
      PromoCode,
      'kind' | 'value' | 'startsOn' | 'endsOn' | 'audience' | 'city' | 'chefProfileId'
    >,
  ): void {
    if (promo.endsOn < promo.startsOn) {
      throw refused('PROMO_CODE_DATES', 'The last day is before the first one.');
    }
    if (promo.value > MAX_VALUE[promo.kind]) {
      throw refused('PROMO_CODE_VALUE', 'The reduction is too large.');
    }
    if ((promo.kind === 'commission') !== (promo.audience === 'new_chefs')) {
      throw refused(
        'PROMO_CODE_AUDIENCE',
        'A share of the commission is for new batch cookers, and only that is.',
      );
    }
    if (promo.audience === 'new_chefs' && (promo.city || promo.chefProfileId)) {
      throw refused(
        'PROMO_CODE_AUDIENCE',
        'A code for new batch cookers has neither town nor batch cooker.',
      );
    }
  }

  private async costs(ids: string[]) {
    const where = { promoCodeId: { in: ids }, releasedAt: null };
    const [all, newcomers] = await Promise.all([
      this.prisma.bookingDiscount.groupBy({
        by: ['promoCodeId'],
        where,
        _sum: { amountCents: true },
      }),
      this.prisma.bookingDiscount.groupBy({
        by: ['promoCodeId'],
        where: { ...where, newcomer: true, side: 'client' },
        _count: true,
      }),
    ]);
    return new Map(
      all.map((row) => [
        row.promoCodeId!,
        {
          cents: row._sum.amountCents ?? 0,
          newcomers:
            newcomers.find((n) => n.promoCodeId === row.promoCodeId)?._count ?? 0,
        },
      ]),
    );
  }

  private view(
    row: PromoRow,
    cost: { cents: number; newcomers: number } | undefined = undefined,
    now = new Date(),
  ) {
    const forChefs = row.audience === 'new_chefs';
    const cents = cost?.cents ?? 0;
    return {
      id: row.id,
      code: row.code,
      kind: row.kind,
      value: row.value,
      minOrderCents: row.minOrderCents,
      startsOn: ymd(row.startsOn),
      endsOn: ymd(row.endsOn),
      maxUses: row.maxUses,
      maxPerPerson: row.maxPerPerson,
      audience: row.audience,
      city: row.city,
      chef: row.chefProfileId
        ? { id: row.chefProfileId, displayName: row.chefProfile?.displayName ?? '' }
        : null,
      state: promoState(row, parisToday(now)),
      stoppedAt: row.stoppedAt,
      usedCount: row.usedCount,
      /** New clients, or new batch cookers for a code of theirs. */
      newcomers: forChefs ? row.usedCount : (cost?.newcomers ?? 0),
      costHtCents: forChefs ? cents : htOf(cents, saleVatRateBps(this.config)),
      /** Null for batch cookers: their commission is let off, no VAT moves. */
      costTtcCents: forChefs ? null : cents,
    };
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
      subjectType: 'promo_code',
      subjectId,
      metadata,
    });
  }
}
