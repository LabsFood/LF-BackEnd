import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { BookingPaymentsService } from './booking-payments.service';
import {
  clientState,
  URSSAF_CLIENT_STATES,
  nextHalfHour,
  requestState,
  sinceOf,
  trackingOf,
  type UrssafClientState,
  type UrssafRequestState,
} from './domain/urssaf-tracking.rules';
import { invoicesUploaded } from './legacy-invoicing';
import { htOf } from './payouts/net-price';
import { serviceVatRateBps } from './payouts/service-vat';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafRegistrationService } from './urssaf-registration.service';

/** Rows per page on the three lists. */
export const PAGE_SIZE = 20;
/** Dossiers read for the clients list: states are derived, so filtered in memory. */
const MAX_DOSSIERS = 2000;
/** Requests read for the requests list, newest first. */
const MAX_REQUESTS = 500;

const CALL_SELECT = {
  id: true,
  at: true,
  mode: true,
  operation: true,
  method: true,
  path: true,
  httpStatus: true,
  outcome: true,
  errorCode: true,
  errorMessage: true,
  durationMs: true,
  attempts: true,
  urssafRequestId: true,
  correlationId: true,
  userId: true,
  paymentIds: true,
} as const;
type CallRow = Prisma.UrssafCallGetPayload<{ select: typeof CALL_SELECT }>;

const page = (n: number | undefined) => Math.max(1, Math.floor(n ?? 1));
const slice = <T>(rows: T[], p: number) => rows.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
const lastCallView = (c: CallRow | undefined) =>
  c
    ? {
        at: c.at,
        operation: c.operation,
        httpStatus: c.httpStatus,
        outcome: c.outcome,
        errorCode: c.errorCode,
        errorMessage: c.errorMessage,
        durationMs: c.durationMs,
      }
    : null;

/**
 * The console's URSSAF page: where each client stands, each payment request, and the
 * journal of calls. Read-only, except `refresh`, which runs the two jobs now. Never
 * reads a sealed dossier: names come from `users`, never from what URSSAF received.
 */
