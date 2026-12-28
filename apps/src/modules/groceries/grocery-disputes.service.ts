import { parisMonthStart } from '../../common/paris-time';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type Stripe from 'stripe';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { GroceriesStripe } from './groceries-stripe';

/**
 * What the team follows: the runs, the bank disputes and who bears them, and the batch
 * cooker's monthly statement.
 */
@Injectable()
export class GroceryDisputesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly stripe: GroceriesStripe,
    private readonly audit: AuditService,
  ) {}

  /**
   * `GET /admin/groceries`: the courses side of the money (motif « courses »), one row
   * per prestation, the most recent first.
   */
  async listRuns(status?: string) {
    const runs = await this.prisma.groceryRun.findMany({
      where: status ? { status: status as never } : {},
      orderBy: { updatedAt: 'desc' },
      include: {
        lines: { select: { refundedCents: true, contestedAt: true, decision: true } },
        disputes: { select: { status: true, recoveryStatus: true } },
        booking: {
          select: {
            id: true,
            reference: true,
            startsAt: true,
            client: { select: { fullName: true, email: true } },
            chefProfile: { select: { id: true, displayName: true } },
          },
        },
      },
    });
    return runs.map((run) => ({
      id: run.id,
      purpose: 'courses' as const,
      status: run.status,
      budgetCents: run.budgetCents,
      holdPlacedAt: run.holdPlacedAt,
      holdExpiresAt: run.holdExpiresAt,
      holdFailureCode: run.holdFailureCode,
      receiptsTotalCents: run.receiptsTotalCents,
      capturedCents: run.capturedCents,
      capturedAt: run.capturedAt,
      refundedCents: run.lines.reduce((sum, line) => sum + line.refundedCents, 0),
      openContests: run.lines.filter((line) => line.contestedAt && !line.decision).length,
      disputes: run.disputes.length,
      disputesToRecover: run.disputes.filter(
        (d) =>
          d.recoveryStatus === 'pending' ||
          (d.status === 'lost' && d.recoveryStatus === 'none'),
      ).length,
      instantPayout: run.instantPayout,
      booking: {
        id: run.booking.id,
        reference: run.booking.reference,
        startsAt: run.booking.startsAt,
        clientName: run.booking.client.fullName ?? run.booking.client.email,
        chefProfileId: run.booking.chefProfile.id,
        chefName: run.booking.chefProfile.displayName,
      },
    }));
  }

  /** `GET /admin/groceries/disputes`: the chargebacks on groceries, newest first. */
  async listDisputes() {
    return this.prisma.groceryDispute.findMany({
      orderBy: { openedAt: 'desc' },
      include: {
        groceryRun: {
          select: {
            booking: {
              select: {
                id: true,
                reference: true,
                chefProfile: { select: { displayName: true } },
              },
            },
          },
        },
      },
    });
  }

  /** `charge.dispute.*` on a courses payment: Lab's Food bears it while it is open. */
  async handleDispute(
    type: 'created' | 'closed',
    dispute: Stripe.Dispute,
  ): Promise<boolean> {
    const intentId =
      typeof dispute.payment_intent === 'string'
        ? dispute.payment_intent
        : dispute.payment_intent?.id;
    if (!intentId) return false;
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId: intentId },
    });
    if (payment?.purpose !== 'courses') return false;
    const run = await this.prisma.groceryRun.findFirst({
      where: { bookingId: payment.bookingId },
    });
    if (!run) return false;
    if (type === 'created') {
      await this.prisma.groceryDispute.upsert({
        where: { stripeDisputeId: dispute.id },
        update: {},
        create: {
          groceryRunId: run.id,
          paymentId: payment.id,
          stripeDisputeId: dispute.id,
          amountCents: dispute.amount,
          reason: dispute.reason,
        },
      });
    } else {
      const lost = dispute.status === 'lost';
      await this.prisma.groceryDispute.updateMany({
        where: { stripeDisputeId: dispute.id },
        data: {
          status: lost ? 'lost' : dispute.status === 'won' ? 'won' : dispute.status,
          closedAt: new Date(),
          ...(lost ? {} : { recoveryStatus: 'none' }),
        },
      });
    }
    await this.audit.record({
      actorType: 'system',
      action: `groceries.dispute_${type}`,
      subjectType: 'grocery_run',
      subjectId: run.id,
      metadata: {
        stripeDisputeId: dispute.id,
        amountCents: dispute.amount,
        status: dispute.status,
      },
    });
    return true;
  }

  /** `POST /admin/groceries/disputes/{id}/fault`: who recovers a lost chargeback. */
  async declareFault(
    clerkUserId: string,
    disputeId: string,
    input: { fault: 'chef' | 'client' | 'platform'; note?: string },
  ) {
    const admin = await this.users.ensurePersistedFromClerk(clerkUserId);
    const dispute = await this.prisma.groceryDispute.findUnique({
      where: { id: disputeId },
      include: { payment: true },
    });
    if (!dispute) throw new NotFoundException('No such chargeback.');
    if (dispute.status !== 'lost') {
      throw new ConflictException({
        code: 'GROCERY_DISPUTE_OPEN',
        message:
          'Lab’s Food bears the chargeback while the bank handles it: wait for it to close.',
      });
    }
    if (dispute.fault) {
      throw new ConflictException({
        code: 'GROCERY_DISPUTE_DECIDED',
        message: 'The fault is already named.',
      });
    }
    let recoveryStatus = 'written_off';
    let recoveryReference: string | null = null;
    let recoveredAt: Date | null = null;
    if (input.fault === 'chef') {
      const reversal = await this.stripe.reverseTransfer({
        intentId: dispute.payment.stripePaymentIntentId!,
        amountCents: dispute.amountCents,
        key: dispute.id,
      });
      recoveryStatus = 'recovered';
      recoveryReference = reversal.id;
      recoveredAt = new Date();
    } else if (input.fault === 'client') {
      // Recovered by hand (a new payment, or a collection): the admin records it after.
      recoveryStatus = 'pending';
    }
    await this.prisma.groceryDispute.update({
      where: { id: dispute.id },
      data: {
        fault: input.fault,
        faultDeclaredAt: new Date(),
        faultDeclaredById: admin.id,
        recoveryStatus,
        recoveryReference,
        recoveredAt,
        notes: input.note?.trim() || dispute.notes,
      },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'groceries.dispute_fault',
      subjectType: 'grocery_dispute',
      subjectId: dispute.id,
      metadata: { fault: input.fault, amountCents: dispute.amountCents, recoveryStatus },
    });
    return this.prisma.groceryDispute.findUniqueOrThrow({ where: { id: dispute.id } });
  }

  /** `POST /admin/groceries/disputes/{id}/recovered`: the client paid it back. */
  async markRecovered(clerkUserId: string, disputeId: string, reference: string) {
    const admin = await this.users.ensurePersistedFromClerk(clerkUserId);
    const updated = await this.prisma.groceryDispute.updateMany({
      where: { id: disputeId, recoveryStatus: 'pending' },
      data: {
        recoveryStatus: 'recovered',
        recoveryReference: reference.trim(),
        recoveredAt: new Date(),
      },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        code: 'GROCERY_DISPUTE_NOT_PENDING',
        message: 'This chargeback is not waiting to be recovered from the client.',
      });
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'groceries.dispute_recovered',
      subjectType: 'grocery_dispute',
      subjectId: disputeId,
    });
    return this.prisma.groceryDispute.findUniqueOrThrow({ where: { id: disputeId } });
  }

  /** `GET /me/chef/groceries/statement?month=YYYY-MM`: the month's reimbursements. */
  async chefStatement(clerkUserId: string, month: string) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const [year, mon] = month.split('-').map(Number);
    const start = parisMonthStart(year, mon);
    const end = parisMonthStart(year, mon, 1);
    const runs = await this.prisma.groceryRun.findMany({
      where: {
        booking: { chefProfileId: chef.chefProfileId },
        capturedAt: { gte: start, lt: end },
      },
      include: {
        booking: { select: { id: true, reference: true, startsAt: true } },
        lines: true,
      },
      orderBy: { capturedAt: 'asc' },
    });
    const rows = runs.map((run) => {
      const refunded = run.lines.reduce((sum, line) => sum + line.refundedCents, 0);
      const fee = run.instantPayout ? (run.instantPayoutFeeCents ?? 0) : 0;
      return {
        bookingId: run.booking.id,
        reference: run.booking.reference,
        startsAt: run.booking.startsAt,
        capturedAt: run.capturedAt,
        capturedCents: run.capturedCents ?? 0,
        refundedCents: refunded,
        instantPayoutFeeCents: fee,
        reimbursedCents: (run.capturedCents ?? 0) - refunded - fee,
      };
    });
    const sum = (key: keyof (typeof rows)[number]) =>
      rows.reduce((total, row) => total + (row[key] as number), 0);
    return {
      month,
      // Débours: never commissioned, never declared as earnings (DAC7).
      commissionCents: 0,
      rows,
      totals: {
        capturedCents: sum('capturedCents'),
        refundedCents: sum('refundedCents'),
        instantPayoutFeeCents: sum('instantPayoutFeeCents'),
        reimbursedCents: sum('reimbursedCents'),
      },
    };
  }
}
