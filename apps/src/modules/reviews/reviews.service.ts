import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import {
  PaginationQueryDto,
  buildPaginationMeta,
  resolvePageBounds,
} from '../../common/dto/pagination.dto';
import { stackOf } from '../../common/logging/app-logger';
import { Prisma, ReviewStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import {
  authorFirstName,
  publicAverage,
  reviewLastDay,
  reviewWindow,
  type HideReason,
  type ReportReason,
} from './domain/review.rules';
import {
  AdminReviewsQueryDto,
  CreateReviewDto,
  ModerateReviewDto,
  ReplyReviewDto,
  ReportReviewDto,
} from './dto/reviews.dto';
import { ReviewsMailer } from './reviews.mailer';

/** The in-app notifications of the reviews; the fronts word them. */
export const REVIEW_NOTICE = {
  invite: 'review.invite',
  lastDay: 'review.last_day',
  received: 'review.received',
  decision: 'review.decision',
} as const;

const REVIEW_SELECT = {
  id: true,
  bookingId: true,
  chefProfileId: true,
  authorId: true,
  rating: true,
  comment: true,
  status: true,
  replyBody: true,
  repliedAt: true,
  reportedAt: true,
  reportReason: true,
  reportDetail: true,
  moderatedAt: true,
  moderationReason: true,
  moderationNote: true,
  createdAt: true,
  author: { select: { fullName: true } },
  booking: { select: { endsAt: true, reference: true } },
  chefProfile: { select: { displayName: true } },
} satisfies Prisma.ReviewSelect;

type ReviewRow = Prisma.ReviewGetPayload<{ select: typeof REVIEW_SELECT }>;

/** What anyone may read: no surname, no e-mail, no booking reference. */
function publicView(row: ReviewRow) {
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    authorFirstName: authorFirstName(row.author.fullName),
    prestationDate: row.booking.endsAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    verified: true as const,
    reply: row.replyBody
      ? { body: row.replyBody, createdAt: row.repliedAt!.toISOString() }
      : null,
  };
}

/** The batch cooker's view of a review about them: their report and its outcome too. */
function chefView(row: ReviewRow) {
  return {
    ...publicView(row),
    status: row.status,
    report: row.reportedAt
      ? {
          reason: row.reportReason as ReportReason,
          detail: row.reportDetail,
          createdAt: row.reportedAt.toISOString(),
          decidedAt: row.moderatedAt?.toISOString() ?? null,
        }
      : null,
  };
}

/** The console's view: everything, with the booking reference for support. */
function adminView(row: ReviewRow) {
  return {
    ...chefView(row),
    chefProfileId: row.chefProfileId,
    chefName: row.chefProfile.displayName,
    bookingId: row.bookingId,
    bookingReference: row.booking.reference,
    moderation: row.moderatedAt
      ? {
          decidedAt: row.moderatedAt.toISOString(),
          reason: row.moderationReason as HideReason | null,
          note: row.moderationNote,
        }
      : null,
  };
}

/**
 * Avis clients (FLOW-06, CGU art. 9). A review is published at once: the completed
 * booking it belongs to is the verification. It is never edited or deleted by its
 * author or the batch cooker; only an admin hides it, with a reason, and a hidden
 * review leaves the average. Every decision is journalled.
 */
