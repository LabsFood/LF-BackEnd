import {
  clientState,
  nextHalfHour,
  requestState,
  sinceOf,
  trackingOf,
} from './urssaf-tracking.rules';

describe('clientState', () => {
  it('tells a client to register from one whose registration failed', () => {
    const base = { urssafClientId: null, transmissionState: null };
    expect(clientState({ ...base, lastRegistrationFailed: false })).toBe('to_register');
    expect(clientState({ ...base, lastRegistrationFailed: true })).toBe(
      'registration_failed',
    );
  });

  it('reads a registered client from the last 020 answer', () => {
    const base = { urssafClientId: 'c1', lastRegistrationFailed: false };
    expect(clientState({ ...base, transmissionState: null })).toBe('pending');
    expect(clientState({ ...base, transmissionState: 'pending' })).toBe('pending');
    expect(clientState({ ...base, transmissionState: 'active' })).toBe('active');
    expect(clientState({ ...base, transmissionState: 'blocked' })).toBe('blocked');
  });
});

describe('requestState', () => {
  const pending = {
    status: 'pending',
    awaitingInvoice: false,
    urssafReference: null,
    deferred: false,
  };
  it('follows a request from its invoice to its answer', () => {
    expect(requestState({ ...pending, awaitingInvoice: true })).toBe('awaiting_invoice');
    expect(requestState(pending)).toBe('sending');
    expect(requestState({ ...pending, deferred: true })).toBe('deferred');
    expect(requestState({ ...pending, urssafReference: 'dp-1' })).toBe('in_progress');
    expect(requestState({ ...pending, status: 'succeeded' })).toBe('paid');
    expect(requestState({ ...pending, status: 'failed' })).toBe('refused');
  });
});

describe('trackingOf', () => {
  it('reads what the job wrote and ignores the rest', () => {
    const s = { code: '20', label: 'En attente', at: '2026-12-16T10:30:00Z' };
    expect(
      trackingOf({
        urssafReference: 'dp-1',
        urssafStatus: 120,
        urssafLastStatus: s,
        urssafStatusHistory: [s, 'junk'],
        transmitAttempts: 2,
        lastDeferredAt: '2026-12-15T22:00:00Z',
      }),
    ).toEqual({
      lastStatus: s,
      statusHistory: [s],
      attempts: 2,
      lastDeferredAt: '2026-12-15T22:00:00Z',
    });
    expect(trackingOf(null)).toEqual({
      lastStatus: null,
      statusHistory: [],
      attempts: 0,
      lastDeferredAt: null,
    });
    expect(trackingOf({ urssafReference: 'dp-1' }).attempts).toBe(1);
  });
});

describe('nextHalfHour and sinceOf', () => {
  it('finds the next run and the start of a window', () => {
    expect(nextHalfHour(new Date('2026-12-16T15:12:00Z')).toISOString()).toBe(
      '2026-12-16T15:30:00.000Z',
    );
    expect(nextHalfHour(new Date('2026-12-16T15:42:10Z')).toISOString()).toBe(
      '2026-12-16T16:00:00.000Z',
    );
    const now = new Date('2026-12-16T15:00:00Z');
    expect(sinceOf('7d', now).toISOString()).toBe('2026-12-09T15:00:00.000Z');
    expect(sinceOf(undefined, now).toISOString()).toBe('2026-12-15T15:00:00.000Z');
  });
});
