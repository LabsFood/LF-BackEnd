import { DAY_MS } from '../../../common/paris-time';

/**
 * « Aujourd'hui »: what waits for the batch cooker, the most pressing first. Only facts
 * already in the platform; the site words them. Nothing is ever done in their place.
 */

export type TaskKind =
  | 'accept_request'
  | 'answer_reschedule'
  | 'answer_messages'
  | 'price_quote'
  | 'send_list'
  | 'submit_receipts'
  | 'close_session'
  | 'renew_document';

export interface Task {
  kind: TaskKind;
  /** The client's short name, « Claire M. »; null when it is not about one client. */
  client: string | null;
  /** How many messages; 1 elsewhere. */
  count: number;
  /** Booking, request, conversation or document type to open. */
  targetId: string | null;
  /** The prestation it is about. */
  startsAt: Date | null;
  dueAt: Date | null;
  /** The document's name. */
  label: string | null;
  urgent: boolean;
}

/** A document is asked again from here: before, there is nothing to do. */
export const DOCUMENT_NOTICE_DAYS = 60;
/** The list of a session further than this can wait. */
export const LIST_NOTICE_DAYS = 5;

/** The order when nothing presses: what a client is waiting for comes first. */
const ORDER: TaskKind[] = [
  'accept_request',
  'answer_reschedule',
  'send_list',
  'answer_messages',
  'price_quote',
  'submit_receipts',
  'close_session',
  'renew_document',
];

export const task = (kind: TaskKind, over: Partial<Task> = {}): Task => ({
  kind,
  client: null,
  count: 1,
  targetId: null,
  startsAt: null,
  dueAt: null,
  label: null,
  urgent: false,
  ...over,
});

/** Due within a day, or already late. */
const presses = (one: Task, now: Date) =>
  one.kind !== 'renew_document' &&
  !!one.dueAt &&
  one.dueAt.getTime() - now.getTime() <= DAY_MS;

export function orderTasks(tasks: Task[], now: Date): Task[] {
  return tasks
    .map((one) => ({ ...one, urgent: one.urgent || presses(one, now) }))
    .sort(
      (a, b) =>
        Number(b.urgent) - Number(a.urgent) ||
        (a.urgent ? (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0) : 0) ||
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity),
    );
}

export interface DossierRow {
  type: string;
  status: string;
  version: number;
  expiresOn: Date | null;
}

/** The latest version of each document, when it lapses soon, has lapsed or was refused. */
export function documentsToRenew(rows: DossierRow[], now: Date): DossierRow[] {
  const latest = new Map<string, DossierRow>();
  for (const row of rows) {
    if ((latest.get(row.type)?.version ?? 0) < row.version) latest.set(row.type, row);
  }
  return [...latest.values()].filter(
    (row) =>
      row.status === 'rejected' ||
      row.status === 'expired' ||
      ((row.status === 'valid' || row.status === 'expiring') &&
        !!row.expiresOn &&
        row.expiresOn.getTime() - now.getTime() <= DOCUMENT_NOTICE_DAYS * DAY_MS),
  );
}
