import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { GroceryRun } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { KycStorageService } from '../chef-onboarding/services/kyc-storage.service';
import { groceriesInForce } from '../platform-settings/groceries';
import { groceryLineNotFound, groceryReceiptsSent } from './domain/groceries.errors';
import {
  captureAmount,
  contestRefusal,
  depositDeadlines,
  instantPayoutFee,
  LineInput,
  receiptsRefusal,
  refundDue,
  upheldRefusal,
  RunStatus,
} from './domain/groceries.rules';
import { GroceriesStripe } from './groceries-stripe';
import { GroceriesAccessService } from './groceries-access.service';

const receiptPrefix = (bookingId: string) => `grocery-receipts/${bookingId}`;

const RECEIPT = 'receipt';

/**
 * The receipts the batch cooker sends, and each line the client approves or contests.
 */
@Injectable()
export class GroceryReceiptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: GroceriesStripe,
    private readonly receipts: KycStorageService,
    private readonly audit: AuditService,
    private readonly groceries: GroceriesAccessService,
  ) {}

  /** `POST /chef-missions/{id}/groceries/receipts/upload-url`: a receipt photo. */
  async receiptUploadUrl(
    clerkUserId: string,
    bookingId: string,
    input: { contentType: string; sizeBytes: number },
  ) {
    const { booking } = await this.groceries.as('chef', clerkUserId, bookingId);
    await this.groceries.runOrThrow(booking.id);
    const upload = await this.receipts.createUploadUrl(
      receiptPrefix(booking.id),
      RECEIPT,
      input.contentType,
      input.sizeBytes,
    );
    // Never the storage path: the deposit names the photo by its upload id.
    return {
      uploadId: upload.uploadId,
      method: upload.method,
      url: upload.url,
      headers: upload.headers,
      expiresAt: upload.expiresAt,
    };
  }

  /**
   * `POST /chef-missions/{id}/groceries/receipts`: the one deposit, within 24 h of the
   * purchase. A total above the Budget is refused (the gap stays with the chef); a line
   * without a receipt is kept but not reimbursed unless the client agrees.
   */
  async submitReceipts(
    clerkUserId: string,
    bookingId: string,
    input: {
      receipts: { uploadId: string; purchasedAt: Date }[];
      lines: LineInput[];
      instantPayout?: boolean;
    },
  ) {
    const { booking, role } = await this.groceries.as('chef', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const now = new Date();
    const rules = this.groceries.rulesOf(run);
    // A safety capture took the whole Budget before any receipt: the deposit still opens.
    const status: RunStatus =
      run.status === 'captured' && run.safetyCapture && !run.receiptsSubmittedAt
        ? 'confirmed'
        : (run.status as RunStatus);
    const refusal = receiptsRefusal({
      status,
      now,
      startsAt: booking.startsAt,
      rules,
      receipts: input.receipts,
      lines: input.lines,
    });
    if (refusal) throw refusal;

    const stored: { path: string; mimeType: string; purchasedAt: Date }[] = [];
    for (const receipt of input.receipts) {
      const path = this.receipts.buildPath(
        receiptPrefix(booking.id),
        RECEIPT,
        receipt.uploadId,
      );
      const stat = await this.receipts.statObject(path).catch(() => null);
      if (!stat) {
        throw new ConflictException({
          code: 'GROCERY_RECEIPT_MISSING',
          message: 'A receipt photo was not uploaded. Upload it, then deposit.',
          uploadId: receipt.uploadId,
        });
      }
      this.receipts.assertAcceptable(stat.mimeType, stat.sizeBytes);
      stored.push({ path, mimeType: stat.mimeType, purchasedAt: receipt.purchasedAt });
    }
    const total = input.lines.reduce((sum, line) => sum + line.amountCents, 0);
    const deadlines = depositDeadlines(now, rules);
    const settings = await groceriesInForce(this.prisma);

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.groceryRun.updateMany({
        where: { id: run.id, receiptsSubmittedAt: null },
        data: {
          ...(run.status === 'captured' ? {} : { status: 'receipts_submitted' }),
          receiptsSubmittedAt: now,
          receiptsTotalCents: total,
          captureDueAt: deadlines.captureDueAt,
          contestClosesAt: deadlines.contestClosesAt,
          instantPayout: input.instantPayout === true,
          instantPayoutFeeCents:
            input.instantPayout === true ? instantPayoutFee(total, settings) : null,
        },
      });
      if (claimed.count !== 1) throw groceryReceiptsSent();
      const ids: string[] = [];
      for (const receipt of stored) {
        const row = await tx.groceryReceipt.create({
          data: {
            groceryRunId: run.id,
            storagePath: receipt.path,
            mimeType: receipt.mimeType,
            purchasedAt: receipt.purchasedAt,
          },
        });
        ids.push(row.id);
      }
      await tx.groceryLine.createMany({
        data: input.lines.map((line) => ({
          groceryRunId: run.id,
          receiptId: line.receipt === null ? null : ids[line.receipt],
          label: line.label.trim().slice(0, 160),
          amountCents: line.amountCents,
        })),
      });
      // Lot 4's « Courses faites » follows the deposit: the step and its total.
      await tx.booking.update({
        where: { id: booking.id },
        data: {
          groceriesValidatedAt: now,
          groceriesAmountCents: total,
        },
      });
    });
    await this.groceries.tell(
      booking.clientId,
      'groceries.receipts_submitted',
      booking.id,
    );
    await this.audit.record({
      actorType: 'chef',
      actorUserId: booking.chefProfile.userId,
      action: 'groceries.receipts_submitted',
      subjectType: 'grocery_run',
      subjectId: run.id,
      metadata: { totalCents: total, receipts: stored.length, lines: input.lines.length },
    });
    // After a safety capture, the difference goes back to the client at once.
    if (run.status === 'captured' && run.safetyCapture)
      await this.refundSafetyDifference(run.id);
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /** A receipt photo for 5 minutes: to the client, the chef and the admins. */
  async receiptUrl(clerkUserId: string, bookingId: string, receiptId: string) {
    await this.groceries.access(clerkUserId, bookingId);
    const receipt = await this.prisma.groceryReceipt.findFirst({
      where: { id: receiptId, groceryRun: { bookingId } },
    });
    if (!receipt) throw new NotFoundException('No such receipt.');
    return this.receipts.createDownloadUrl(receipt.storagePath);
  }

  /** `POST /me/bookings/{id}/groceries/lines/{lineId}/approve`: a line without receipt. */
  async approveLine(clerkUserId: string, bookingId: string, lineId: string) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const line = run.lines.find((l) => l.id === lineId);
    if (!line) throw groceryLineNotFound();
    if (run.capturedAt && !run.safetyCapture) {
      throw new ConflictException({
        code: 'GROCERY_ALREADY_CHARGED',
        message: 'The groceries are already charged: this line can no longer be added.',
      });
    }
    if (line.receiptId === null && !line.clientApprovedAt) {
      await this.prisma.groceryLine.update({
        where: { id: line.id },
        data: { clientApprovedAt: new Date() },
      });
    }
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /** `POST /me/bookings/{id}/groceries/lines/{lineId}/contest`: within 48 h. */
  async contestLine(
    clerkUserId: string,
    bookingId: string,
    lineId: string,
    reason: string,
    contestedCents?: number,
  ) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    const line = run.lines.find((l) => l.id === lineId);
    if (!line) throw groceryLineNotFound();
    const refusal = contestRefusal(line, run.contestClosesAt, new Date(), contestedCents);
    if (refusal) throw refusal;
    await this.prisma.groceryLine.update({
      where: { id: line.id },
      data: {
        contestedAt: new Date(),
        contestReason: reason.trim().slice(0, 1000),
        // One article of the ticket, not the whole line (MajorD, 01/12).
        contestedCents:
          contestedCents && contestedCents < line.amountCents ? contestedCents : null,
      },
    });
    await this.groceries.tell(
      booking.chefProfile.userId,
      'groceries.line_contested',
      booking.id,
    );
    await this.audit.record({
      actorType: 'client',
      actorUserId: booking.clientId,
      action: 'groceries.line_contested',
      subjectType: 'grocery_line',
      subjectId: line.id,
      metadata: { amountCents: line.amountCents, contestedCents: contestedCents ?? null },
    });
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /**
   * `POST /admin/bookings/{id}/groceries/lines/{lineId}/decision`. Upheld before the
   * capture, the line is left out of it; after, it is refunded to the client and taken
   * back from the chef's transfer.
   */
  async decideLine(
    clerkUserId: string,
    bookingId: string,
    lineId: string,
    input: { decision: 'upheld' | 'rejected'; note?: string; upheldCents?: number },
  ) {
    const { user, booking, role } = await this.groceries.as(
      'admin',
      clerkUserId,
      bookingId,
    );
    const run = await this.groceries.runOrThrow(bookingId);
    const line = run.lines.find((l) => l.id === lineId);
    if (!line?.contestedAt) throw groceryLineNotFound();
    if (line.decision) {
      throw new ConflictException({
        code: 'GROCERY_LINE_DECIDED',
        message: 'This contest is already decided.',
      });
    }
    const upheld = input.decision === 'upheld';
    const refusal = upheld ? upheldRefusal(line, input.upheldCents) : null;
    if (refusal) throw refusal;
    // Upheld: only the article contested comes off the line, never the whole ticket.
    const upheldCents = upheld
      ? (input.upheldCents ?? line.contestedCents ?? line.amountCents)
      : null;
    const decided = await this.prisma.groceryLine.update({
      where: { id: line.id },
      data: {
        decision: input.decision,
        decidedAt: new Date(),
        decidedByUserId: user.id,
        decisionNote: input.note?.trim() || null,
        upheldCents,
      },
    });
    if (upheld && run.capturedAt) {
      await this.refundLine(run, line.id, refundDue(decided));
    }
    await this.groceries.tell(booking.clientId, 'groceries.contest_decided', booking.id);
    await this.groceries.tell(
      booking.chefProfile.userId,
      'groceries.contest_decided',
      booking.id,
    );
    await this.audit.record({
      actorType: 'admin',
      actorUserId: user.id,
      action: 'groceries.contest_decided',
      subjectType: 'grocery_line',
      subjectId: line.id,
      metadata: { decision: input.decision, amountCents: line.amountCents, upheldCents },
    });
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  private async refundLine(run: GroceryRun, lineId: string, amountCents: number) {
    if (amountCents <= 0 || !run.holdPaymentId) return;
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: run.holdPaymentId },
    });
    const refund = await this.stripe.refund({
      intentId: payment.stripePaymentIntentId!,
      amountCents,
      key: lineId,
    });
    await this.prisma.$transaction([
      this.prisma.groceryLine.update({
        where: { id: lineId },
        data: { refundedCents: { increment: amountCents }, stripeRefundId: refund.id },
      }),
      this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          refundedAmount: (payment.refundedAmount ?? 0) + amountCents,
          refundedAt: new Date(),
          status: 'partially_refunded',
        },
      }),
    ]);
  }

  /** After a safety capture, the receipts are in: the difference goes back. */
  private async refundSafetyDifference(runId: string) {
    const run = await this.prisma.groceryRun.findUniqueOrThrow({
      where: { id: runId },
      include: { lines: true },
    });
    const due = (run.capturedCents ?? 0) - captureAmount(run.lines, run.budgetCents);
    if (due <= 0 || !run.holdPaymentId) return;
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: run.holdPaymentId },
    });
    const refund = await this.stripe.refund({
      intentId: payment.stripePaymentIntentId!,
      amountCents: due,
      key: `${run.id}-safety`,
    });
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        refundedAmount: (payment.refundedAmount ?? 0) + due,
        refundedAt: new Date(),
        status: 'partially_refunded',
        metadata: { ...(payment.metadata as object), safetyRefundId: refund.id },
      },
    });
    await this.prisma.groceryRun.update({
      where: { id: run.id },
      data: { releasedCents: (run.releasedCents ?? 0) + due },
    });
  }
}
