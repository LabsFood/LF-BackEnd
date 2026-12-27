import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { COVERING_PAYMENT } from '../payments/payment-settlement';
import { NEEDS_CHEF } from '../quotes/domain/quote.rules';

/** What waits for the team, one number per queue of the console. */
export interface AdminAttention {
  /** Problems a batch cooker reported on a prestation, not decided yet. */
  openIssues: number;
  /** Custom requests nobody can answer (`GET /admin/quotes?filter=needs_chef`). */
  quotesNeedingChef: number;
  /** Grocery lines a client contested, not decided yet. */
  contestedGroceryLines: number;
  /** Bank disputes on groceries whose fault or recovery is still to settle. */
  groceryDisputes: number;
  /** Prestations URSSAF refused to pay, still owed by the client. */
  urssafRefused: number;
  /** Clients whose registration at URSSAF failed and is still to redo. */
  urssafRegistrationsFailed: number;
  /** CESU declared by a client, whose receipt nobody confirmed. */
  cesuToConfirm: number;
}

/** Refused, and nothing paid or under way since: the prestation is still owed. */
const URSSAF_REFUSED: Prisma.BookingWhereInput = {
  status: { not: 'cancelled' },
  AND: [
    {
      payments: {
        some: { method: 'avance_immediate', purpose: 'service', status: 'failed' },
      },
    },
    {
      payments: {
        none: {
          purpose: 'service',
          OR: [{ status: 'pending' }, ...COVERING_PAYMENT.OR],
        },
      },
    },
  ],
};

/**
 * The bell of the console: only counts, so that it can be read again every few minutes
 * without loading the lists behind it.
 */
@Injectable()
export class AdminAttentionService {
  constructor(private readonly prisma: PrismaService) {}

  async read(): Promise<AdminAttention> {
    const [
      openIssues,
      quotesNeedingChef,
      contestedGroceryLines,
      groceryDisputes,
      urssafRefused,
      urssafRegistrationsFailed,
      cesuToConfirm,
    ] = await Promise.all([
      this.prisma.bookingIssue.count({ where: { resolvedAt: null } }),
      this.prisma.quote.count({ where: NEEDS_CHEF }),
      this.prisma.groceryLine.count({
        where: { contestedAt: { not: null }, decision: null },
      }),
      this.prisma.groceryDispute.count({
        where: {
          OR: [{ recoveryStatus: 'pending' }, { status: 'lost', recoveryStatus: 'none' }],
        },
      }),
      this.prisma.booking.count({ where: URSSAF_REFUSED }),
      this.failedRegistrations(),
      this.prisma.cesuSettlement.count({ where: { status: 'declared' } }),
    ]);
    return {
      openIssues,
      quotesNeedingChef,
      contestedGroceryLines,
      groceryDisputes,
      urssafRefused,
      urssafRegistrationsFailed,
      cesuToConfirm,
    };
  }

  /** Not registered, and the last attempt failed (`clientState`: `registration_failed`). */
  private async failedRegistrations(): Promise<number> {
    const waiting = await this.prisma.urssafClientDossier.findMany({
      where: { urssafClientId: null },
      select: { userId: true },
    });
    if (waiting.length === 0) return 0;
    const last = await this.prisma.urssafCall.findMany({
      where: { userId: { in: waiting.map((d) => d.userId) }, operation: '010' },
      distinct: ['userId'],
      orderBy: [{ userId: 'asc' }, { at: 'desc' }],
      select: { outcome: true },
    });
    return last.filter((call) => call.outcome === 'failed').length;
  }
}
