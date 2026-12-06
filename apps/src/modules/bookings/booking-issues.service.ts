import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/services/messaging.service';
import { UsersService } from '../users/users.service';
import { BookingsService } from './bookings.service';
import {
  ISSUE_REASON_LABELS,
  IssueReason,
  IssueResolution,
  ListIssuesQueryDto,
  ReportIssueDto,
} from './dto/report-issue.dto';

const WHEN = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});

/** The thread line the team reads: the prestation, the reason, the batch cooker's words. */
export function issueMessage(
  booking: { reference: string | null; startsAt: Date },
  dto: ReportIssueDto,
): string {
  const prestation = booking.reference ? `prestation ${booking.reference}` : 'prestation';
  const lines = [
    `Signalement · ${prestation} du ${WHEN.format(booking.startsAt)}`,
    `Motif : ${ISSUE_REASON_LABELS[dto.reason]}`,
  ];
  const details = dto.details?.trim();
  if (details) lines.push(`Précision : ${details}`);
  return lines.join('\n');
}

/**
 * « Signaler un problème » (MajorD 06/12). Once its date has passed a prestation's
 * steps close (`SESSION_DATE_PASSED`): what happened is no longer the batch cooker's
 * to record, they tell Lab's Food. The report lands in their support thread, which
 * alerts the team by email as any message there does, and is kept as a report the
 * team settles in the console (`GET /admin/bookings/issues`).
 */
@Injectable()
export class BookingIssuesService {
  private readonly logger = new Logger(BookingIssuesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
  ) {}

  /** `POST /chef/bookings/{id}/report-issue`. */
  async report(clerkUserId: string, id: string, dto: ReportIssueDto) {
    const chef = await this.users.ensurePersistedFromClerk(clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: { id, chefProfile: { userId: chef.id } },
      select: { id: true, reference: true, startsAt: true, status: true },
    });
    if (!booking) {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    if (booking.status === 'cancelled') {
      throw new ConflictException({
        code: 'BOOKING_LOCKED',
        message: 'This prestation is cancelled.',
      });
    }

    const open = await this.prisma.bookingIssue.findFirst({
      where: { bookingId: id, resolvedAt: null },
      select: { id: true },
    });
    if (open) {
      throw new ConflictException({
        code: 'ISSUE_ALREADY_OPEN',
        message: 'A report on this prestation is already waiting for Lab’s Food.',
      });
    }

    const details = dto.details?.trim() || null;
    const issue = await this.prisma.bookingIssue.create({
      data: { bookingId: id, reportedByUserId: chef.id, reason: dto.reason, details },
      select: { id: true, createdAt: true },
    });
    await this.messaging.writeToTeam(chef, issueMessage(booking, dto));
    // The reason only: the batch cooker's own words stay in the thread.
    await this.audit.record({
      actorType: 'chef',
      actorUserId: chef.id,
      action: 'booking.issue_reported',
      subjectType: 'booking',
      subjectId: id,
      metadata: {
        issueId: issue.id,
        reason: dto.reason,
        status: booking.status,
        withDetails: details !== null,
      },
    });
    return { id: issue.id, reportedAt: issue.createdAt.toISOString() };
  }

  /** `GET /admin/bookings/issues`: the open ones by default, newest first. */
  async listForAdmin(query: ListIssuesQueryDto) {
    const state = query.state ?? 'open';
    const rows = await this.prisma.bookingIssue.findMany({
      where:
        state === 'open'
          ? { resolvedAt: null }
          : state === 'resolved'
            ? { resolvedAt: { not: null } }
            : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        booking: {
          select: {
            id: true,
            reference: true,
            startsAt: true,
            endsAt: true,
            status: true,
            client: { select: { id: true, fullName: true } },
            chefProfile: { select: { id: true, displayName: true, userId: true } },
          },
        },
      },
    });
    const open = await this.prisma.bookingIssue.count({ where: { resolvedAt: null } });
    return {
      data: rows.map((row) => ({
        id: row.id,
        reason: row.reason,
        reasonLabel: ISSUE_REASON_LABELS[row.reason as IssueReason] ?? row.reason,
        details: row.details,
        createdAt: row.createdAt,
        resolution: row.resolution,
        resolvedAt: row.resolvedAt,
        booking: {
          id: row.booking.id,
          reference: row.booking.reference,
          startsAt: row.booking.startsAt,
          endsAt: row.booking.endsAt,
          status: row.booking.status,
          client: { id: row.booking.client.id, fullName: row.booking.client.fullName },
          chef: row.booking.chefProfile
            ? {
                id: row.booking.chefProfile.id,
                displayName: row.booking.chefProfile.displayName,
                // To open their thread with the team: « Répondre dans la messagerie ».
                userId: row.booking.chefProfile.userId,
              }
            : null,
        },
      })),
      counts: { open },
    };
  }

  /**
   * `POST /admin/bookings/issues/{issueId}/resolve`. `completed` and `cancelled` go
   * through the admin's ordinary status change (`delivered`, `cancelled`), with its
   * alerts and audit; the report is closed only once that change went through.
   */
  async resolve(clerkUserId: string, issueId: string, resolution: IssueResolution) {
    const issue = await this.prisma.bookingIssue.findUnique({
      where: { id: issueId },
      select: { id: true, bookingId: true, resolvedAt: true },
    });
    if (!issue) {
      throw new NotFoundException({
        code: 'ISSUE_NOT_FOUND',
        message: 'No such report.',
      });
    }
    if (issue.resolvedAt) {
      throw new ConflictException({
        code: 'ISSUE_RESOLVED',
        message: 'This report is already settled.',
      });
    }
    const admin = await this.users.ensurePersistedFromClerk(clerkUserId);
    if (resolution !== 'dismissed') {
      await this.bookings.update('admin', clerkUserId, issue.bookingId, {
        status: resolution === 'completed' ? 'delivered' : 'cancelled',
      });
    }
    const resolved = await this.prisma.bookingIssue.update({
      where: { id: issue.id },
      data: { resolution, resolvedAt: new Date(), resolvedByUserId: admin.id },
      select: { id: true, resolution: true, resolvedAt: true },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'booking.issue_resolved',
      subjectType: 'booking',
      subjectId: issue.bookingId,
      metadata: { issueId: issue.id, resolution },
    });
    this.logger.log({ event: 'booking.issue_resolved', issueId, resolution });
    return resolved;
  }
}
