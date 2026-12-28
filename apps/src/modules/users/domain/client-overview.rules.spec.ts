import {
  clientTodo,
  missingInvoices,
  type OverviewPayment,
  paymentVat,
} from './client-overview.rules';

const day = (d: number) => new Date(Date.UTC(2026, 11, d));
const payment = (over: Partial<OverviewPayment> = {}): OverviewPayment => ({
  id: 'p-1',
  bookingId: 'b-1',
  purpose: 'service',
  method: 'cb',
  status: 'succeeded',
  sessionAt: day(10),
  hasSessionInvoice: false,
  cesuStatus: null,
  createdAt: day(11),
  ...over,
});
const nothing = {
  invoicesUploaded: true,
  payments: [],
  conversations: [],
  contactMessages: [],
  quotes: [],
  issues: [],
  reviews: [],
  claims: [],
};

describe('paymentVat', () => {
  it('splits a prestation with the rate it is given', () => {
    expect(paymentVat('service', 18000, 1000)).toEqual({
      amountHtCents: 16364,
      amountVatCents: 1636,
      vatRateBps: 1000,
    });
  });

  it('shows no VAT of ours on groceries advanced for the client', () => {
    expect(paymentVat('courses', 5000, 1000)).toEqual({
      amountHtCents: null,
      amountVatCents: null,
      vatRateBps: null,
    });
  });
});

describe('missingInvoices', () => {
  it('counts a booking once, and remembers that URSSAF waits', () => {
    expect(
      missingInvoices([
        payment({ id: 'p-1', method: 'avance_immediate', status: 'pending' }),
        payment({ id: 'p-2', method: 'cesu' }),
      ]),
    ).toEqual([
      { kind: 'invoice_missing', targetId: 'b-1', at: day(10), urssafWaiting: true },
    ]);
  });

  it.each([
    ['uploaded already', { hasSessionInvoice: true }],
    ['not paid', { status: 'pending' as const }],
    ['refunded', { status: 'refunded' as const }],
    ['groceries', { purpose: 'courses' as const }],
    ['a cancellation fee', { purpose: 'cancellation_fee' as const }],
  ])('asks nothing for a payment that is %s', (_, over) => {
    expect(missingInvoices([payment(over)])).toEqual([]);
  });
});

describe('clientTodo', () => {
  it('is empty when nothing waits', () => {
    expect(clientTodo(nothing)).toEqual([]);
  });

  it('never asks for invoices the platform generates itself', () => {
    expect(
      clientTodo({ ...nothing, invoicesUploaded: false, payments: [payment()] }),
    ).toEqual([]);
  });

  it('keeps only what waits for the team, oldest first', () => {
    const todo = clientTodo({
      ...nothing,
      payments: [payment({ cesuStatus: 'declared', status: 'pending', method: 'cesu' })],
      conversations: [
        { id: 'c-1', unread: true, lastMessageAt: day(20) },
        { id: 'c-2', unread: false, lastMessageAt: day(1) },
      ],
      contactMessages: [
        { id: 'm-1', status: 'new', createdAt: day(5) },
        { id: 'm-2', status: 'replied', createdAt: day(4) },
      ],
      quotes: [
        { id: 'q-1', status: 'chef_declined', hasChef: false, createdAt: day(6) },
        { id: 'q-2', status: 'submitted', hasChef: true, createdAt: day(2) },
        { id: 'q-3', status: 'closed', hasChef: false, createdAt: day(2) },
      ],
      issues: [
        { id: 'i-1', resolvedAt: null, createdAt: day(7) },
        { id: 'i-2', resolvedAt: day(8), createdAt: day(7) },
      ],
      reviews: [
        { id: 'r-1', reportPendingSince: day(8) },
        { id: 'r-2', reportPendingSince: null },
      ],
      claims: [{ bookingId: 'b-9', cancelledAt: day(9) }],
    });
    expect(todo.map((t) => [t.kind, t.targetId])).toEqual([
      ['contact_new', 'm-1'],
      ['quote_needs_chef', 'q-1'],
      ['issue_open', 'i-1'],
      ['review_reported', 'r-1'],
      ['cancellation_claim', 'b-9'],
      ['cesu_to_confirm', 'b-1'],
      ['support_unread', 'c-1'],
    ]);
  });
});