@Injectable()
export class UrssafTrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly urssaf: UrssafGateway,
    private readonly registration: UrssafRegistrationService,
    private readonly bookingPayments: BookingPaymentsService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
  ) {}

  async overview(now = new Date()) {
    const day = new Date(now.getTime() - 86_400_000);
    const [dossiers, registered, awaiting, inProgress, failed, lastRun] =
      await Promise.all([
        this.prisma.urssafClientDossier.count(),
        this.prisma.urssafClientDossier.count({
          where: { urssafClientId: { not: null } },
        }),
        this.prisma.urssafClientDossier.count({
          where: {
            urssafClientId: { not: null },
            OR: [{ transmissionState: 'pending' }, { transmissionState: null }],
          },
        }),
        this.prisma.payment.aggregate({
          where: { method: 'avance_immediate', status: 'pending' },
          _count: { _all: true },
          _sum: { amountTtc: true },
        }),
        this.prisma.urssafCall.count({ where: { outcome: 'failed', at: { gte: day } } }),
        this.prisma.urssafCall.findFirst({
          where: { correlationId: { startsWith: 'job-' } },
          orderBy: { at: 'desc' },
          select: { at: true },
        }),
      ]);
    const ttc = inProgress._sum.amountTtc ?? 0;
    return {
      mode: this.urssaf.mode,
      callsApi: this.urssaf.callsApi,
      lastRunAt: lastRun?.at ?? null,
      nextRunAt: this.urssaf.callsApi ? nextHalfHour(now) : null,
      clients: { dossiers, registered, awaitingAcceptance: awaiting },
      requests: {
        inProgress: inProgress._count._all,
        amount: this.amount(ttc),
      },
      failedCallsLast24h: failed,
    };
  }

  async clients(query: {
    state?: UrssafClientState;
    q?: string;
    page?: number;
    withMissing?: 'true' | 'false';
  }) {
    const dossiers = await this.prisma.urssafClientDossier.findMany({
      where: query.q
        ? { user: { fullName: { contains: query.q, mode: 'insensitive' } } }
        : {},
      select: {
        userId: true,
        urssafClientId: true,
        registeredAt: true,
        transmissionState: true,
        transmissionCode: true,
        transmissionCheckedAt: true,
        filledAt: true,
        registrationRequestedAt: true,
        user: { select: { fullName: true } },
      },
      orderBy: { filledAt: 'desc' },
      take: MAX_DOSSIERS,
    });
    // Asked for: a console that does not know them would show rows without a dossier.
    const missing =
      query.withMissing === 'true'
        ? await this.prisma.user.findMany({
            where: {
              role: 'client',
              deletedAt: null,
              urssafDossier: null,
              ...(query.q
                ? { fullName: { contains: query.q, mode: 'insensitive' } }
                : {}),
            },
            select: { id: true, fullName: true },
            orderBy: { createdAt: 'desc' },
            take: MAX_DOSSIERS,
          })
        : [];
    const ids = dossiers.map((d) => d.userId);
    const asked = await this.lastAsked([...ids, ...missing.map((m) => m.id)]);
    const [lastCalls, lastRegistrations, failures, links] = await Promise.all([
      this.prisma.urssafCall.findMany({
        where: { userId: { in: ids } },
        distinct: ['userId'],
        orderBy: [{ userId: 'asc' }, { at: 'desc' }],
        select: CALL_SELECT,
      }),
      this.prisma.urssafCall.findMany({
        where: { userId: { in: ids }, operation: '010' },
        distinct: ['userId'],
        orderBy: [{ userId: 'asc' }, { at: 'desc' }],
        select: CALL_SELECT,
      }),
      this.prisma.urssafCall.groupBy({
        by: ['userId'],
        where: { userId: { in: ids }, operation: '010', outcome: 'failed' },
        _count: { _all: true },
      }),
      this.prisma.urssafLink.groupBy({
        by: ['clientId', 'status'],
        where: { clientId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const byUser = <T extends { userId: string | null }>(rows: T[]) =>
      new Map(rows.map((r) => [r.userId as string, r]));
    const last = byUser(lastCalls);
    const lastReg = byUser(lastRegistrations);
    const failed = new Map(failures.map((f) => [f.userId as string, f._count._all]));

    const filled = dossiers.map((d) => {
      const reg = lastReg.get(d.userId);
      const state = clientState({
        urssafClientId: d.urssafClientId,
        transmissionState: d.transmissionState,
        lastRegistrationFailed: reg?.outcome === 'failed',
      });
      const count = (status: string) =>
        links.find((l) => l.clientId === d.userId && l.status === status)?._count._all ??
        0;
      return {
        userId: d.userId,
        name: d.user.fullName,
        state,
        dossierFilledAt: d.filledAt,
        registration: {
          registered: !!d.urssafClientId,
          registeredAt: d.registeredAt,
          failedAttempts: failed.get(d.userId) ?? 0,
          lastError:
            !d.urssafClientId && reg?.outcome === 'failed'
              ? { code: reg.errorCode, message: reg.errorMessage, at: reg.at }
              : null,
        },
        transmission: d.transmissionCheckedAt
          ? {
              state: d.transmissionState,
              code: d.transmissionCode,
              checkedAt: d.transmissionCheckedAt,
            }
          : null,
        links: {
          active: count('active'),
          pending: count('pending'),
          refused: count('refused'),
        },
        lastCall: lastCallView(last.get(d.userId)),
        /** The last time the team asked the client for something here. */
        askedAt: asked.get(d.userId) ?? null,
        registrationRequestedAt: d.registrationRequestedAt,
      };
    });
    const rows = [
      ...filled,
      ...missing.map((m) => ({
        userId: m.id,
        name: m.fullName,
        state: 'form_missing' as const,
        dossierFilledAt: null,
        registration: {
          registered: false,
          registeredAt: null,
          failedAttempts: 0,
          lastError: null,
        },
        transmission: null,
        links: { active: 0, pending: 0, refused: 0 },
        lastCall: null,
        askedAt: asked.get(m.id) ?? null,
        registrationRequestedAt: null,
      })),
    ];

    const counts = Object.fromEntries(
      URSSAF_CLIENT_STATES.map((s) => [s, rows.filter((r) => r.state === s).length]),
    );
    const filtered = query.state ? rows.filter((r) => r.state === query.state) : rows;
    const p = page(query.page);
    return {
      items: slice(filtered, p),
      total: filtered.length,
      page: p,
      pageSize: PAGE_SIZE,
      counts: { all: rows.length, ...counts },
    };
  }

  /** When the team last reminded each of these clients (`urssaf.client_asked`). */
  private async lastAsked(userIds: string[]): Promise<Map<string, Date>> {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: 'urssaf.client_asked', subjectId: { in: userIds } },
      distinct: ['subjectId'],
      orderBy: [{ subjectId: 'asc' }, { createdAt: 'desc' }],
      select: { subjectId: true, createdAt: true },
    });
    return new Map(rows.map((r) => [r.subjectId as string, r.createdAt]));
  }

  async requests(query: { state?: UrssafRequestState; q?: string; page?: number }) {
    const payments = await this.prisma.payment.findMany({
      where: {
        method: 'avance_immediate',
        ...(query.q
          ? {
              booking: {
                OR: [
                  { reference: { contains: query.q, mode: 'insensitive' } },
                  { client: { fullName: { contains: query.q, mode: 'insensitive' } } },
                ],
              },
            }
          : {}),
      },
      select: this.paymentSelect,
      orderBy: { createdAt: 'desc' },
      take: MAX_REQUESTS,
    });
    const rows = payments.map((p) => this.requestView(p));
    const counts = Object.fromEntries(
      ['awaiting_invoice', 'sending', 'deferred', 'in_progress', 'paid', 'refused'].map(
        (s) => [s, rows.filter((r) => r.state === s).length],
      ),
    );
    const filtered = query.state ? rows.filter((r) => r.state === query.state) : rows;
    const p = page(query.page);
    const items = slice(filtered, p);
    const lastCalls = await Promise.all(
      items.map((r) =>
        this.prisma.urssafCall.findFirst({
          where: { paymentIds: { has: r.paymentId } },
          orderBy: { at: 'desc' },
          select: CALL_SELECT,
        }),
      ),
    );
    return {
      items: items.map((r, i) => ({
        ...r,
        lastCall: lastCallView(lastCalls[i] ?? undefined),
      })),
      total: filtered.length,
      page: p,
      pageSize: PAGE_SIZE,
      counts: { all: rows.length, ...counts },
    };
  }

  /** One request: its view, what happened to it, and the calls made for it. */
  async request(paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, method: 'avance_immediate' },
      select: this.paymentSelect,
    });
    if (!payment) {
      throw new NotFoundException({
        code: 'URSSAF_REQUEST_NOT_FOUND',
        message: 'No immediate-advance request with this id.',
      });
    }
    const [audits, calls] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: {
          subjectId: paymentId,
          action: { startsWith: 'urssaf.', not: 'urssaf.payment_status' },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          createdAt: true,
          action: true,
          outcome: true,
          actorType: true,
          metadata: true,
        },
      }),
      this.prisma.urssafCall.findMany({
        where: { paymentIds: { has: paymentId } },
        orderBy: { at: 'desc' },
        take: 20,
        select: CALL_SELECT,
      }),
    ]);
    const view = this.requestView(payment);
    const tracking = trackingOf(payment.metadata);
    const codesOf = (m: unknown) => {
      const meta = (m ?? {}) as Record<string, unknown>;
      return Array.isArray(meta.urssafCodes)
        ? (meta.urssafCodes as string[])
        : typeof meta.urssafStatus === 'string' || typeof meta.urssafStatus === 'number'
          ? [String(meta.urssafStatus)]
          : [];
    };
    const history = [
      { at: payment.createdAt, kind: 'created', outcome: 'ok', code: null, label: null },
      ...tracking.statusHistory.map((s) => ({
        at: new Date(s.at),
        kind: 'status',
        outcome: 'ok',
        code: s.code,
        label: s.label,
      })),
      ...audits.map((a) => ({
        at: a.createdAt,
        kind: a.action,
        outcome: a.outcome,
        code: codesOf(a.metadata).join(', ') || null,
        label: a.actorType === 'admin' ? 'admin' : null,
      })),
      ...calls
        .filter((c) => c.operation === '050' && c.outcome === 'failed')
        .map((c) => ({
          at: c.at,
          kind: 'send_failed',
          outcome: 'failed',
          code: c.errorCode,
          label: c.errorMessage,
        })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    return { ...view, lastCall: lastCallView(calls[0]), history, calls };
  }

  async calls(query: {
    outcome?: 'ok' | 'failed';
    operation?: string;
    since?: string;
    q?: string;
    page?: number;
  }) {
    const where: Prisma.UrssafCallWhereInput = {
      at: { gte: sinceOf(query.since, new Date()) },
      ...(query.outcome ? { outcome: query.outcome } : {}),
      ...(query.operation ? { operation: query.operation } : {}),
    };
    if (query.q) where.OR = await this.callSearch(query.q.trim());
    const p = page(query.page);
    const [total, rows] = await Promise.all([
      this.prisma.urssafCall.count({ where }),
      this.prisma.urssafCall.findMany({
        where,
        orderBy: { at: 'desc' },
        skip: (p - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: CALL_SELECT,
      }),
    ]);
    const userIds = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
    const paymentIds = [...new Set(rows.flatMap((r) => r.paymentIds))];
    const [users, payments] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, fullName: true },
      }),
      this.prisma.payment.findMany({
        where: { id: { in: paymentIds } },
        select: {
          id: true,
          booking: {
            select: { reference: true, client: { select: { fullName: true } } },
          },
        },
      }),
    ]);
    const name = new Map(users.map((u) => [u.id, u.fullName]));
    const pay = new Map(payments.map((x) => [x.id, x.booking]));
    return {
      items: rows.map((r) => ({
        ...r,
        user: r.userId ? { id: r.userId, name: name.get(r.userId) ?? null } : null,
        payments: r.paymentIds.map((id) => ({
          id,
          reference: pay.get(id)?.reference ?? null,
          clientName: pay.get(id)?.client.fullName ?? null,
        })),
      })),
      total,
      page: p,
      pageSize: PAGE_SIZE,
    };
  }

  /** Runs both jobs now, under this request's id. Audited. */
  async refresh(adminClerkUserId: string) {
    if (!this.urssaf.callsApi) {
      throw new ConflictException({
        code: 'URSSAF_API_OFF',
        message: 'This server does not call the URSSAF API (manual or simulated mode).',
      });
    }
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const links = await this.registration.refreshPending();
    const requests = await this.bookingPayments.refreshUrssafPayments();
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'urssaf.refresh_requested',
      subjectType: 'urssaf',
      metadata: { mode: this.urssaf.mode, links, requests },
    });
    return { links, requests };
  }

  /** The journal search: a request or run id, or a client's name or a reference. */
  private async callSearch(q: string): Promise<Prisma.UrssafCallWhereInput[]> {
    const [users, payments] = await Promise.all([
      this.prisma.user.findMany({
        where: { fullName: { contains: q, mode: 'insensitive' } },
        select: { id: true },
        take: 50,
      }),
      this.prisma.payment.findMany({
        where: {
          method: 'avance_immediate',
          booking: { reference: { contains: q, mode: 'insensitive' } },
        },
        select: { id: true },
        take: 50,
      }),
    ]);
    return [
      { urssafRequestId: { startsWith: q } },
      { correlationId: { contains: q } },
      ...(users.length ? [{ userId: { in: users.map((u) => u.id) } }] : []),
      ...(payments.length
        ? [{ paymentIds: { hasSome: payments.map((x) => x.id) } }]
        : []),
    ];
  }

  private readonly paymentSelect = {
    id: true,
    status: true,
    amountTtc: true,
    metadata: true,
    failureReason: true,
    createdAt: true,
    paidAt: true,
    invoice: { select: { invoiceNumber: true } },
    booking: {
      select: {
        id: true,
        reference: true,
        startsAt: true,
        client: { select: { id: true, fullName: true } },
        chefProfile: { select: { id: true, displayName: true } },
        sessionInvoice: { select: { invoiceNumber: true } },
      },
    },
  } as const;

  private requestView(
    p: Prisma.PaymentGetPayload<{ select: UrssafTrackingService['paymentSelect'] }>,
  ) {
    const meta = (p.metadata ?? {}) as Record<string, unknown>;
    const reference =
      typeof meta.urssafReference === 'string' ? meta.urssafReference : null;
    const gateway = typeof meta.urssafGateway === 'string' ? meta.urssafGateway : null;
    const tracking = trackingOf(p.metadata);
    const awaitingInvoice =
      invoicesUploaded(this.config) &&
      p.status === 'pending' &&
      (gateway === 'sandbox' || gateway === 'live') &&
      !reference &&
      !p.booking.sessionInvoice;
    return {
      paymentId: p.id,
      state: requestState({
        status: p.status,
        awaitingInvoice,
        urssafReference: reference,
        deferred: !!tracking.lastDeferredAt,
      }),
      gateway,
      amount: this.amount(p.amountTtc, p.createdAt),
      urssafReference: reference,
      invoiceNumber:
        p.invoice?.invoiceNumber ?? p.booking.sessionInvoice?.invoiceNumber ?? null,
      urssafStatus: tracking.lastStatus,
      sendAttempts: tracking.attempts,
      lastDeferredAt: tracking.lastDeferredAt,
      failureReason: p.failureReason,
      createdAt: p.createdAt,
      paidAt: p.paidAt,
      booking: {
        id: p.booking.id,
        reference: p.booking.reference,
        startsAt: p.booking.startsAt,
        clientId: p.booking.client.id,
        clientName: p.booking.client.fullName,
        chefProfileId: p.booking.chefProfile.id,
        chefName: p.booking.chefProfile.displayName,
      },
    };
  }

  /** HT, VAT rate and TTC: the rate the request is sent to URSSAF under. */
  private amount(ttcCents: number, at?: Date) {
    const vatRateBps = serviceVatRateBps(at);
    return {
      ttcCents,
      htCents: htOf(ttcCents, vatRateBps),
      vatRateBps,
    };
  }
}
