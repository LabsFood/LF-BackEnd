import { jobFailed } from '../../common/jobs/monitored-cron';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { stackOf } from '../../common/logging/app-logger';
import { GroceryRun, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { groceriesInForce } from '../platform-settings/groceries';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { UsersService } from '../users/users.service';
import { groceryCardMissing } from './domain/groceries.errors';
import {
  captureAmount,
  groceriesShown,
  lockAt,
  mandateRules,
  MandateRules,
  readMandateRules,
  upheldPart,
  lineDue,
  RunStatus,
} from './domain/groceries.rules';
import {
  BOOKING_SELECT,
  BookingRow,
  RUN_INCLUDE,
  RunRow,
  CHEF_NOT_READY,
} from './groceries.shared';

type Role = 'client' | 'chef' | 'admin';

/** The statuses whose hold is still live on the card. */
const LIVE_HOLD: RunStatus[] = [
  'hold_placed',
  'notice_sent',
  'awaiting_client',
  'confirmed',
  'receipts_submitted',
];

/**
 * Recettes lot 6: the groceries paid apart (decisions of 31/10, 11/11 and 16/11).
 *
 * The flow, one row per prestation (`GroceryRun`):
 * 1. The mandate is accepted by the booking box; the client saves a card (SetupIntent):
 *    `GroceryCardService`.
 * 2. At the lock (T-48h), the Budget Courses is held on the card (`hold_placed`):
 *    `GroceryHoldsService`.
 * 3. The chef sends the message before the groceries with a cancel deadline; the
 *    client confirms (or, the console allowing it, the delivered e-mail's silence):
 *    `GroceryNoticeService`.
 * 4. The chef deposits the receipts within 24 h (`GroceryReceiptsService`); 24 h later
 *    the exact total is captured and the rest released (`GrocerySettlementService`);
 *    lines are contested within 48 h and an admin arbitrates. A chargeback is borne by
 *    Lab's Food, then recovered from whoever was at fault (`GroceryDisputesService`).
 *
 * Every timed step is claimed by an `UPDATE` (as the lot 4 reminders): it runs once,
 * on any replica, and survives a restart.
 *
 * This service holds what the others share: who may read or act on the groceries of a
 * prestation, what each side is shown, and the notices they get.
 */
@Injectable()
export class GroceriesAccessService {
  private readonly logger = new Logger(GroceriesAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
  ) {}

  async access(clerkUserId: string, bookingId: string) {
    const user = await this.users.findByClerkId(clerkUserId);
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: BOOKING_SELECT,
    });
    if (!user || !booking) throw new NotFoundException('No such prestation.');
    const role: Role | null =
      booking.chefProfile.userId === user.id
        ? 'chef'
        : booking.clientId === user.id
          ? 'client'
          : user.role === UserRole.admin
            ? 'admin'
            : null;
    if (!role) throw new NotFoundException('No such prestation.');
    return { user, booking, role };
  }

  async as(role: Role, clerkUserId: string, bookingId: string) {
    const context = await this.access(clerkUserId, bookingId);
    if (context.role !== role && !(role === 'admin' && context.role === 'admin')) {
      throw new ForbiddenException({
        code: 'CONTENT_NOT_OWNED',
        message:
          role === 'client'
            ? 'Only the client of this prestation can do this.'
            : role === 'chef'
              ? 'Only the batch cooker of this prestation can do this.'
              : 'Only Lab’s Food can do this.',
      });
    }
    return context;
  }

  async run(bookingId: string): Promise<RunRow | null> {
    return this.prisma.groceryRun.findUnique({
      where: { bookingId },
      include: RUN_INCLUDE,
    });
  }

  async runOrThrow(bookingId: string): Promise<RunRow> {
    const run = await this.run(bookingId);
    if (!run) throw groceryCardMissing();
    return run;
  }

  rulesOf(run: Pick<GroceryRun, 'mandateRules' | 'budgetCents'>): MandateRules {
    return readMandateRules(run.mandateRules, run.budgetCents);
  }

  /** `GET …/groceries`: where the groceries stand, worded by the fronts. */
  async view(clerkUserId: string, bookingId: string) {
    const { booking, role } = await this.access(clerkUserId, bookingId);
    return this.toView(booking, await this.run(bookingId), role);
  }

  async toView(booking: BookingRow, run: RunRow | null, role: Role) {
    const settings = await groceriesInForce(this.prisma);
    const applies = groceriesShown(booking, run !== null);
    const budgetCents = run?.budgetCents ?? settings.budgetMaxCents;
    const rules = run ? this.rulesOf(run) : mandateRules(budgetCents);
    const opensAt = lockAt(booking.startsAt, rules);
    const lines = run?.lines ?? [];
    // Before the run opens, the card saved at booking is the one the groceries will use.
    const bookingCard = !run && booking.stripePaymentMethodId && booking.cardLast4;
    return {
      bookingId: booking.id,
      applies,
      status: (run?.status ??
        (applies
          ? bookingCard
            ? 'card_saved'
            : 'awaiting_card'
          : null)) as RunStatus | null,
      budgetCents,
      /** « Budget garanti » for the chef once the hold is placed. */
      guaranteed: !!run?.holdPlacedAt && LIVE_HOLD.includes(run.status as RunStatus),
      opensAt,
      mandate: run
        ? {
            version: run.mandateVersion,
            acceptedAt: run.mandateAcceptedAt,
            maxCents: run.budgetCents,
            ...(role !== 'chef' && { documentSha256: run.mandateDocumentSha256 }),
            ...(role === 'admin' && {
              ip: run.mandateIp,
              userAgent: run.mandateUserAgent,
            }),
          }
        : null,
      card:
        role === 'chef'
          ? null
          : run?.cardLast4
            ? {
                brand: run.cardBrand,
                last4: run.cardLast4,
                expMonth: run.cardExpMonth,
                expYear: run.cardExpYear,
              }
            : bookingCard
              ? {
                  brand: booking.cardBrand,
                  last4: booking.cardLast4!,
                  expMonth: null,
                  expYear: null,
                }
              : null,
      /**
       * The hold waits on the batch cooker's payment account (Stripe Connect), not on
       * the client's card: it is placed as soon as the account is ready.
       */
      waitingChefAccount:
        run?.status === 'card_saved' && run.holdFailureCode === CHEF_NOT_READY,
      hold: run
        ? {
            placedAt: run.holdPlacedAt,
            expiresAt: run.holdExpiresAt,
            failedAt: run.holdFailedAt,
            failureCode: role === 'chef' ? null : run.holdFailureCode,
            /** Until this, a refused card can be changed; then the client shops. */
            fixBefore: shoppingDeadline(booking),
          }
        : null,
      notice: run?.noticeSentAt
        ? {
            sentAt: run.noticeSentAt,
            shoppingAt: run.shoppingAt,
            cancelDeadline: run.cancelDeadline,
            email:
              role === 'client'
                ? undefined
                : {
                    deliveredAt: run.emailDeliveredAt,
                    bouncedAt: run.emailBouncedAt,
                    lastEvent: run.emailLastEvent,
                  },
            confirmedAt: run.confirmedAt,
            confirmedBy: run.confirmedBy,
          }
        : null,
      minNoticeMinutes: settings.minCancelNoticeMinutes,
      silenceConfirms: settings.silenceConfirms,
      cancelled: run?.cancelledAt
        ? { at: run.cancelledAt, by: run.cancelledBy, reason: run.cancelReason }
        : null,
      forfaitWaivedCents: run?.forfaitWaivedCents ?? 0,
      receipts: (run?.receipts ?? []).map((receipt) => ({
        id: receipt.id,
        purchasedAt: receipt.purchasedAt,
        mimeType: receipt.mimeType,
      })),
      lines: lines.map((line) => ({
        id: line.id,
        label: line.label,
        amountCents: line.amountCents,
        receiptId: line.receiptId,
        clientApprovedAt: line.clientApprovedAt,
        contestedAt: line.contestedAt,
        contestReason: line.contestReason,
        contestedCents: line.contestedCents,
        decision: line.decision,
        decidedAt: line.decidedAt,
        decisionNote: line.decisionNote,
        upheldCents: line.decision === 'upheld' ? upheldPart(line) : null,
        dueCents: lineDue(line),
        refundedCents: line.refundedCents,
      })),
      receiptsSubmittedAt: run?.receiptsSubmittedAt ?? null,
      receiptsTotalCents: run?.receiptsTotalCents ?? null,
      /**
       * What the card pays (or paid): lines with a receipt or approved, less upheld
       * contests, within the Budget. Not the deposited total, which counts lines
       * without a receipt the client has not approved.
       */
      dueCents: run?.receiptsSubmittedAt ? captureAmount(lines, run.budgetCents) : null,
      contestClosesAt: run?.contestClosesAt ?? null,
      captureDueAt: run?.captureDueAt ?? null,
      capture: run?.capturedAt
        ? {
            at: run.capturedAt,
            cents: run.capturedCents,
            releasedCents: run.releasedCents,
            safety: run.safetyCapture,
          }
        : null,
      refundedCents: lines.reduce((sum, line) => sum + line.refundedCents, 0),
      instantPayout:
        role === 'client'
          ? undefined
          : run
            ? {
                chosen: run.instantPayout,
                feeCents: run.instantPayoutFeeCents,
                status: run.instantPayoutStatus,
              }
            : null,
      instantPayoutFee:
        role === 'client'
          ? undefined
          : {
              bps: settings.instantPayoutFeeBps,
              minCents: settings.instantPayoutFeeMinCents,
            },
      disputes:
        role === 'admin'
          ? (run?.disputes ?? []).map((dispute) => ({
              id: dispute.id,
              amountCents: dispute.amountCents,
              reason: dispute.reason,
              status: dispute.status,
              openedAt: dispute.openedAt,
              closedAt: dispute.closedAt,
              fault: dispute.fault,
              recoveryStatus: dispute.recoveryStatus,
              recoveryReference: dispute.recoveryReference,
              recoveredAt: dispute.recoveredAt,
            }))
          : undefined,
      settledAt: run?.settledAt ?? null,
    };
  }

  async tell(userId: string, type: string, bookingId: string) {
    try {
      return await this.notifications.notify(userId, type, {
        type: 'booking',
        id: bookingId,
      });
    } catch (error) {
      this.logger.error(
        { event: 'groceries.notify_failed', type, bookingId },
        stackOf(error),
      );
      return null;
    }
  }

  /** One groceries run failing at a step: logged, the next ones go on. */
  failed(step: string) {
    return (error: unknown, { id }: { id: string }) => {
      jobFailed(error);
      this.logger.error({ event: 'groceries.step_failed', step, id }, stackOf(error));
    };
  }
}
