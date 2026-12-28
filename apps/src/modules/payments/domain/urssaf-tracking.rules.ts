/**
 * What the console's URSSAF page shows of a client and of a payment request, read
 * from what the API stored (dossier, payment metadata, `urssaf_calls`). Pure.
 */

/** Where a client stands with URSSAF. */
export type UrssafClientState =
  | 'form_missing'
  | 'to_register'
  | 'registration_failed'
  | 'pending'
  | 'active'
  | 'blocked';

export const URSSAF_CLIENT_STATES: UrssafClientState[] = [
  'form_missing',
  'to_register',
  'registration_failed',
  'pending',
  'active',
  'blocked',
];

export function clientState(d: {
  urssafClientId: string | null;
  transmissionState: string | null;
  /** The last method 010 call for this client failed. */
  lastRegistrationFailed: boolean;
}): Exclude<UrssafClientState, 'form_missing'> {
  if (!d.urssafClientId) {
    return d.lastRegistrationFailed ? 'registration_failed' : 'to_register';
  }
  if (d.transmissionState === 'active') return 'active';
  if (d.transmissionState === 'blocked') return 'blocked';
  return 'pending';
}

/** Where a payment request stands. */
export type UrssafRequestState =
  'awaiting_invoice' | 'sending' | 'deferred' | 'in_progress' | 'paid' | 'refused';

export const URSSAF_REQUEST_STATES: UrssafRequestState[] = [
  'awaiting_invoice',
  'sending',
  'deferred',
  'in_progress',
  'paid',
  'refused',
];

export function requestState(p: {
  status: string;
  awaitingInvoice: boolean;
  urssafReference: string | null;
  /** The job had to put a send off at least once. */
  deferred: boolean;
}): UrssafRequestState {
  if (p.status === 'succeeded' || p.status === 'paid') return 'paid';
  if (p.status === 'failed') return 'refused';
  if (p.urssafReference) return 'in_progress';
  if (p.awaitingInvoice) return 'awaiting_invoice';
  return p.deferred ? 'deferred' : 'sending';
}

/** A request's status as `UrssafPaymentRequestsService.noteStatus` keeps it. */
export interface StoredUrssafStatus {
  code: string;
  label: string | null;
  at: string;
}

/** The tracking fields of a payment's metadata, whatever else it holds. */
export function trackingOf(metadata: unknown): {
  lastStatus: StoredUrssafStatus | null;
  statusHistory: StoredUrssafStatus[];
  attempts: number;
  lastDeferredAt: string | null;
} {
  const m = (metadata ?? {}) as Record<string, unknown>;
  const isStatus = (s: unknown): s is StoredUrssafStatus =>
    !!s && typeof (s as StoredUrssafStatus).code === 'string';
  const history = Array.isArray(m.urssafStatusHistory)
    ? m.urssafStatusHistory.filter(isStatus)
    : [];
  return {
    lastStatus: isStatus(m.urssafLastStatus) ? m.urssafLastStatus : null,
    statusHistory: history,
    attempts:
      typeof m.transmitAttempts === 'number'
        ? m.transmitAttempts
        : typeof m.urssafReference === 'string'
          ? 1
          : 0,
    lastDeferredAt: typeof m.lastDeferredAt === 'string' ? m.lastDeferredAt : null,
  };
}

/** The jobs run at :00 and :30 (UTC and Paris alike). */
export function nextHalfHour(now: Date): Date {
  const next = new Date(now);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(now.getUTCMinutes() < 30 ? 30 : 60);
  return next;
}

/** `24h`, `7d` or `30d` → the start of the window. Anything else: 24 hours. */
export function sinceOf(window: string | undefined, now: Date): Date {
  const hours = window === '30d' ? 720 : window === '7d' ? 168 : 24;
  return new Date(now.getTime() - hours * 3_600_000);
}
