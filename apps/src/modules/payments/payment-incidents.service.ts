import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type Stripe from 'stripe';

import { AuditService } from '../../common/audit/audit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TeamAlertsService } from '../notifications/team-alerts.service';
import { UsersService } from '../users/users.service';
import { serviceVatRateBps } from './payouts/service-vat';
import { ChefPayoutsService } from './payouts/chef-payouts.service';

const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const euros = (cents: number) => EUR.format(cents / 100);

const TO_CREDIT = ['refund', 'reprise'];

/** Something is still expected from the team. */
const OPEN: Prisma.PaymentIncidentWhereInput = {
  OR: [
    { status: 'open' },
    { recoveryStatus: 'pending' },
    { kind: { in: TO_CREDIT }, creditNoteNumber: null },
    // A lost dispute on a prestation: the team names who bears it.
    { kind: 'dispute', status: 'lost', paymentId: { not: null }, fault: null },
  ],
};

const SELECT = {
  id: true,
  kind: true,
  amountCents: true,
  reason: true,
  status: true,
  fault: true,
  chefShareCents: true,
  recoveryStatus: true,
  recoveryReference: true,
  creditNoteNumber: true,
  createdAt: true,
  chefProfile: { select: { id: true, displayName: true, userId: true } },
  payment: {
    select: {
      id: true,
      method: true,
      purpose: true,
      paidAt: true,
      invoice: { select: { invoiceNumber: true } },
      booking: {
        select: {
          id: true,
          reference: true,
          client: { select: { fullName: true, email: true } },
        },
      },
      chefPayout: { select: { vatRateBps: true } },
      cancellationCharge: { select: { vatRateBps: true } },
    },
  },
} satisfies Prisma.PaymentIncidentSelect;

type Incident = Prisma.PaymentIncidentGetPayload<{ select: typeof SELECT }>;

/**
 * Money that went back after a payment: a refund, a request URSSAF took back, a bank
 * dispute. A refund always takes the same share off the batch cooker's net, whoever is
 * at fault (MajorD, 27/12). A lost dispute is advanced by Lab’s Food until the team names
 * who bears it: the batch cooker, whose share is then taken back, or Lab’s Food.
 */
@Injectable()
export class PaymentIncidentsService {
  private readonly logger = new Logger(PaymentIncidentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: ChefPayoutsService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly team: TeamAlertsService,
  ) {}

  /** What Stripe refunded so far on a payment, `cumulativeCents` in all. */
  async recordRefund(input: {
    payment: { id: string; amountTtc: number };
    chargeId: string;
    cumulativeCents: number;
  }): Promise<void> {
    const { payment } = input;
    const known = await this.prisma.paymentIncident.aggregate({
      where: { paymentId: payment.id, kind: 'refund' },
      _sum: { amountCents: true },
    });
    const before = known._sum.amountCents ?? 0;
    if (input.cumulativeCents <= before) return;
    await this.takeBack({
      kind: 'refund',
      externalId: `refund:${input.chargeId}:${input.cumulativeCents}`,
      payment,
      keptBeforeCents: payment.amountTtc - before,
      amountCents: input.cumulativeCents - before,
    });
  }

  /** URSSAF took a settled request back: the whole payment. */
  async recordReprise(payment: { id: string; amountTtc: number }, reason: string) {
    await this.takeBack({
      kind: 'reprise',
      externalId: `reprise:${payment.id}`,
      payment,
      keptBeforeCents: payment.amountTtc,
      amountCents: payment.amountTtc,
      reason,
    });
  }

  /**
   * The row is written first, `pending`: if the process stops before the share is taken
   * back, the team still sees it.
   */
  private async takeBack(input: {
    kind: 'refund' | 'reprise';
    externalId: string;
    payment: { id: string };
    keptBeforeCents: number;
    amountCents: number;
    reason?: string;
  }): Promise<void> {
    const { chefProfileId } = await this.bookingOf(input.payment.id);
    const { count } = await this.prisma.paymentIncident.createMany({
      data: {
        kind: input.kind,
        externalId: input.externalId,
        paymentId: input.payment.id,
        chefProfileId,
        amountCents: input.amountCents,
        reason: input.reason?.slice(0, 255) ?? null,
        recoveryStatus: 'pending',
      },
      skipDuplicates: true,
    });
    if (count === 0) return;
    const share = await this.payouts.takeBackShare({
      paymentId: input.payment.id,
      keptBeforeCents: input.keptBeforeCents,
      keptAfterCents: Math.max(0, input.keptBeforeCents - input.amountCents),
      key: input.externalId,
    });
    const incident = await this.prisma.paymentIncident.update({
      where: { externalId: input.externalId },
      data: {
        chefShareCents: share.shareCents,
        recoveryStatus: share.status,
        recoveryReference: share.reference,
      },
      select: SELECT,
    });
    await this.journal(incident, `payment.${input.kind}_recorded`);
    if (share.shareCents > 0) await this.tellChef(incident);
    const what =
      input.kind === 'refund'
        ? `Un remboursement de ${euros(input.amountCents)} a été fait au client.`
        : `L’URSSAF a repris un paiement de ${euros(input.amountCents)}. La session est de nouveau à payer.`;
    await this.tellTeam(incident, {
      title: input.kind === 'refund' ? 'Remboursement enregistré' : 'Reprise de l’URSSAF',
      message: `${what} ${shareSentence(incident)}`,
      note: 'Il reste à établir l’avoir du client.',
    });
  }