@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly mailer: ReviewsMailer,
    private readonly audit: AuditService,
  ) {}

  // ── Client ─────────────────────────────────────────────────────────────────

  /** The review of one of my prestations, and whether I may still write it. */
  async mineForBooking(clerkUserId: string, bookingId: string, now = new Date()) {
    const { booking } = await this.ownBooking(clerkUserId, bookingId);
    const review = await this.prisma.review.findUnique({
      where: { bookingId },
      select: REVIEW_SELECT,
    });
    const window = reviewWindow(
      { status: booking.status, endsAt: booking.endsAt, hasReview: !!review },
      now,
    );
    return {
      canReview: window.open,
      reason: window.open ? null : window.reason,
      until: window.until ? reviewLastDay(booking.endsAt).toISOString() : null,
      chefName: booking.chefProfile.displayName,
      review: review ? chefView(review) : null,
    };
  }

  async create(
    clerkUserId: string,
    bookingId: string,
    dto: CreateReviewDto,
    now = new Date(),
  ) {
    const { user, booking } = await this.ownBooking(clerkUserId, bookingId);
    const existing = await this.prisma.review.findUnique({
      where: { bookingId },
      select: { id: true },
    });
    const window = reviewWindow(
      { status: booking.status, endsAt: booking.endsAt, hasReview: !!existing },
      now,
    );
    if (!window.open) {
      const [code, message] = {
        not_done: ['BOOKING_NOT_COMPLETED', 'This prestation has not taken place.'],
        reviewed: ['ALREADY_REVIEWED', 'This prestation already has a review.'],
        closed: [
          'REVIEW_WINDOW_CLOSED',
          'The 30 days to review this prestation are over.',
        ],
      }[window.reason];
      throw new ConflictException({ code, message });
    }

    let row: ReviewRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.review.create({
          data: {
            bookingId,
            chefProfileId: booking.chefProfileId,
            authorId: user.id,
            rating: dto.rating,
            comment: dto.comment ?? null,
          },
          select: REVIEW_SELECT,
        });
        await this.notifications.notify(
          booking.chefProfile.userId,
          REVIEW_NOTICE.received,
          { type: 'review', id: created.id },
          tx,
        );
        return created;
      });
    } catch (error) {
      // Two tabs posting together: the unique booking id keeps one.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'ALREADY_REVIEWED',
          message: 'This prestation already has a review.',
        });
      }
      throw error;
    }
    await this.audit.record({
      actorType: 'client',
      actorUserId: user.id,
      action: 'review.published',
      subjectType: 'review',
      subjectId: row.id,
      metadata: { bookingId, rating: dto.rating },
    });
    return chefView(row);
  }

  // ── Public ─────────────────────────────────────────────────────────────────

  /** A batch cooker's published reviews, newest first, and their summary. */
  async listForChef(chefProfileId: string, query: PaginationQueryDto) {
    const chef = await this.prisma.chefProfile.findFirst({
      where: { id: chefProfileId, isVerified: true },
      select: { id: true },
    });
    if (!chef) throw new NotFoundException('No such batch cooker.');
    const where = { chefProfileId, status: ReviewStatus.published };
    const bounds = resolvePageBounds(query);
    const [rows, total, summary] = await Promise.all([
      this.prisma.review.findMany({
        where,
        select: REVIEW_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.review.count({ where }),
      this.summaries([chefProfileId]),
    ]);
    return {
      data: rows.map(publicView),
      meta: buildPaginationMeta(bounds, total),
      summary: summary.get(chefProfileId) ?? { rating: null, reviewCount: 0 },
    };
  }

  /**
   * The public figures of several batch cookers at once, for the cards: published
   * reviews only, and an average from 3 of them.
   */
  async summaries(chefProfileIds: string[]) {
    const out = new Map<string, { rating: number | null; reviewCount: number }>();
    if (chefProfileIds.length === 0) return out;
    const rows = await this.prisma.review.groupBy({
      by: ['chefProfileId'],
      where: { chefProfileId: { in: chefProfileIds }, status: ReviewStatus.published },
      _count: { _all: true },
      _sum: { rating: true },
    });
    for (const row of rows) {
      const count = row._count._all;
      out.set(row.chefProfileId, {
        rating: publicAverage(row._sum.rating ?? 0, count),
        reviewCount: count,
      });
    }
    return out;
  }

  // ── Batch cooker ───────────────────────────────────────────────────────────

  /** The reviews about me, newest first, hidden ones included, with my figures. */
  async received(clerkUserId: string, query: PaginationQueryDto) {
    const { chefProfileId } = await this.users.chefIdentity(clerkUserId);
    const bounds = resolvePageBounds(query);
    const [rows, total, stars] = await Promise.all([
      this.prisma.review.findMany({
        where: { chefProfileId },
        select: REVIEW_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.review.count({ where: { chefProfileId } }),
      this.prisma.review.groupBy({
        by: ['rating'],
        where: { chefProfileId, status: ReviewStatus.published },
        _count: { _all: true },
      }),
    ]);
    const distribution: Record<'1' | '2' | '3' | '4' | '5', number> = {
      '1': 0,
      '2': 0,
      '3': 0,
      '4': 0,
      '5': 0,
    };
    let sum = 0;
    let count = 0;
    for (const row of stars) {
      distribution[String(row.rating) as keyof typeof distribution] = row._count._all;
      sum += row.rating * row._count._all;
      count += row._count._all;
    }
    return {
      data: rows.map(chefView),
      meta: buildPaginationMeta(bounds, total),
      summary: { rating: publicAverage(sum, count), reviewCount: count, distribution },
    };
  }

  async reply(
    clerkUserId: string,
    reviewId: string,
    dto: ReplyReviewDto,
    now = new Date(),
  ) {
    const { userId, chefProfileId } = await this.users.chefIdentity(clerkUserId);
    await this.ownReview(chefProfileId, reviewId);
    const claimed = await this.prisma.review.updateMany({
      where: { id: reviewId, chefProfileId, replyBody: null },
      data: { replyBody: dto.body, repliedAt: now },
    });
    if (claimed.count !== 1) {
      throw new ConflictException({
        code: 'ALREADY_REPLIED',
        message: 'This review already has your reply.',
      });
    }
    await this.audit.record({
      actorType: 'chef',
      actorUserId: userId,
      action: 'review.replied',
      subjectType: 'review',
      subjectId: reviewId,
    });
    return chefView(await this.row(reviewId));
  }

  async report(
    clerkUserId: string,
    reviewId: string,
    dto: ReportReviewDto,
    now = new Date(),
  ) {
    const { userId, chefProfileId } = await this.users.chefIdentity(clerkUserId);
    await this.ownReview(chefProfileId, reviewId);
    const claimed = await this.prisma.review.updateMany({
      where: { id: reviewId, chefProfileId, reportedAt: null },
      data: { reportedAt: now, reportReason: dto.reason, reportDetail: dto.detail },
    });
    if (claimed.count !== 1) {
      throw new ConflictException({
        code: 'ALREADY_REPORTED',
        message: 'You already reported this review.',
      });
    }
    await this.audit.record({
      actorType: 'chef',
      actorUserId: userId,
      action: 'review.reported',
      subjectType: 'review',
      subjectId: reviewId,
      metadata: { reason: dto.reason },
    });
    const row = await this.row(reviewId);
    await this.mailer.reported({
      reviewId,
      chefName: row.chefProfile.displayName,
      reason: dto.reason,
      detail: dto.detail,
    });
    return chefView(row);
  }

  // ── Console ────────────────────────────────────────────────────────────────

  async adminList(query: AdminReviewsQueryDto) {
    const where: Prisma.ReviewWhereInput = {
      ...(query.chefProfileId ? { chefProfileId: query.chefProfileId } : {}),
      ...(query.filter === 'reported'
        ? { reportedAt: { not: null }, moderatedAt: null }
        : {}),
      ...(query.filter === 'published' ? { status: ReviewStatus.published } : {}),
      ...(query.filter === 'hidden' ? { status: ReviewStatus.hidden } : {}),
    };
    const bounds = resolvePageBounds(query);
    const [rows, total, stats] = await Promise.all([
      this.prisma.review.findMany({
        where,
        select: REVIEW_SELECT,
        // The oldest report first: it has waited longest.
        orderBy:
          query.filter === 'reported'
            ? [{ reportedAt: 'asc' }, { id: 'asc' }]
            : [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.review.count({ where }),
      this.adminStats(),
    ]);
    return { data: rows.map(adminView), meta: buildPaginationMeta(bounds, total), stats };
  }

  private async adminStats() {
    const [published, hidden, reported] = await Promise.all([
      this.prisma.review.aggregate({
        where: { status: ReviewStatus.published },
        _count: { _all: true },
        _avg: { rating: true },
      }),
      this.prisma.review.count({ where: { status: ReviewStatus.hidden } }),
      this.prisma.review.count({
        where: { reportedAt: { not: null }, moderatedAt: null },
      }),
    ]);
    const avg = published._avg.rating;
    return {
      averageRating: avg === null ? null : Math.round(avg * 10) / 10,
      published: published._count._all,
      hidden,
      reported,
    };
  }

  async moderate(
    clerkUserId: string,
    reviewId: string,
    dto: ModerateReviewDto,
    now = new Date(),
  ) {
    if (dto.decision === 'hide' && !dto.reason) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'Hiding a review needs one of the reasons CGU art. 9 allows.',
      });
    }
    const admin =
      (await this.users.findByClerkId(clerkUserId)) ??
      (await this.users.ensurePersistedFromClerk(clerkUserId));
    const before = await this.row(reviewId);
    const hidden = dto.decision === 'hide';
    await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        status: hidden ? ReviewStatus.hidden : ReviewStatus.published,
        moderatedAt: now,
        moderatedByUserId: admin.id,
        moderationReason: hidden ? dto.reason! : null,
        moderationNote: dto.note ?? null,
      },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: hidden ? 'review.hidden' : 'review.kept',
      subjectType: 'review',
      subjectId: reviewId,
      metadata: {
        reason: dto.reason ?? null,
        previousStatus: before.status,
        wasReported: !!before.reportedAt,
      },
    });
    const row = await this.row(reviewId);
    await this.tellDecision(row, hidden, dto);
    return adminView(row);
  }

  /** To the author and the batch cooker: mail and bell. Best-effort. */
  private async tellDecision(row: ReviewRow, hidden: boolean, dto: ModerateReviewDto) {
    // A review nobody reported and that stays up: nothing to tell anyone.
    if (!hidden && !row.reportedAt) return;
    const people = await this.prisma.review.findUnique({
      where: { id: row.id },
      select: {
        author: { select: { id: true, email: true, fullName: true } },
        chefProfile: {
          select: { user: { select: { id: true, email: true, fullName: true } } },
        },
      },
    });
    if (!people) return;
    const chefUser = people.chefProfile.user;
    const recipients: [
      'chef' | 'author',
      { id: string; email: string; fullName: string | null },
    ][] = [['author', people.author]];
    if (row.reportedAt) recipients.push(['chef', chefUser]);
    for (const [to, person] of recipients) {
      try {
        await this.notifications.notify(person.id, REVIEW_NOTICE.decision, {
          type: 'review',
          id: row.id,
        });
        await this.mailer.decision(to, {
          person,
          chefName: row.chefProfile.displayName,
          hidden,
          reason: hidden ? dto.reason! : null,
          note: dto.note ?? null,
        });
      } catch (error) {
        this.logger.error(
          { event: 'review.decision_notice_failed', reviewId: row.id, to },
          stackOf(error),
        );
      }
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async ownBooking(clerkUserId: string, bookingId: string) {
    const user =
      (await this.users.findByClerkId(clerkUserId)) ??
      (await this.users.ensurePersistedFromClerk(clerkUserId));
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        clientId: true,
        status: true,
        endsAt: true,
        chefProfileId: true,
        chefProfile: { select: { userId: true, displayName: true } },
      },
    });
    if (!booking) throw new NotFoundException('No such booking.');
    if (booking.clientId !== user.id) {
      throw new ForbiddenException({
        code: 'NOT_YOUR_BOOKING',
        message: 'Only the client of this prestation can review it.',
      });
    }
    return { user, booking };
  }

  /** Someone else's review is reported missing, never revealed. */
  private async ownReview(chefProfileId: string, reviewId: string) {
    const review = await this.prisma.review.findFirst({
      where: { id: reviewId, chefProfileId },
      select: { id: true },
    });
    if (!review) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'No such review.',
      });
    }
  }

  private async row(reviewId: string) {
    const row = await this.prisma.review.findUnique({
      where: { id: reviewId },
      select: REVIEW_SELECT,
    });
    if (!row)
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'No such review.',
      });
    return row;
  }
}
