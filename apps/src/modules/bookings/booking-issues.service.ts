import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/services/messaging.service';
import { UsersService } from '../users/users.service';
import { ISSUE_REASON_LABELS, ReportIssueDto } from './dto/report-issue.dto';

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
 * alerts the team by email as any message there does, and is kept in the audit log.
 */
@Injectable()
export class BookingIssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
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

    await this.messaging.writeToTeam(chef, issueMessage(booking, dto));
    const reportedAt = new Date();
    // The reason only: the batch cooker's own words stay in the thread.
    await this.audit.record({
      actorType: 'chef',
      actorUserId: chef.id,
      action: 'booking.issue_reported',
      subjectType: 'booking',
      subjectId: id,
      metadata: {
        reason: dto.reason,
        status: booking.status,
        withDetails: Boolean(dto.details?.trim()),
      },
    });
    return { reportedAt: reportedAt.toISOString() };
  }
}
