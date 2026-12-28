const BOOKING = 'b0e1c2d3-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

export const CLIENT_OVERVIEW_EXAMPLE = {
  userId: ID,
  todo: [
    {
      kind: 'invoice_missing',
      targetId: BOOKING,
      at: '2026-12-19T08:00:00.000Z',
      urssafWaiting: true,
    },
  ],
  payments: [
    {
      id: ID,
      bookingId: BOOKING,
      at: '2026-12-19T08:00:00.000Z',
      purpose: 'service',
      custom: false,
      method: 'avance_immediate',
      status: 'pending',
      amountTtcCents: 18000,
      amountHtCents: 16364,
      amountVatCents: 1636,
      vatRateBps: 1000,
      refundedCents: 0,
      cesuStatus: null,
      invoice: null,
    },
  ],
  conversations: [
    {
      id: ID,
      type: 'support',
      chefName: null,
      lastMessageAt: '2026-12-21T17:42:00.000Z',
      unread: true,
      flagged: false,
    },
  ],
  contactMessages: [
    {
      id: ID,
      subject: 'Une question',
      status: 'replied',
      createdAt: '2026-09-10T08:00:00.000Z',
    },
  ],
  quotes: [
    {
      id: ID,
      title: 'Anniversaire en famille',
      persons: 8,
      status: 'accepted',
      chefName: 'Hugo M.',
      createdAt: '2026-11-06T08:00:00.000Z',
    },
  ],
  issues: [
    {
      id: ID,
      bookingId: BOOKING,
      reasonLabel: 'Client absent',
      chefName: 'Léa D.',
      sessionAt: '2026-10-17T12:00:00.000Z',
      createdAt: '2026-10-17T15:00:00.000Z',
      resolution: 'dismissed',
      resolvedAt: '2026-10-18T08:00:00.000Z',
    },
  ],
  reviews: [
    {
      id: ID,
      rating: 5,
      status: 'published',
      reportPending: false,
      chefName: 'Camille R.',
      sessionAt: '2026-11-28T13:00:00.000Z',
      createdAt: '2026-11-29T09:00:00.000Z',
    },
  ],
  urssaf: { state: 'active', registeredAt: '2026-11-04T10:00:00.000Z' },
};
