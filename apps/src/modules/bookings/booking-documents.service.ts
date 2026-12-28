import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { AuditService } from '../../common/audit/audit.service';
import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { DAY_MS } from '../../common/paris-time';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { netReceivedCents } from '../payments/payment-settlement';
import { CHEF_LEGAL_SELECT } from '../users/chef-legal.views';
import { UsersService } from '../users/users.service';
import { BookingWithdrawalsService } from './booking-withdrawals.service';
import { BookingsMailer, type MailFile } from './bookings.mailer';
import { upheldPart } from '../groceries/domain/groceries.rules';
import { bookingDocuments, type BookingDocumentKind } from './bookings.views';
import * as documents from './contract-documents';
import { withdrawalDeadline } from './domain/withdrawal.rules';

/** A contract or an acknowledgement not sent within a week is left to support. */
const RETRY_WINDOW_MS = 7 * DAY_MS;
/** Bookings handled per run: each sends an email with two PDFs. */
const BATCH = 20;

const CONTRACT_SELECT = {
  id: true,
  reference: true,
  status: true,
  startsAt: true,
  timeSlot: true,
  persons: true,
  addressLine: true,
  addressCity: true,
  addressPostalCode: true,
  priceCents: true,
  amountTtc: true,
  createdAt: true,
  concludedAt: true,
  contractVersion: true,
  deboursMandateAcceptedAt: true,
  earlyExecutionRequestedAt: true,
  withdrawnAt: true,
  withdrawalDueCents: true,
  client: { select: { email: true, fullName: true } },
  chefProfile: { select: { displayName: true, ...CHEF_LEGAL_SELECT } },
  serviceOffer: { select: { name: true } },
  quote: {
    select: {
      title: true,
      offers: { where: { status: 'accepted' }, take: 1, select: { conditions: true } },
    },
  },
  bookingMeals: { select: { meal: { select: { name: true } } } },
  shoppingList: {
    select: {
      // The day of the final list, which the mandate refers to (MajorD 06/12).
      finalSentAt: true,
    },
  },
  // Recettes lot 6: the Budget and the hold on the mandate, the relevé de débours.
  groceryRun: {
    select: {
      budgetCents: true,
      mandateVersion: true,
      cardBrand: true,
      cardLast4: true,
      holdPlacedAt: true,
      holdExpiresAt: true,
      receiptsSubmittedAt: true,
      cancelledAt: true,
      capturedCents: true,
      capturedAt: true,
      receipts: {
        select: { id: true, purchasedAt: true },
        orderBy: { purchasedAt: 'asc' },
      },
      lines: { orderBy: { createdAt: 'asc' } },
    },
  },
} satisfies Prisma.BookingSelect;

type ContractRow = Prisma.BookingGetPayload<{ select: typeof CONTRACT_SELECT }>;

