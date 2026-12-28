import type {
  CesuSettlementStatus,
  ContactMessageStatus,
  PaymentMethod,
  PaymentPurpose,
  PaymentStatus,
  QuoteStatus,
} from '../../../generated/prisma/client';
import { htOf } from '../../payments/payouts/net-price';

/** What waits for the team about one client. `targetId` is what the screen opens. */
export type ClientTodoKind =
  /** `targetId`: the booking whose invoice is to upload. */
  | 'invoice_missing'
  /** The conversation the client wrote in last. */
  | 'support_unread'
  | 'contact_new'
  | 'quote_needs_chef'
  | 'issue_open'
  | 'review_reported'
  /** The booking whose declared CESU is to confirm. */
  | 'cesu_to_confirm'
  /** The booking whose cancellation fee is held while its reason is examined. */
  | 'cancellation_claim';

export interface ClientTodo {
  kind: ClientTodoKind;
  targetId: string;
  at: Date;
  /** `invoice_missing` only: a request to URSSAF waits for this invoice. */
  urssafWaiting?: boolean;
}

export interface OverviewPayment {
  id: string;
  bookingId: string;
  purpose: PaymentPurpose;
  method: PaymentMethod;
  status: PaymentStatus;
  sessionAt: Date;
  hasSessionInvoice: boolean;
  cesuStatus: CesuSettlementStatus | null;
  createdAt: Date;
}

/**
 * HT and VAT of an amount paid. Groceries are advanced in the client's name (débours):
 * they carry the shop's VAT, not ours, so there is no rate to show.
 */
export function paymentVat(
  purpose: PaymentPurpose,
  amountTtcCents: number,
  vatRateBps: number,
) {
  if (purpose === 'courses') {
    return { amountHtCents: null, amountVatCents: null, vatRateBps: null };
  }
  const amountHtCents = htOf(amountTtcCents, vatRateBps);
  return { amountHtCents, amountVatCents: amountTtcCents - amountHtCents, vatRateBps };
}

/** Sessions paid, or held at URSSAF, with no invoice: one line per booking. */
export function missingInvoices(payments: OverviewPayment[]): ClientTodo[] {
  const byBooking = new Map<string, ClientTodo>();
  for (const p of payments) {
    const atUrssaf = p.method === 'avance_immediate' && p.status === 'pending';
    if (p.purpose !== 'service' || p.hasSessionInvoice) continue;
    // A gift card was sold with its VAT: its part is not invoiced again.
    if (p.method === 'carte_cadeau') continue;
    if (!['succeeded', 'partially_refunded'].includes(p.status) && !atUrssaf) continue;
    const known = byBooking.get(p.bookingId);
    byBooking.set(p.bookingId, {
      kind: 'invoice_missing',
      targetId: p.bookingId,
      at: p.sessionAt,
      urssafWaiting: atUrssaf || Boolean(known?.urssafWaiting),
    });
  }
  return [...byBooking.values()];
}

export function clientTodo(input: {
  /** Admins upload the invoices (`INVOICING_MODE=upload`); else none is ever missing. */
  invoicesUploaded: boolean;
  payments: OverviewPayment[];
  conversations: { id: string; unread: boolean; lastMessageAt: Date | null }[];
  contactMessages: { id: string; status: ContactMessageStatus; createdAt: Date }[];
  quotes: { id: string; status: QuoteStatus; hasChef: boolean; createdAt: Date }[];
  issues: { id: string; resolvedAt: Date | null; createdAt: Date }[];
  reviews: { id: string; reportPendingSince: Date | null }[];
  claims: { bookingId: string; cancelledAt: Date }[];
}): ClientTodo[] {
  const todo: ClientTodo[] = [
    ...(input.invoicesUploaded ? missingInvoices(input.payments) : []),
    ...input.payments
      .filter((p) => p.cesuStatus === 'declared')
      .map((p) => ({
        kind: 'cesu_to_confirm' as const,
        targetId: p.bookingId,
        at: p.createdAt,
      })),
    ...input.conversations.flatMap((c) =>
      c.unread && c.lastMessageAt
        ? [{ kind: 'support_unread' as const, targetId: c.id, at: c.lastMessageAt }]
        : [],
    ),
    ...input.contactMessages
      .filter((m) => m.status === 'new')
      .map((m) => ({ kind: 'contact_new' as const, targetId: m.id, at: m.createdAt })),
    ...input.quotes
      .filter(
        (q) =>
          !q.hasChef &&
          ['submitted', 'in_review', 'chef_declined', 'declined'].includes(q.status),
      )
      .map((q) => ({
        kind: 'quote_needs_chef' as const,
        targetId: q.id,
        at: q.createdAt,
      })),
    ...input.issues
      .filter((i) => i.resolvedAt === null)
      .map((i) => ({ kind: 'issue_open' as const, targetId: i.id, at: i.createdAt })),
    ...input.reviews.flatMap((r) =>
      r.reportPendingSince
        ? [
            {
              kind: 'review_reported' as const,
              targetId: r.id,
              at: r.reportPendingSince,
            },
          ]
        : [],
    ),
    ...input.claims.map((c) => ({
      kind: 'cancellation_claim' as const,
      targetId: c.bookingId,
      at: c.cancelledAt,
    })),
  ];
  return todo.sort((a, b) => a.at.getTime() - b.at.getTime());
}