  /**
   * A bank dispute on a card payment of a prestation, of a cancellation fee or of a
   * batch cooker's subscription. False when the charge is none of these.
   */
  async handleDispute(
    type: 'created' | 'closed',
    dispute: Stripe.Dispute,
  ): Promise<boolean> {
    const intentId =
      typeof dispute.payment_intent === 'string'
        ? dispute.payment_intent
        : dispute.payment_intent?.id;
    if (!intentId) return false;
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId: intentId },
      select: {
        id: true,
        amountTtc: true,
        refundedAmount: true,
        booking: { select: { chefProfileId: true } },
      },
    });
    const charge = payment
      ? null
      : await this.prisma.chefSubscriptionCharge.findUnique({
          where: { stripePaymentIntentId: intentId },
          select: { chefProfileId: true },
        });
    const chefProfileId = payment?.booking.chefProfileId ?? charge?.chefProfileId;
    if (!chefProfileId) return false;

    // Written on both events: Stripe does not promise their order.
    await this.prisma.paymentIncident.createMany({
      data: {
        kind: 'dispute',
        externalId: dispute.id,
        paymentId: payment?.id ?? null,
        chefProfileId,
        amountCents: dispute.amount,
        reason: dispute.reason,
        status: 'open',
      },
      skipDuplicates: true,
    });
    if (type === 'created') {
      const incident = await this.prisma.paymentIncident.findUniqueOrThrow({
        where: { externalId: dispute.id },
        select: SELECT,
      });
      if (incident.status !== 'open') return true;
      await this.journal(incident, 'payment.dispute_created');
      await this.tellTeam(incident, {
        title: 'Paiement contesté auprès de la banque',
        message: `Un paiement de ${euros(dispute.amount)} est contesté. Répondez dans Stripe avant la date limite, sinon la contestation est perdue.`,
        note: 'Rien n’est retiré au batch cooker tant que vous ne le décidez pas.',
      });
      return true;
    }

    const lost = dispute.status === 'lost';
    const { count } = await this.prisma.paymentIncident.updateMany({
      where: { externalId: dispute.id, status: 'open' },
      data: { status: lost ? 'lost' : 'won' },
    });
    if (count === 0) return true;
    if (lost && payment) {
      // The bank gave the money back: totals and the attestation must not count it.
      const refundedAmount = Math.min(
        payment.amountTtc,
        (payment.refundedAmount ?? 0) + dispute.amount,
      );
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          refundedAmount,
          refundedAt: new Date(),
          status: refundedAmount >= payment.amountTtc ? 'refunded' : 'partially_refunded',
        },
      });
    }
    const incident = await this.prisma.paymentIncident.findUniqueOrThrow({
      where: { externalId: dispute.id },
      select: SELECT,
    });
    await this.journal(incident, 'payment.dispute_closed');
    await this.tellTeam(incident, {
      title: lost ? 'Contestation perdue' : 'Contestation gagnée',
      message: lost
        ? `La banque a rendu ${euros(dispute.amount)} au payeur. ${payment ? 'Dites dans la console, Transactions, « Remboursements », qui la supporte.' : 'C’est un abonnement de batch cooker.'}`
        : `Le paiement de ${euros(dispute.amount)} est conservé.`,
    });
    return true;
  }

  /**
   * The client paid more than was due: the team gives it back in Stripe, and
   * `charge.refunded` then takes the batch cooker's share of it.
   */
  async reportOverpayment(
    payment: { id: string; bookingId: string },
    amountCents: number,
  ): Promise<void> {
    this.logger.error({
      event: 'payment.overpaid',
      paymentId: payment.id,
      bookingId: payment.bookingId,
      amountCents,
    });
    await this.audit.record({
      actorType: 'system',
      action: 'payment.overpaid',
      subjectType: 'booking',
      subjectId: payment.bookingId,
      metadata: { paymentId: payment.id, amountCents },
    });
    const booking = await this.prisma.booking.findUnique({
      where: { id: payment.bookingId },
      select: { reference: true },
    });
    await this.team.send({
      label: 'payment-overpaid',
      title: 'Trop-perçu à rembourser',
      message: `Le client a payé ${euros(amountCents)} de plus que ce qui était dû. Remboursez cette somme dans Stripe.`,
      note: 'La part du batch cooker sera reprise dans la même proportion au moment du remboursement.',
      reference: booking?.reference,
      path: `/reservations/${payment.bookingId}`,
    });
  }

  /** What the bank took back on a payment through lost disputes. */
  async lostToDisputes(paymentId: string): Promise<number> {
    const { _sum } = await this.prisma.paymentIncident.aggregate({
      where: { paymentId, kind: 'dispute', status: 'lost' },
      _sum: { amountCents: true },
    });
    return _sum.amountCents ?? 0;
  }

  // ── Console ───────────────────────────────────────────────────────────────

  /** `GET /admin/payment-incidents`: what waits for the team, or everything. */
  async list(open: boolean) {
    const where = open ? OPEN : {};
    const [rows, openCount] = await Promise.all([
      this.prisma.paymentIncident.findMany({
        where,
        select: SELECT,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.paymentIncident.count({ where: OPEN }),
    ]);
    return { openCount, items: rows.map(toView) };
  }

  /** `PATCH /admin/payment-incidents/{id}`: what the team did by hand. */
  async update(
    clerkUserId: string,
    id: string,
    input: { creditNoteNumber?: string; recoveryReference?: string },
  ) {
    const admin = await this.users.ensurePersistedFromClerk(clerkUserId);
    const incident = await this.prisma.paymentIncident.findUnique({
      where: { id },
      select: SELECT,
    });
    if (!incident) throw new NotFoundException('No payment incident with this id.');
    if (input.recoveryReference && incident.recoveryStatus !== 'pending') {
      throw new ConflictException({
        code: 'NOTHING_TO_RECOVER',
        message: 'The batch cooker’s share is not waiting to be taken back.',
      });
    }
    if (input.creditNoteNumber && !TO_CREDIT.includes(incident.kind)) {
      throw new ConflictException({
        code: 'NO_CREDIT_NOTE_EXPECTED',
        message: 'A bank dispute calls for no credit note.',
      });
    }
    const updated = await this.prisma.paymentIncident.update({
      where: { id },
      data: {
        ...(input.creditNoteNumber ? { creditNoteNumber: input.creditNoteNumber } : {}),
        ...(input.recoveryReference
          ? { recoveryStatus: 'recovered', recoveryReference: input.recoveryReference }
          : {}),
      },
      select: SELECT,
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'payment.incident_updated',
      subjectType: 'payment_incident',
      subjectId: id,
      metadata: { ...input },
    });
    return toView(updated);
  }

  /** `POST /admin/payment-incidents/{id}/fault`: who bears a lost dispute. Said once. */
  async nameFault(clerkUserId: string, id: string, fault: 'chef' | 'platform') {
    const admin = await this.users.ensurePersistedFromClerk(clerkUserId);
    const incident = await this.prisma.paymentIncident.findUnique({
      where: { id },
      select: SELECT,
    });
    if (!incident) throw new NotFoundException('No payment incident with this id.');
    const { payment } = incident;
    if (incident.kind !== 'dispute' || incident.status !== 'lost' || !payment) {
      throw new ConflictException({
        code: 'NO_FAULT_TO_NAME',
        message: 'Only a lost bank dispute on a prestation has someone to bear it.',
      });
    }
    // Claimed first, `pending` for a batch cooker: a stop midway leaves the share to
    // take back in the team's list, never a second reversal.
    const { count } = await this.prisma.paymentIncident.updateMany({
      where: { id, status: 'lost', fault: null },
      data: { fault, ...(fault === 'chef' && { recoveryStatus: 'pending' }) },
    });
    if (count === 0) {
      throw new ConflictException({
        code: 'FAULT_ALREADY_NAMED',
        message: 'Who bears this dispute was already decided.',
      });
    }
    let updated = { ...incident, fault: fault as string | null };
    if (fault === 'chef') {
      const { amountTtc, refundedAmount } = await this.prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
        select: { amountTtc: true, refundedAmount: true },
      });
      // The dispute is already counted in `refundedAmount`.
      const keptAfterCents = Math.max(0, amountTtc - (refundedAmount ?? 0));
      const share = await this.payouts.takeBackShare({
        paymentId: payment.id,
        keptBeforeCents: Math.min(amountTtc, keptAfterCents + incident.amountCents),
        keptAfterCents,
        key: `dispute:${id}`,
      });
      updated = await this.prisma.paymentIncident.update({
        where: { id },
        data: {
          chefShareCents: share.shareCents,
          recoveryStatus: share.status,
          recoveryReference: share.reference,
        },
        select: SELECT,
      });
      if (share.shareCents > 0) await this.tellChef(updated);
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'payment.dispute_fault_named',
      subjectType: 'payment_incident',
      subjectId: id,
      metadata: { fault, chefShareCents: updated.chefShareCents },
    });
    return toView(updated);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async bookingOf(paymentId: string) {
    const { booking } = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { booking: { select: { chefProfileId: true } } },
    });
    return booking;
  }

  /** `error` on purpose: it reaches Sentry, so an unset e-mail hides nothing. */
  private async journal(incident: Incident, action: string) {
    this.logger.error({
      event: action,
      incidentId: incident.id,
      paymentId: incident.payment?.id ?? null,
      amountCents: incident.amountCents,
      chefShareCents: incident.chefShareCents,
      recoveryStatus: incident.recoveryStatus,
    });
    await this.audit.record({
      actorType: 'system',
      action,
      subjectType: 'payment_incident',
      subjectId: incident.id,
      metadata: {
        paymentId: incident.payment?.id ?? null,
        bookingId: incident.payment?.booking.id ?? null,
        amountCents: incident.amountCents,
        chefShareCents: incident.chefShareCents,
        recoveryStatus: incident.recoveryStatus,
      },
    });
  }

  private async tellChef(incident: Incident) {
    const { userId } = incident.chefProfile;
    if (!userId || !incident.payment) return;
    try {
      await this.notifications.notify(userId, 'payout.adjusted', {
        type: 'booking',
        id: incident.payment.booking.id,
      });
    } catch (error) {
      this.logger.error({
        event: 'payment.incident_bell_failed',
        incidentId: incident.id,
        reason: error instanceof Error ? error.message : 'unknown error',
      });
    }
  }

  private async tellTeam(
    incident: Incident,
    copy: { title: string; message: string; note?: string },
  ) {
    const booking = incident.payment?.booking;
    await this.team.send({
      ...copy,
      label: `payment-incident:${incident.kind}`,
      reference: booking?.reference,
      path: booking ? `/reservations/${booking.id}` : '/transactions',
    });
  }
}