const addressOf = (b: ContractRow) =>
  [b.addressLine, [b.addressPostalCode, b.addressCity].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ') || null;

/**
 * The name the client knows the batch cooker by, never their business name nor
 * SIREN (MajorD, 06/12): the client contracts with Lab's Food.
 */
const chefNameOf = (b: ContractRow) => b.chefProfile.displayName;

/**
 * The contract on a durable medium (CGV art. 2.4, 5.2): its documents, downloadable
 * from the client's space, and the email that carries them once it is concluded.
 */
@Injectable()
export class BookingDocumentsService {
  private readonly logger = new Logger(BookingDocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly mailer: BookingsMailer,
    private readonly withdrawals: BookingWithdrawalsService,
    private readonly audit: AuditService,
  ) {}

  /** `GET /me/bookings/{id}/documents/{kind}`: one of the booking's documents. */
  async file(clerkUserId: string, id: string, kind: BookingDocumentKind) {
    const client = await this.users.ensurePersistedFromClerk(clerkUserId);
    return this.fileWhere({ id, clientId: client.id }, kind);
  }

  /**
   * `GET /admin/bookings/{id}/documents/{kind}` (MajorD 06/12): the same documents
   * for the team, a revoked mandate included, which then reads « Mandat révoqué ».
   */
  fileForAdmin(id: string, kind: BookingDocumentKind) {
    return this.fileWhere({ id }, kind);
  }

  private async fileWhere(where: Prisma.BookingWhereInput, kind: BookingDocumentKind) {
    const booking = await this.prisma.booking.findFirst({
      where,
      select: CONTRACT_SELECT,
    });
    if (!booking) {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    const listed = bookingDocuments(booking).find((doc) => doc.kind === kind);
    if (!listed) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'This booking has no such document.',
      });
    }
    return { filename: listed.filename, bytes: await this.render(kind, booking) };
  }

  /**
   * Sends the contract of each booking concluded under the CGV V1, once: claimed,
   * then given back if the email did not go. Also retries the withdrawal
   * acknowledgements that did not go at the time.
   */
  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'bookings-contract-mail' })
  @MonitoredCron('bookings-contract-mail', {
    checkinMargin: 5,
    maxRuntime: 5,
    failureIssueThreshold: 3,
  })
  async sendContracts(
    now: Date = new Date(),
  ): Promise<{ sent: number; acknowledged: number }> {
    const started = Date.now();
    const since = new Date(now.getTime() - RETRY_WINDOW_MS);
    try {
      const failed = (error: unknown, { id }: { id: string }) =>
        this.logger.error(
          { event: 'booking.contract_mail_failed', bookingId: id },
          stackOf(error),
        );
      let pending = 0;
      const sent = await eachDue(
        ({ after, take }) =>
          this.prisma.booking.findMany({
            where: {
              id: after,
              contractVersion: { not: null },
              concludedAt: { not: null, gte: since },
              contractMailSentAt: null,
              withdrawnAt: null,
            },
            select: CONTRACT_SELECT,
            orderBy: { id: 'asc' },
            take,
          }),
        async (booking) => {
          const left = await this.sendContract(booking, now);
          if (!left) pending += 1;
          return left;
        },
        failed,
        BATCH,
      );

      const acknowledged = await eachDue(
        ({ after, take }) =>
          this.prisma.booking.findMany({
            where: { id: after, withdrawnAt: { gte: since }, withdrawalAckSentAt: null },
            select: CONTRACT_SELECT,
            orderBy: { id: 'asc' },
            take,
          }),
        async (booking) => {
          const due = booking.withdrawalDueCents;
          const paid = await netReceivedCents(this.prisma, booking.id);
          return this.withdrawals.acknowledge(booking, booking.withdrawnAt!, {
            dueCents: due,
            refundCents: due === null ? null : Math.max(0, paid - due),
          });
        },
        failed,
        BATCH,
      );

      this.logger.log({
        event: 'job.contract_mail',
        sent,
        acknowledged,
        pending,
        ms: Date.now() - started,
      });
      return { sent, acknowledged };
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.contract_mail_failed' }, stackOf(error));
      return { sent: 0, acknowledged: 0 };
    }
  }

  private async sendContract(booking: ContractRow, now: Date): Promise<boolean> {
    const claimed = await this.prisma.booking.updateMany({
      where: { id: booking.id, contractMailSentAt: null },
      data: { contractMailSentAt: now },
    });
    if (claimed.count !== 1) return false;

    try {
      const files: MailFile[] = [];
      for (const doc of bookingDocuments(booking)) {
        // The mandate is the client's to download: its CGV are in the CGV (annexe 3).
        if (doc.kind === 'debours-mandate' || doc.kind === 'groceries-statement')
          continue;
        files.push({ name: doc.filename, bytes: await this.render(doc.kind, booking) });
      }
      const { sent } = await this.mailer.contractClient({
        bookingId: booking.id,
        reference: booking.reference,
        client: booking.client,
        title: booking.quote?.title ?? booking.serviceOffer.name,
        startsAt: booking.startsAt,
        slot: booking.timeSlot,
        address: addressOf(booking),
        persons: booking.persons,
        priceCents: booking.amountTtc ?? booking.priceCents,
        conditions: booking.quote?.offers[0]?.conditions ?? null,
        chefName: chefNameOf(booking),
        withdrawalUntil: withdrawalDeadline(booking.concludedAt!),
        earlyExecution: booking.earlyExecutionRequestedAt !== null,
        files,
      });
      if (!sent) throw new Error('Brevo did not send the contract email.');
    } catch (error) {
      this.logger.error(
        { event: 'booking.contract_mail_failed', bookingId: booking.id },
        stackOf(error),
      );
      await this.prisma.booking.update({
        where: { id: booking.id },
        data: { contractMailSentAt: null },
      });
      return false;
    }

    this.logger.log({ event: 'booking.contract_mail_sent', bookingId: booking.id });
    await this.audit.record({
      actorType: 'system',
      action: 'booking.contract_sent',
      subjectType: 'booking',
      subjectId: booking.id,
      metadata: { version: booking.contractVersion },
    });
    return true;
  }

  /**
   * Recettes lot 6: the mandate PDF of a booking as it reads now, for the proof of
   * acceptance (its SHA-256 is kept on the grocery run).
   */
  async mandatePdf(bookingId: string): Promise<Buffer | null> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: CONTRACT_SELECT,
    });
    if (!booking?.deboursMandateAcceptedAt) return null;
    return this.render('debours-mandate', booking);
  }

  /** Recettes lot 6 (CGV 7.6): the relevé de débours, with its receipts. */
  private groceriesStatement(booking: ContractRow): Promise<Buffer> {
    const run = booking.groceryRun!;
    return documents.renderGroceriesStatementPdf({
      reference: booking.reference ?? booking.id,
      clientName: booking.client.fullName ?? booking.client.email,
      chefName: chefNameOf(booking),
      startsAt: booking.startsAt,
      budgetCents: run.budgetCents,
      receipts: run.receipts,
      lines: run.lines.map((line) => ({
        label: line.label,
        amountCents: line.amountCents,
        withReceipt: line.receiptId !== null,
        approved: line.clientApprovedAt !== null,
        contested: line.contestedAt !== null,
        contestedCents: line.contestedCents,
        decision: line.decision,
        upheldCents: line.decision === 'upheld' ? upheldPart(line) : null,
        refundedCents: line.refundedCents,
      })),
      capturedCents: run.capturedCents,
      capturedAt: run.capturedAt,
      refundedCents: run.lines.reduce((sum, line) => sum + line.refundedCents, 0),
    });
  }

  private async render(kind: BookingDocumentKind, booking: ContractRow): Promise<Buffer> {
    if (kind === 'cgv') return documents.cgvPdf(booking.contractVersion!);
    if (kind === 'withdrawal-form') {
      return documents.renderWithdrawalFormPdf({
        reference: booking.reference ?? booking.id,
        chefName: chefNameOf(booking),
        bookedOn: booking.createdAt,
        clientName: booking.client.fullName ?? booking.client.email,
        clientAddress: addressOf(booking),
      });
    }
    if (kind === 'groceries-statement') return this.groceriesStatement(booking);
    const run = booking.groceryRun;
    return documents.renderDeboursMandatePdf({
      reference: booking.reference ?? booking.id,
      clientName: booking.client.fullName ?? booking.client.email,
      chefName: chefNameOf(booking),
      startsAt: booking.startsAt,
      address: addressOf(booking),
      meals: booking.bookingMeals.map((line) => line.meal.name),
      listValidatedAt: booking.shoppingList?.finalSentAt ?? null,
      revokedAt: run?.cancelledAt ?? null,
      acceptedAt: booking.deboursMandateAcceptedAt!,
      version: booking.contractVersion ?? '1.0',
      groceries: run
        ? {
            budgetCents: run.budgetCents,
            mandateVersion: run.mandateVersion,
            card: run.cardLast4
              ? `${run.cardBrand ?? 'carte'} ···· ${run.cardLast4}`
              : null,
            holdPlacedAt: run.holdPlacedAt,
            holdExpiresAt: run.holdExpiresAt,
          }
        : null,
    });
  }
}
