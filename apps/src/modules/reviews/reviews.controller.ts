import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { browseTracker } from '../../common/throttling/caller-tracker';
import {
  AdminReviewsQueryDto,
  CreateReviewDto,
  ModerateReviewDto,
  ReplyReviewDto,
  ReportReviewDto,
} from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

const REVIEW_ID = '3f2b9c10-6d4e-4a8b-9c1d-2e3f4a5b6c7d';
const BOOKING_ID = 'b4eebc99-9c0b-4ef8-bb6d-6bb9bd380a55';
const CHEF_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';

const PUBLIC_REVIEW = {
  id: REVIEW_ID,
  rating: 5,
  comment: 'Trois plats, zéro vaisselle, et le frigo plein pour la semaine.',
  authorFirstName: 'Sophie',
  prestationDate: '2026-11-18T18:00:00.000Z',
  createdAt: '2026-11-19T08:30:00.000Z',
  verified: true,
  reply: {
    body: 'Merci Sophie, à dans deux semaines !',
    createdAt: '2026-11-19T09:00:00.000Z',
  },
};

const CHEF_REVIEW = { ...PUBLIC_REVIEW, status: 'published', report: null };

const META = {
  page: 1,
  limit: 20,
  total: 1,
  totalPages: 1,
  hasNextPage: false,
  hasPreviousPage: false,
};

/** The client reviews one of their prestations. */
@ApiTags(TAGS.reviews)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/bookings/:id/review')
export class MeBookingReviewController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOperation({
    summary: 'My review of a prestation, and whether I may write it',
    description:
      '`canReview` is true for a prestation that took place (`completed` or `delivered`) ' +
      'with no review yet, until `until` (the 30th day after it, Paris time). Otherwise ' +
      '`reason` says why: `not_done`, `reviewed` or `closed`.',
  })
  @ApiOkResponse({
    description: 'The state of the review.',
    example: {
      canReview: true,
      reason: null,
      until: '2026-12-26T22:59:59.999Z',
      chefName: 'Amina K.',
      review: null,
    },
  })
  @ApiForbiddenResponse({ description: '`NOT_YOUR_BOOKING`.' })
  @ApiNotFoundResponse({ description: 'No such booking.' })
  @ApiClerkAuthResponses()
  get(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.mineForBooking(user.userId, id);
  }

  @Post()
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOperation({
    summary: 'Review a prestation',
    description:
      'Published at once, with the first name of the client, the date of the ' +
      'prestation and « Avis vérifié ». It cannot be edited afterwards. The batch ' +
      'cooker is notified in their space.',
  })
  @ApiCreatedResponse({
    description: 'The review.',
    example: { ...CHEF_REVIEW, reply: null },
  })
  @ApiConflictResponse({
    description: '`BOOKING_NOT_COMPLETED`, `ALREADY_REVIEWED` or `REVIEW_WINDOW_CLOSED`.',
  })
  @ApiForbiddenResponse({ description: '`NOT_YOUR_BOOKING`.' })
  @ApiNotFoundResponse({ description: 'No such booking.' })
  @ApiClerkAuthResponses()
  create(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviews.create(user.userId, id, dto);
  }
}

