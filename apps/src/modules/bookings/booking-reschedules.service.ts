import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import { shortName } from '../messaging/domain/messaging.rules';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { BookingsMailer } from './bookings.mailer';
import { schedule } from './bookings.shared';
import { RESCHEDULE_VIEW, RescheduleRow, toRescheduleView } from './bookings.views';
import { overlapOrChangedMeanwhile } from './domain/booking-overlap';
import { clearHandSetDates, moveEffects } from './domain/move-effects';
import {
  type RescheduleDecision,
  type RescheduleKind,
  type RescheduleReason,
  type RescheduleRefusal,
  type RescheduleSide,
  decisionRefusal,
  rescheduleCheck,
  rescheduleExpiry,
} from './domain/reschedule.rules';

/** What a proposal needs of its booking: the time, and who to tell. */
const BOOKING_SELECT = {
  id: true,
  reference: true,
  status: true,
  chefProfileId: true,
  startsAt: true,
  endsAt: true,
  // The menu freeze, kept across a move once it set in.
  concludedAt: true,
  createdAt: true,
  menuFrozenAt: true,
  // Bought groceries narrow a late move to 3 days.
  groceriesValidatedAt: true,
  clientId: true,
  client: { select: { email: true, fullName: true } },
  chefProfile: {
    select: {
      displayName: true,
      userId: true,
      user: { select: { email: true, fullName: true } },
    },
  },
} as const;

type Booking = Prisma.BookingGetPayload<{ select: typeof BOOKING_SELECT }>;

const notFound = () =>
  new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });

const REFUSALS: Record<RescheduleRefusal, string> = {
  BOOKING_NOT_RESCHEDULABLE:
    'Only a confirmed prestation can move, to a time far enough ahead: more than 48 h ' +
    'away, or at least 2 h away for a late move.',
  RESCHEDULE_TOO_LATE:
    'Less than 2 h before the start, the prestation can no longer move.',
  RESCHEDULE_LIMIT_REACHED:
    'This prestation was already moved as far as allowed: once by each side, and ' +
    'once inside the last 48 h.',
  RESCHEDULE_OUT_OF_WINDOW:
    'The new date is too far: at most 30 days after the first date, 14 for a late ' +
    'move, 3 once the groceries are bought.',
};

const refused = (code: RescheduleRefusal) =>
  new ConflictException({ code, message: REFUSALS[code] });

/**
 * Moving a confirmed prestation: one side proposes a new start with a reason, the
 * other confirms it. The duration, price and payments stay. Ordinary moves (more
 * than 48 h before) and late ones (an unforeseen event, until 2 h before) follow
 * `rescheduleCheck`. The new time is checked when proposed and again when
 * confirmed, and not held meanwhile. Once moved, the reminders run again for the
 * new date, the « à manger avant » dates set by hand go, a frozen menu stays
 * frozen, and a groceries hold not spent is placed again (`realignMoved`).
 * An admin moves a booking directly with `PATCH /admin/bookings/:id`.
 */
@Injectable()
export class BookingReschedulesService {
  private readonly logger = new Logger(BookingReschedulesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly availability: AvailabilityService,
    private readonly mailer: BookingsMailer,
    private readonly notifications: NotificationsService,
  ) {}

