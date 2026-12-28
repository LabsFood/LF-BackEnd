import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ISSUE_REASON_LABELS, type IssueReason } from '../bookings/dto/report-issue.dto';
import {
  clientState,
  type UrssafClientState,
} from '../payments/domain/urssaf-tracking.rules';
import { invoicesUploaded, saleVatRateBps } from '../payments/legacy-invoicing';
import type { PaymentInvoiceSnapshot } from '../payments/payment-invoice-document';
import { clientTodo, paymentVat } from './domain/client-overview.rules';

/** Rows of each list. ponytail: no paging; page a list once a client outgrows it. */
const MAX_ROWS = 200;

const PAYMENT_SELECT = {
  id: true,
  bookingId: true,
  purpose: true,
  method: true,
  status: true,
  amountTtc: true,
  refundedAmount: true,
  paidAt: true,
  createdAt: true,
  cesuSettlement: { select: { status: true } },
  chefPayout: { select: { vatRateBps: true } },
  cancellationCharge: { select: { vatRateBps: true } },
  invoice: { select: { id: true, invoiceNumber: true, snapshot: true } },
  booking: {
    select: {
      startsAt: true,
      quote: { select: { id: true } },
      sessionInvoice: { select: { invoiceNumber: true } },
    },
  },
} satisfies Prisma.PaymentSelect;
type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

/**
 * `GET /admin/clients/:id/overview`: what the console holds about one client, gathered
 * from every screen that shows a piece of it. Facts to list only: message bodies, the
 * URSSAF dossier and allergies stay behind their own routes, which audit the reads.
 */