function shareSentence(incident: Incident): string {
  const share = euros(incident.chefShareCents);
  if (incident.recoveryStatus === 'pending') {
    return `La part du batch cooker (${share}) est à reprendre à la main.`;
  }
  return incident.chefShareCents > 0
    ? `La part du batch cooker (${share}) a été reprise.`
    : 'Rien n’est à reprendre au batch cooker.';
}

function toView(row: Incident) {
  const { chefProfile, payment, ...incident } = row;
  // The rate frozen with the payment, as the dashboard's revenue reads it. A batch
  // cooker's subscription is not a booking payment: its VAT is on its own invoice.
  const vatRateBps = payment
    ? (payment.cancellationCharge?.vatRateBps ??
      payment.chefPayout?.vatRateBps ??
      serviceVatRateBps(payment.paidAt ?? row.createdAt))
    : null;
  const amountHtCents =
    vatRateBps === null
      ? null
      : Math.round((row.amountCents * 10_000) / (10_000 + vatRateBps));
  return {
    ...incident,
    createdAt: row.createdAt.toISOString(),
    faultDue: row.kind === 'dispute' && row.status === 'lost' && !!payment && !row.fault,
    creditNoteDue: TO_CREDIT.includes(row.kind) && !row.creditNoteNumber,
    chef: { id: chefProfile.id, name: chefProfile.displayName },
    subject: payment ? payment.purpose : 'chef_subscription',
    paymentMethod: payment?.method ?? null,
    invoiceNumber: payment?.invoice?.invoiceNumber ?? null,
    booking: payment
      ? {
          id: payment.booking.id,
          reference: payment.booking.reference,
          clientName: payment.booking.client.fullName ?? payment.booking.client.email,
        }
      : null,
    vatRateBps,
    amountHtCents,
    amountVatCents: amountHtCents === null ? null : row.amountCents - amountHtCents,
  };
}
