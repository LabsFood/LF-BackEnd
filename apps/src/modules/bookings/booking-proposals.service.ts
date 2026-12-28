import { moveAndTell } from './move-and-tell';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest } from '../../common/logging/request-context';
import { PrismaService } from '../../prisma/prisma.service';
import { changedMeanwhile, movedMeanwhile } from '../dishes/dishes.service';
import { passMemosOn } from '../household/pass-memos';
import { NotificationsService } from '../notifications/notifications.service';
import { contractConsentRequired } from './domain/contract.errors';
import {
  acceptedConsents,
  chefShops,
  contractGaps,
  mandateProof,
  mergeConsents,
} from './domain/contract.rules';
import { ContractConsentsDto } from './dto/bookings.dto';
import { BookingAccessService } from './booking-access.service';
import { Caller, notFound } from './bookings.shared';

/**
 * A batch cooker's proposal (MajorD, 15/12): the client accepts it, declines it, or
 * lets it run out.
 */
@Injectable()
export class BookingProposalsService {
  private readonly logger = new Logger(BookingProposalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly access: BookingAccessService,
  ) {}

  /**
   * The client accepts a proposal: the booking is `confirmed` and paid after the
   * session, like an accepted offer. The booking boxes it needs are ticked here,
   * in the same call; the contract is concluded now.
   */
  async acceptProposal(clerkUserId: string, id: string, dto: ContractConsentsDto) {
    const caller = await this.access.caller('client', clerkUserId);
    const now = new Date();
    const booking = await this.openProposal(caller, id, now);

    const consents = mergeConsents(booking, acceptedConsents(dto, now));
    const missing = contractGaps(consents, {
      chefShops: chefShops(booking.serviceOffer, booking),
      startsAt: booking.startsAt,
      latestConclusion: now,
      bookedAt: booking.createdAt,
    });
    if (missing.length) throw contractConsentRequired(missing, 'booking');

    await this.prisma
      .$transaction(async (tx) => {
        await tx.booking.update({
          where: { id, status: 'pending', proposalAcceptedAt: null },
          data: {
            ...consents,
            ...mandateProof(
              !booking.deboursMandateAcceptedAt &&
                consents.deboursMandateAcceptedAt !== null,
              currentRequest(),
            ),
            status: 'confirmed',
            proposalAcceptedAt: now,
            concludedAt: now,
          },
        });
        await passMemosOn(tx, caller.userId, id);
        await this.notifications.notify(
          booking.chefProfile.userId,
          'booking.proposal_accepted',
          { type: 'booking', id },
          tx,
        );
      })
      .catch(changedMeanwhile);
    if (consents.contractVersion)
      await this.access.recordConsents(caller.userId, id, consents);
    await this.audit.record({
      actorType: 'client',
      actorUserId: caller.userId,
      action: 'booking.proposal_accepted',
      subjectType: 'booking',
      subjectId: id,
    });
    return this.access.view(caller, id);
  }

  /** The client turns a proposal down: the booking is cancelled, the slot freed. */
  async declineProposal(clerkUserId: string, id: string) {
    const caller = await this.access.caller('client', clerkUserId);
    const booking = await this.openProposal(caller, id, new Date());
    const declined = await moveAndTell(this.prisma, this.notifications, {
      where: { id, status: 'pending', proposalAcceptedAt: null },
      data: { status: 'cancelled' },
      tell: [{ userId: booking.chefProfile.userId, type: 'booking.proposal_declined' }],
    });
    if (!declined) throw movedMeanwhile();
    await this.audit.record({
      actorType: 'client',
      actorUserId: caller.userId,
      action: 'booking.proposal_declined',
      subjectType: 'booking',
      subjectId: id,
    });
    return this.access.view(caller, id);
  }

  /** A proposal of the caller's that still waits for an answer, else the reason why not. */
  private async openProposal(caller: Caller, id: string, now: Date) {
    const booking = await this.prisma.booking.findFirst({
      where: { id, ...this.access.scope(caller) },
      select: {
        status: true,
        startsAt: true,
        createdAt: true,
        shoppingByClient: true,
        contractVersion: true,
        cgvAcceptedAt: true,
        deboursMandateAcceptedAt: true,
        earlyExecutionRequestedAt: true,
        proposalAcceptBy: true,
        proposalAcceptedAt: true,
        serviceOffer: { select: { shoppingIncluded: true } },
        chefProfile: { select: { userId: true } },
      },
    });
    if (!booking) throw notFound();
    if (
      !booking.proposalAcceptBy ||
      booking.proposalAcceptedAt ||
      booking.status !== 'pending'
    ) {
      throw new ConflictException({
        code: 'NOT_A_PROPOSAL',
        message: 'This booking does not wait for an answer.',
      });
    }
    if (booking.proposalAcceptBy.getTime() <= now.getTime()) {
      throw new ConflictException({
        code: 'PROPOSAL_EXPIRED',
        message: 'The time to answer this proposal has passed.',
      });
    }
    return booking;
  }

  /** In-app only, best-effort: the answer is recorded whatever happens here. */
  private async tellChef(userId: string, type: string, bookingId: string) {
    try {
      await this.notifications.notify(userId, type, { type: 'booking', id: bookingId });
    } catch (error) {
      this.logger.error(
        { event: 'booking.proposal_notice_failed', bookingId },
        stackOf(error),
      );
    }
  }

  /**
   * Proposals nobody answered in time fall: cancelled, slot freed, the batch cooker
   * told. Hourly with the unpaid holds; safe on several replicas (the update is the claim).
   */
  async expireProposals(now: Date = new Date()): Promise<number> {
    const stale = await this.prisma.booking.findMany({
      where: {
        status: 'pending',
        proposalAcceptedAt: null,
        proposalAcceptBy: { lte: now },
      },
      select: { id: true, chefProfile: { select: { userId: true } } },
    });
    let expired = 0;
    for (const booking of stale) {
      const done = await moveAndTell(this.prisma, this.notifications, {
        where: { id: booking.id, status: 'pending', proposalAcceptedAt: null },
        data: { status: 'cancelled' },
        tell: [{ userId: booking.chefProfile.userId, type: 'booking.proposal_expired' }],
      });
      if (!done) continue;
      expired += 1;
      await this.audit.record({
        actorType: 'system',
        action: 'booking.proposal_expired',
        subjectType: 'booking',
        subjectId: booking.id,
      });
    }
    return expired;
  }
}