/** The batch cooker's reviews: read them, reply once, report one. */
@ApiTags(TAGS.reviews)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/reviews')
export class MeReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('received')
  @ApiOperation({
    summary: 'The reviews about me (batch cooker)',
    description:
      'Newest first, hidden ones included (`status`). `summary` counts published reviews ' +
      'only: `rating` is null below 3 of them, as on the public page.',
  })
  @ApiOkResponse({
    description: 'One page of reviews and my figures.',
    example: {
      data: [CHEF_REVIEW],
      meta: META,
      summary: {
        rating: 4.8,
        reviewCount: 9,
        distribution: { '1': 0, '2': 0, '3': 0, '4': 2, '5': 7 },
      },
    },
  })
  @ApiClerkAuthResponses()
  received(@CurrentClerkUser() user: ClerkUser, @Query() query: PaginationQueryDto) {
    return this.reviews.received(user.userId, query);
  }

  @Post(':id/reply')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'id', description: 'The review id.', example: REVIEW_ID })
  @ApiOperation({
    summary: 'Reply publicly to a review (once)',
    description: 'Shown under the review. One reply, which cannot be edited.',
  })
  @ApiOkResponse({ description: 'The review with its reply.', example: CHEF_REVIEW })
  @ApiConflictResponse({ description: '`ALREADY_REPLIED`.' })
  @ApiNotFoundResponse({ description: '`REVIEW_NOT_FOUND`: no such review about me.' })
  @ApiClerkAuthResponses()
  reply(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplyReviewDto,
  ) {
    return this.reviews.reply(user.userId, id, dto);
  }

  @Post(':id/report')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'id', description: 'The review id.', example: REVIEW_ID })
  @ApiOperation({
    summary: 'Report a review (once)',
    description:
      'The review stays published while the team looks. The team keeps it or hides it ' +
      'with a reason; the batch cooker and the author are told by e-mail.',
  })
  @ApiOkResponse({
    description: 'The review with the report.',
    example: {
      ...CHEF_REVIEW,
      report: {
        reason: 'defamation',
        detail: 'Je suis arrivée à l’heure, le client était absent.',
        createdAt: '2026-11-21T10:00:00.000Z',
        decidedAt: null,
      },
    },
  })
  @ApiConflictResponse({ description: '`ALREADY_REPORTED`.' })
  @ApiNotFoundResponse({ description: '`REVIEW_NOT_FOUND`: no such review about me.' })
  @ApiClerkAuthResponses()
  report(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportReviewDto,
  ) {
    return this.reviews.report(user.userId, id, dto);
  }
}

/** Anyone reads a batch cooker's published reviews. */
@ApiTags(TAGS.reviews)
@Controller('chefs/:id/reviews')
// Public and unauthenticated, so rate-limited per route, and per account or IP.
@UseGuards(ThrottlerGuard)
@Throttle({ register: { limit: 60, ttl: 60_000, getTracker: browseTracker } })
// `ThrottlerGuard` applies every named limit: without this, `payments` (20 a minute) wins.
@SkipThrottle({ payments: true })
export class PublicReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @ApiParam({ name: 'id', description: 'The batch cooker id.', example: CHEF_ID })
  @ApiOperation({
    summary: 'A batch cooker’s reviews',
    description:
      'Published reviews, newest first, never sorted by rating. Each one belongs to a ' +
      'prestation booked and paid on Lab’s Food (`verified`). First name only. ' +
      '`summary.rating` is null below 3 reviews. Public.',
  })
  @ApiOkResponse({
    description: 'One page of reviews and the summary.',
    example: {
      data: [PUBLIC_REVIEW],
      meta: META,
      summary: { rating: 4.8, reviewCount: 9 },
    },
  })
  @ApiNotFoundResponse({ description: 'No such batch cooker.' })
  list(@Param('id', ParseUUIDPipe) id: string, @Query() query: PaginationQueryDto) {
    return this.reviews.listForChef(id, query);
  }
}

/** The console: the reported reviews, and the decision. */
@ApiTags(TAGS.adminReviews)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @ApiOperation({
    summary: 'List reviews',
    description:
      '`filter=reported`: reported and not decided yet, oldest report first. `stats` ' +
      'counts the whole platform whatever the filter.',
  })
  @ApiOkResponse({ description: 'One page of reviews and the platform figures.' })
  @ApiAdminAuthResponses()
  list(@Query() query: AdminReviewsQueryDto) {
    return this.reviews.adminList(query);
  }

  @Patch(':id/moderation')
  @ApiParam({ name: 'id', description: 'The review id.', example: REVIEW_ID })
  @ApiOperation({
    summary: 'Keep or hide a review',
    description:
      '`hide` needs a `reason` (CGU art. 9: illicit, defamatory, off-topic…) and takes ' +
      'the review out of the average. `keep` publishes it, again if it was hidden. ' +
      'When the review was reported, the batch cooker and the author are told by ' +
      'e-mail and in their space. Journalled.',
  })
  @ApiOkResponse({ description: 'The review, decided.' })
  @ApiUnprocessableEntityResponse({ description: '`REASON_REQUIRED`.' })
  @ApiNotFoundResponse({ description: '`REVIEW_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  moderate(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateReviewDto,
  ) {
    return this.reviews.moderate(user.userId, id, dto);
  }
}