  async propose(
    side: RescheduleSide,
    clerkUserId: string,
    bookingId: string,
    body: { startsAt: Date; reason: RescheduleReason; reasonNote?: string },
  ) {
    const { startsAt } = body;
    const { userId, booking } = await this.load(side, clerkUserId, bookingId);
    const now = new Date();
    const kind = await this.check(booking, startsAt, side, now);
    if (startsAt.getTime() === booking.startsAt.getTime()) {
      throw new UnprocessableEntityException({
        code: 'VALIDATION_FAILED',
        message: 'This is already the prestation’s time.',
      });
    }
    if (
      startsAt.getUTCMinutes() !== 0 ||
      startsAt.getUTCSeconds() !== 0 ||
      startsAt.getUTCMilliseconds() !== 0
    ) {
      // Paris is a whole number of hours from UTC: on the hour in UTC is on the hour in Paris.
      throw new UnprocessableEntityException({
        code: 'VALIDATION_FAILED',
        message: 'A new time starts on the hour.',
      });
    }
    await this.availability.assertNoOtherBooking(
      booking.chefProfileId,
      startsAt,
      endFor(booking, startsAt),
      booking.id,
    );

    // A lapsed proposal the hourly job has not marked yet must not block a new one.
    await this.prisma.bookingReschedule.updateMany({
      where: { bookingId, status: 'pending', expiresAt: { lte: now } },
      data: { status: 'expired', decidedAt: now },
    });
    let proposal: RescheduleRow;
    try {
      proposal = await this.prisma.bookingReschedule.create({
        data: {
          bookingId,
          proposedByRole: side,
          proposedByUserId: userId,
          fromStartsAt: booking.startsAt,
          toStartsAt: startsAt,
          kind,
          reason: body.reason,
          reasonNote: body.reason === 'other' ? body.reasonNote?.trim() : null,
          expiresAt: rescheduleExpiry(now, booking.startsAt, kind),
        },
        select: RESCHEDULE_VIEW,
      });
    } catch (error) {
      // `uq_booking_reschedules_open`: one open proposal per booking.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'RESCHEDULE_PENDING',
          message: 'A new time is already waiting for an answer.',
        });
      }
      throw error;
    }
    this.logger.log({
      event: 'reschedule.proposed',
      bookingId,
      rescheduleId: proposal.id,
      role: side,
      kind,
      reason: body.reason,
    });

    const other = side === 'client' ? 'chef' : 'client';
    await this.bell(booking, other, `booking.reschedule_proposed${lateSuffix(kind)}`);
    await this.mailer
      .rescheduleProposed({
        bookingId,
        reference: booking.reference,
        from: booking.startsAt,
        to: startsAt,
        expiresAt: proposal.expiresAt,
        proposerName: nameOf(booking, side),
        recipient: { ...contactOf(booking, other), side: other },
      })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'reschedule.mail_failed', bookingId, rescheduleId: proposal.id },
          stackOf(error),
        ),
      );
    return toRescheduleView(proposal);
  }

  /** The other side confirms or declines; the proposer withdraws. */
  async decide(
    side: RescheduleSide,
    clerkUserId: string,
    bookingId: string,
    decision: RescheduleDecision,
  ) {
    const { booking } = await this.load(side, clerkUserId, bookingId);
    const proposal = await this.prisma.bookingReschedule.findFirst({
      where: { bookingId, status: 'pending' },
      select: RESCHEDULE_VIEW,
    });
    if (!proposal) {
      throw new NotFoundException({
        code: 'RESCHEDULE_NOT_FOUND',
        message: 'No new time is waiting for an answer.',
      });
    }
    const refusal = decisionRefusal(
      proposal.proposedByRole as RescheduleSide,
      side,
      decision,
    );
    if (refusal) {
      throw new ConflictException({
        code: refusal,
        message:
          refusal === 'RESCHEDULE_OWN_PROPOSAL'
            ? 'The other side confirms or declines a new time; you can withdraw yours.'
            : 'Only who proposed a new time can withdraw it.',
      });
    }
    const now = new Date();
    if (proposal.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.bookingReschedule.updateMany({
        where: { id: proposal.id, status: 'pending' },
        data: { status: 'expired', decidedAt: now },
      });
      throw new ConflictException({
        code: 'RESCHEDULE_EXPIRED',
        message: 'This new time was not confirmed in time: the prestation keeps its own.',
      });
    }

    if (decision === 'accepted') {
      const to = proposal.toStartsAt;
      if (booking.startsAt.getTime() !== proposal.fromStartsAt.getTime()) {
        throw refused('BOOKING_NOT_RESCHEDULABLE');
      }
      // Checked again as the proposer's move: the dates and the limits may have
      // changed since (another move accepted, groceries bought).
      await this.check(booking, to, proposal.proposedByRole as RescheduleSide, now);
      const endsAt = endFor(booking, to);
      await this.availability.assertNoOtherBooking(
        booking.chefProfileId,
        to,
        endsAt,
        booking.id,
      );
      await this.prisma
        .$transaction(async (tx) => {
          const settled = await tx.bookingReschedule.updateMany({
            where: { id: proposal.id, status: 'pending' },
            data: { status: 'accepted', decidedAt: now },
          });
          if (settled.count === 0) throw answeredMeanwhile();
          // Only from the time and status read: a payment or an admin acting
          // meanwhile is reloaded, never overwritten.
          await tx.booking.update({
            where: {
              id: booking.id,
              status: 'confirmed',
              startsAt: proposal.fromStartsAt,
            },
            data: { ...schedule(to, endsAt), ...moveEffects(booking, now) },
          });
          await clearHandSetDates(tx, booking.id);
        })
        .catch(overlapOrChangedMeanwhile);
    } else {
      const { count } = await this.prisma.bookingReschedule.updateMany({
        where: { id: proposal.id, status: 'pending' },
        data: { status: decision, decidedAt: now },
      });
      if (count === 0) throw answeredMeanwhile();
    }
    this.logger.log({
      event: 'reschedule.decided',
      bookingId,
      rescheduleId: proposal.id,
      role: side,
      decision,
    });

    if (decision !== 'withdrawn') {
      const proposer = proposal.proposedByRole as RescheduleSide;
      await this.bell(booking, proposer, `booking.reschedule_${decision}`);
      await this.mailer
        .rescheduleAnswered({
          bookingId,
          reference: booking.reference,
          from: proposal.fromStartsAt,
          to: proposal.toStartsAt,
          accepted: decision === 'accepted',
          answererName: nameOf(booking, side),
          recipient: { ...contactOf(booking, proposer), side: proposer },
        })
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'reschedule.mail_failed', bookingId, rescheduleId: proposal.id },
            stackOf(error),
          ),
        );
    }
    return toRescheduleView({ ...proposal, status: decision, decidedAt: now });
  }

  /** Proposals nobody answered in time lapse; the prestation keeps its time. */
  // Every 10 minutes: a late move has 12 h to be answered, never past 2 h before.
  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'booking-reschedules-expiry' })
  @MonitoredCron('booking-reschedules-expiry', {
    checkinMargin: 10,
    maxRuntime: 10,
    failureIssueThreshold: 2,
  })
  async expireDue(now: Date = new Date()): Promise<number> {
    const started = Date.now();
    try {
      const due = await this.prisma.bookingReschedule.findMany({
        where: { status: 'pending', expiresAt: { lte: now } },
        select: {
          id: true,
          booking: {
            select: {
              id: true,
              clientId: true,
              chefProfile: { select: { userId: true } },
            },
          },
        },
        take: 200,
      });
      let count = 0;
      for (const row of due) {
        const settled = await this.prisma.bookingReschedule.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: 'expired', decidedAt: now },
        });
        if (settled.count === 0) continue;
        count += 1;
        // Both are told: the prestation keeps its time.
        for (const userId of [row.booking.clientId, row.booking.chefProfile.userId]) {
          await this.notifications
            .notify(userId, 'booking.reschedule_expired', {
              type: 'booking',
              id: row.booking.id,
            })
            .catch((error: unknown) =>
              this.logger.error(
                { event: 'reschedule.bell_failed', rescheduleId: row.id },
                stackOf(error),
              ),
            );
        }
      }
      this.logger.log({
        event: 'job.reschedules_expired',
        expired: count,
        ms: Date.now() - started,
      });
      return count;
    } catch (error) {
      jobFailed(error);
      this.logger.error({ event: 'job.reschedules_expired_failed' }, stackOf(error));
      return 0;
    }
  }

  /** The rules of a move, read against the moves already accepted. */
  private async check(
    booking: Booking,
    newStart: Date,
    side: RescheduleSide,
    now: Date,
  ): Promise<RescheduleKind> {
    const accepted = await this.prisma.bookingReschedule.findMany({
      where: { bookingId: booking.id, status: 'accepted' },
      orderBy: { createdAt: 'asc' },
      select: { proposedByRole: true, kind: true, fromStartsAt: true },
    });
    const result = rescheduleCheck({
      status: booking.status,
      currentStart: booking.startsAt,
      newStart,
      now,
      side,
      accepted,
      groceriesBought: booking.groceriesValidatedAt !== null,
    });
    if ('refusal' in result) throw refused(result.refusal);
    return result.kind;
  }

  /**
   * `GET …/:id/reschedule/busy`: the hours the screen bars on the chosen day, the
   * batch cooker's other prestations. At most 31 days at once.
   */
  async busy(
    side: RescheduleSide,
    clerkUserId: string,
    bookingId: string,
    from: Date,
    to: Date,
  ) {
    if (
      to.getTime() <= from.getTime() ||
      to.getTime() - from.getTime() > 31 * 86_400_000
    ) {
      throw new UnprocessableEntityException({
        code: 'VALIDATION_FAILED',
        message: '`to` must follow `from`, at most 31 days later.',
      });
    }
    const { booking } = await this.load(side, clerkUserId, bookingId);
    return {
      busy: await this.availability.otherBookings(
        booking.chefProfileId,
        from,
        to,
        booking.id,
      ),
    };
  }

  /** The bell of one side; best-effort, the e-mail goes anyway. */
  private async bell(booking: Booking, side: RescheduleSide, type: string) {
    const userId = side === 'client' ? booking.clientId : booking.chefProfile.userId;
    await this.notifications
      .notify(userId, type, { type: 'booking', id: booking.id })
      .catch((error: unknown) =>
        this.logger.error(
          { event: 'reschedule.bell_failed', bookingId: booking.id, type },
          stackOf(error),
        ),
      );
  }

  /** The caller's own booking, as client or as batch cooker; anyone else's is a 404. */
  private async load(side: RescheduleSide, clerkUserId: string, bookingId: string) {
    const caller =
      side === 'client'
        ? await this.users
            .ensurePersistedFromClerk(clerkUserId)
            .then((user) => ({ userId: user.id, scope: { clientId: user.id } }))
        : await this.users.chefIdentity(clerkUserId).then((chef) => ({
            userId: chef.userId,
            scope: { chefProfileId: chef.chefProfileId },
          }));
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, ...caller.scope },
      select: BOOKING_SELECT,
    });
    if (!booking) throw notFound();
    return { userId: caller.userId, booking };
  }
}

/** A late move rings louder: its own bell, 12 h to answer. */
const lateSuffix = (kind: RescheduleKind) => (kind === 'late' ? '_late' : '');

/** The duration stays: the new end follows the new start. */
const endFor = (booking: Booking, startsAt: Date) =>
  new Date(startsAt.getTime() + booking.endsAt.getTime() - booking.startsAt.getTime());

/** How one side is named to the other: the page name, or first name and initial. */
const nameOf = (booking: Booking, side: RescheduleSide) =>
  side === 'chef' ? booking.chefProfile.displayName : shortName(booking.client.fullName);

const contactOf = (booking: Booking, side: RescheduleSide) =>
  side === 'chef' ? booking.chefProfile.user : booking.client;

/** Two answers at once: the second finds the proposal settled. */
const answeredMeanwhile = () =>
  new ConflictException({
    code: 'CHANGED_MEANWHILE',
    message: 'This new time was answered meanwhile. Reload the prestation.',
  });