@Injectable()
export class ClientOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async read(id: string, now = new Date()) {
    // The profile id, or the account id a booking gives, like `getClientById`.
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id }, { clientProfile: { id } }] },
      select: { id: true, email: true, archivedEmail: true, deletedAt: true },
    });
    if (!user) {
      throw new NotFoundException({
        code: 'CLIENT_NOT_FOUND',
        message: 'No client with this id.',
      });
    }
    const clientId = user.id;
    // An archived account's own column holds a placeholder.
    const email = user.deletedAt ? user.archivedEmail : user.email;

    const [
      paymentRows,
      conversationRows,
      contactMessages,
      quoteRows,
      issueRows,
      reviewRows,
      claims,
      urssaf,
    ] = await Promise.all([
      this.prisma.payment.findMany({
        where: { booking: { clientId } },
        select: PAYMENT_SELECT,
        orderBy: { createdAt: 'desc' },
        take: MAX_ROWS,
      }),
      this.prisma.conversation.findMany({
        // A thread nobody wrote in yet has nothing to show.
        where: {
          lastMessageAt: { not: null },
          OR: [{ clientId }, { supportUserId: clientId }],
        },
        select: {
          id: true,
          type: true,
          lastMessageAt: true,
          adminUnreadCount: true,
          contactFlaggedAt: true,
          chefProfile: { select: { displayName: true } },
        },
        orderBy: { lastMessageAt: 'desc' },
        take: MAX_ROWS,
      }),
      // The senders of the contact forms have no account: only the address links them.
      email
        ? this.prisma.contactMessage.findMany({
            where: { email: { equals: email, mode: 'insensitive' } },
            select: { id: true, subject: true, status: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: MAX_ROWS,
          })
        : [],
      this.prisma.quote.findMany({
        where: { clientId },
        select: {
          id: true,
          title: true,
          persons: true,
          status: true,
          assignedChefUserId: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_ROWS,
      }),
      this.prisma.bookingIssue.findMany({
        where: { booking: { clientId } },
        select: {
          id: true,
          bookingId: true,
          reason: true,
          resolution: true,
          resolvedAt: true,
          createdAt: true,
          booking: {
            select: {
              startsAt: true,
              chefProfile: { select: { displayName: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_ROWS,
      }),
      this.prisma.review.findMany({
        where: { authorId: clientId },
        select: {
          id: true,
          rating: true,
          status: true,
          reportedAt: true,
          moderatedAt: true,
          createdAt: true,
          chefProfile: { select: { displayName: true } },
          booking: { select: { startsAt: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_ROWS,
      }),
      this.prisma.bookingCancellationCharge.findMany({
        where: { booking: { clientId }, status: 'due', holdUntil: { gt: now } },
        select: { bookingId: true, cancelledAt: true },
      }),
      this.urssaf(clientId),
    ]);

    const chefNames = await this.chefNames(quoteRows.map((q) => q.assignedChefUserId));
    const conversations = conversationRows.map((c) => ({
      id: c.id,
      type: c.type,
      chefName: c.chefProfile?.displayName ?? null,
      lastMessageAt: c.lastMessageAt,
      unread: c.adminUnreadCount > 0,
      flagged: c.contactFlaggedAt !== null,
    }));

    return {
      userId: clientId,
      todo: clientTodo({
        invoicesUploaded: invoicesUploaded(this.config),
        payments: paymentRows.map((p) => ({
          id: p.id,
          bookingId: p.bookingId,
          purpose: p.purpose,
          method: p.method,
          status: p.status,
          sessionAt: p.booking.startsAt,
          hasSessionInvoice: p.booking.sessionInvoice !== null,
          cesuStatus: p.cesuSettlement?.status ?? null,
          createdAt: p.createdAt,
        })),
        conversations,
        contactMessages,
        quotes: quoteRows.map((q) => ({ ...q, hasChef: q.assignedChefUserId !== null })),
        issues: issueRows,
        reviews: reviewRows.map((r) => ({
          id: r.id,
          reportPendingSince: r.moderatedAt ? null : r.reportedAt,
        })),
        claims,
      }),
      payments: paymentRows
        .map((p) => this.paymentView(p))
        .sort((a, b) => b.at.getTime() - a.at.getTime()),
      conversations,
      contactMessages,
      quotes: quoteRows.map(({ assignedChefUserId, ...q }) => ({
        ...q,
        chefName: chefNames.get(assignedChefUserId ?? '') ?? null,
      })),
      issues: issueRows.map((i) => ({
        id: i.id,
        bookingId: i.bookingId,
        reasonLabel: ISSUE_REASON_LABELS[i.reason as IssueReason] ?? i.reason,
        chefName: i.booking.chefProfile.displayName,
        sessionAt: i.booking.startsAt,
        createdAt: i.createdAt,
        resolution: i.resolution,
        resolvedAt: i.resolvedAt,
      })),
      reviews: reviewRows.map((r) => ({
        id: r.id,
        rating: r.rating,
        status: r.status,
        reportPending: r.reportedAt !== null && r.moderatedAt === null,
        chefName: r.chefProfile.displayName,
        sessionAt: r.booking.startsAt,
        createdAt: r.createdAt,
      })),
      urssaf,
    };
  }

  private paymentView(p: PaymentRow) {
    const session = p.purpose === 'service' ? p.booking.sessionInvoice : null;
    return {
      id: p.id,
      bookingId: p.bookingId,
      at: p.paidAt ?? p.createdAt,
      purpose: p.purpose,
      /** Born from an accepted offer: « Prestation sur-mesure ». */
      custom: p.booking.quote !== null,
      method: p.method,
      status: p.status,
      amountTtcCents: p.amountTtc,
      ...paymentVat(p.purpose, p.amountTtc, this.vatRateBps(p)),
      refundedCents: p.refundedAmount ?? 0,
      cesuStatus: p.cesuSettlement?.status ?? null,
      // `session`: the file an admin uploaded, one per booking. `payment`: ours.
      invoice: session
        ? { source: 'session' as const, id: p.bookingId, number: session.invoiceNumber }
        : p.invoice
          ? {
              source: 'payment' as const,
              id: p.invoice.id,
              number: p.invoice.invoiceNumber,
            }
          : null,
    };
  }

  /** The rate frozen with the money or its invoice; else the one a sale carries today. */
  private vatRateBps(p: PaymentRow): number {
    const frozen = p.cancellationCharge?.vatRateBps ?? p.chefPayout?.vatRateBps;
    if (frozen !== undefined) return frozen;
    if (p.invoice) {
      const snapshot = p.invoice.snapshot as unknown as PaymentInvoiceSnapshot;
      return snapshot.vat?.rateBps ?? 0;
    }
    return saleVatRateBps(this.config, p.paidAt ?? p.createdAt);
  }

  private async urssaf(
    userId: string,
  ): Promise<{ state: UrssafClientState | 'none'; registeredAt: Date | null }> {
    const [dossier, lastRegistration] = await Promise.all([
      this.prisma.urssafClientDossier.findUnique({
        where: { userId },
        select: { urssafClientId: true, registeredAt: true, transmissionState: true },
      }),
      this.prisma.urssafCall.findFirst({
        where: { userId, operation: '010' },
        orderBy: { at: 'desc' },
        select: { outcome: true },
      }),
    ]);
    if (!dossier) return { state: 'none', registeredAt: null };
    return {
      state: clientState({
        urssafClientId: dossier.urssafClientId,
        transmissionState: dossier.transmissionState,
        lastRegistrationFailed: lastRegistration?.outcome === 'failed',
      }),
      registeredAt: dossier.registeredAt,
    };
  }

  private async chefNames(userIds: (string | null)[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
    if (ids.length === 0) return new Map();
    const chefs = await this.prisma.chefProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, displayName: true },
    });
    return new Map(chefs.map((c) => [c.userId, c.displayName]));
  }
}
