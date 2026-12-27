/**
 * The invoice an admin uploads for a session while the platform does not invoice
 * itself (`INVOICING_MODE=upload`, decided 08/12/2026). Its number and date go to
 * URSSAF in the payment request (method 050), so they follow URSSAF's rules.
 *
 * Pure: no I/O, dates as `YYYY-MM-DD` Paris days.
 */

export interface SessionInvoiceInput {
  invoiceNumber: string;
  invoiceDate: string;
  /** The Paris day the session took place. */
  serviceDay: string;
  today: string;
}

export interface SessionInvoiceProblem {
  field: 'invoiceNumber' | 'invoiceDate';
  code: string;
}

/** `payment_invoices.invoice_number` is 32 characters; 050 takes up to 50. */
const NUMBER_MAX = 32;
const NUMBER_CHARS = /^[A-Za-z0-9._/-]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function sessionInvoiceProblems(i: SessionInvoiceInput): SessionInvoiceProblem[] {
  const problems: SessionInvoiceProblem[] = [];
  const number = i.invoiceNumber.trim();
  if (!number) problems.push({ field: 'invoiceNumber', code: 'REQUIRED' });
  else if (number.length > NUMBER_MAX)
    problems.push({ field: 'invoiceNumber', code: 'TOO_LONG' });
  else if (!NUMBER_CHARS.test(number))
    problems.push({ field: 'invoiceNumber', code: 'INVALID_CHARACTERS' });

  if (!DAY.test(i.invoiceDate) || Number.isNaN(Date.parse(i.invoiceDate))) {
    problems.push({ field: 'invoiceDate', code: 'INVALID_DATE' });
  } else if (i.invoiceDate > i.today) {
    problems.push({ field: 'invoiceDate', code: 'IN_THE_FUTURE' });
  } else if (i.invoiceDate < i.serviceDay) {
    problems.push({ field: 'invoiceDate', code: 'BEFORE_SERVICE' });
  }
  return problems;
}

/** Money that came in. A partial refund does not take the invoice away. */
export const RECEIVED = ['succeeded', 'partially_refunded'] as const;

/**
 * What the invoice of a booking bears, and the first day it can carry. A gift card was
 * sold with its VAT, so its part is not invoiced again. A prestation cancelled late is
 * invoiced for its fee alone, from the day the fee was paid.
 */
export function invoiceExpected(booking: {
  status: string;
  startsAt: Date;
  amountTtc: number | null;
  priceCents: number;
  payments: {
    purpose: string;
    method: string;
    status: string;
    amountTtc: number;
    paidAt: Date | null;
  }[];
}): { kind: 'session' | 'cancellation_fee'; amountTtcCents: number; from: Date } {
  const fee = booking.payments.find(
    (p) =>
      p.purpose === 'cancellation_fee' &&
      (RECEIVED as readonly string[]).includes(p.status),
  );
  if (booking.status === 'cancelled' && fee) {
    return {
      kind: 'cancellation_fee',
      amountTtcCents: fee.amountTtc,
      from: fee.paidAt ?? booking.startsAt,
    };
  }
  const giftCards = booking.payments
    .filter(
      (p) =>
        p.purpose === 'service' && p.method === 'carte_cadeau' && p.status !== 'failed',
    )
    .reduce((sum, p) => sum + p.amountTtc, 0);
  return {
    kind: 'session',
    amountTtcCents: (booking.amountTtc ?? booking.priceCents) - giftCards,
    from: booking.startsAt,
  };
}

/**
 * The invoice went to URSSAF in a payment request (by the API, or entered by an admin
 * on the intermediary's space): replacing it would leave URSSAF with another one.
 */
export function sentToUrssaf(
  payments: Array<{ method: string; metadata: unknown }>,
): boolean {
  return payments.some((p) => {
    if (p.method !== 'avance_immediate') return false;
    const meta = (p.metadata ?? {}) as Record<string, unknown>;
    return Boolean(meta.urssafReference || meta.externalReference);
  });
}
