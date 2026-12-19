import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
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

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { ApiGeoResponses } from '../../common/swagger/geo-responses';
import { TAGS } from '../../common/swagger/tags';
import {
  PHOTO_UPLOAD_EXAMPLE,
  PhotoUploadDto,
  photoStepsHelp,
} from '../dishes/dto/photo.dto';
import { BookingIssuesService } from './booking-issues.service';
import { BookingPhotosService } from './booking-photos.service';
import { BookingRequestsService } from './booking-requests.service';
import { BookingReschedulesService } from './booking-reschedules.service';
import { BookingsService } from './bookings.service';
import {
  BookingPhotoConfirmDto,
  ChefBookingsQueryDto,
  ChefBookingMealsDto,
  ChefUpdateBookingDto,
  NewBookingForClientDto,
  RefuseBookingDto,
  ReplaceMealDto,
  RescheduleAnswerDto,
  RescheduleBusyQueryDto,
  RescheduleDto,
} from './dto/bookings.dto';
import { ISSUE_REASONS, ReportIssueDto } from './dto/report-issue.dto';
import {
  ApiBookingId,
  BOOKING_DETAIL_EXAMPLE,
  BOOKING_ITEM_EXAMPLE,
  RESCHEDULE_DECIDE_CONFLICTS,
  RESCHEDULE_EXAMPLE,
  RESCHEDULE_HELP,
  RESCHEDULE_PROPOSE_CONFLICTS,
  STATUS_HELP,
} from './swagger-examples';

const PHOTOS_EXAMPLE = [
  {
    id: 'e1eebc99-9c0b-4ef8-bb6d-6bb9bd380a55',
    url: 'https://photos.labsfood.fr/bookings/7b1ebc99…/ph_9f2a….jpg',
    caption: 'Les bocaux étiquetés',
    takenAt: '2026-10-21T09:41:00.000Z',
  },
];

const NO_CHEF =
  '`NOT_A_CHEF`: no batch cooker page for this account; or no such booking among mine.';

/**
 * "Mes prestations": the signed-in batch cooker's bookings, filterable by client.
 * Another batch cooker's booking is a 404.
 */
@ApiTags(TAGS.chefBookings)
@ApiBearerAuth()
// Every route here is work: a candidate awaiting approval gets this 403.
@ApiForbiddenResponse({
  description: '`CHEF_NOT_VERIFIED`: the candidature is not approved yet.',
})
@Controller('chef/bookings')
@UseGuards(ClerkAuthGuard)
export class ChefBookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly photos: BookingPhotosService,
    private readonly reschedules: BookingReschedulesService,
    private readonly requests: BookingRequestsService,
    private readonly issues: BookingIssuesService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List my prestations',
    description:
      'Earliest first, as an agenda reads. `?clientId=` keeps one client’s; `status`, ' +
      '`from` and `to` (on the start) narrow it down.\n\n' +
      '`netCents` is what I am paid, computed as the payout computes it (before the CESU ' +
      'fee of a CESU payment): under « prix net » the SAS takes the VAT out ' +
      '(`vatCents`), then its commission on the price before VAT (`commissionCents`). ' +
      'The paid part keeps the rate taken at payment, the rest is priced as its ' +
      'payment would be (a custom request keeps its offer’s rate). ' +
      '`commissionEstimated` stays true until it is fully paid. `collectedNetCents` ' +
      'is only what has come in, after its commission: use it for “encaissé”, not `netCents`. ' +
      'The client shows ' +
      'as first name and initial.',
  })
  @ApiOkResponse({
    description: 'One page, with `meta` for the paging.',
    example: { data: [BOOKING_ITEM_EXAMPLE], meta: { page: 1, limit: 20, total: 1 } },
  })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiForbiddenResponse({ description: '`CHEF_NOT_VERIFIED`.' })
  @ApiClerkAuthResponses()
  list(@CurrentClerkUser() user: ClerkUser, @Query() query: ChefBookingsQueryDto) {
    return this.bookings.listFor('chef', user.userId, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Open one of my prestations',
    description:
      'With its dishes, its photos, and what the client cannot eat: `allergies` and ' +
      '`diets` from their profile, plus their custom request’s, read at this moment.',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiClerkAuthResponses()
  detail(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.detailFor('chef', user.userId, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Book for one of my clients',
    description:
      'For a client I already know: a booking or a conversation between us. Created ' +
      '`pending`, on one of my offers, at a time I am free, as a proposal (MajorD ' +
      '15/12): the client accepts it (`POST /me/bookings/:id/proposal/accept`) before ' +
      '`proposal.acceptBy` (72 h, cut 12 h before the start), then it is `confirmed` ' +
      'and paid after the session. Unanswered, it is cancelled. At least 24 h ahead, ' +
      'else `422 PROPOSAL_TOO_LATE`.',
  })
  @ApiCreatedResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: '`OFFER_NOT_FOUND` or `CLIENT_NOT_FOUND`.' })
  @ApiConflictResponse({
    description: '`SLOT_UNAVAILABLE`, `SAME_PERSON` or `CHEF_UNAVAILABLE`.',
  })
  @ApiUnprocessableEntityResponse({
    description: 'A past start, or `MEAL_UNAVAILABLE`.',
  })
  @ApiGeoResponses()
  @ApiClerkAuthResponses()
  create(@CurrentClerkUser() user: ClerkUser, @Body() body: NewBookingForClientDto) {
    return this.bookings.create('chef', user.userId, body);
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept a booking request (CGV 5.2)',
    description:
      'Before `request.acceptBy` (48 h after the request, cut short at the start). The ' +
      'contract is concluded now: the booking is `confirmed`, the 14-day withdrawal ' +
      'period starts and the client gets the contract e-mail. The price is charged ' +
      'after the session; a card booking made less than 48 h before the start is ' +
      'charged now (7.3).',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiConflictResponse({
    description: '`NOT_A_REQUEST` (not waiting for me) or `REQUEST_EXPIRED`.',
  })
  @ApiClerkAuthResponses()
  accept(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.accept(user.userId, id);
  }

  @Post(':id/refuse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refuse a booking request (CGV 5.2)',
    description:
      'The booking is `cancelled`, the slot freed, nothing is charged. The client is ' +
      'told by e-mail, with my reason if I give one.',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiConflictResponse({ description: '`NOT_A_REQUEST`.' })
  @ApiClerkAuthResponses()
  refuse(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RefuseBookingDto,
  ) {
    return this.requests.refuse(user.userId, id, body.reason);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Move one of my prestations along',
    description:
      'Only `status`: the details are the client’s. `cooking` records my arrival ' +
      '(`arrivedAt`), from 2 h before the start.\n\n' +
      STATUS_HELP,
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiConflictResponse({
    description:
      '`INVALID_TRANSITION`, `TOO_EARLY`, `BOOKING_PAID`, `BOOKING_STARTED` or ' +
      '`CHANGED_MEANWHILE`.',
  })
  @ApiClerkAuthResponses()
  update(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChefUpdateBookingDto,
  ) {
    return this.bookings.update('chef', user.userId, id, body);
  }

  @Put(':id/meals')
  @ApiOperation({
    summary: 'Set the dishes of one of my prestations',
    description:
      'MajorD, 17/12: a pending or confirmed prestation, until the menu freezes ' +
      '(72 h before, `MENU_FROZEN`). My published dishes only, as many as the offer ' +
      'includes (`MEAL_COUNT_MISMATCH`). A dish holding an allergen the client ' +
      'declared, or whose allergens are not verified, is refused: only the client ' +
      'accepts it. A dish kept keeps its portions; the price does not move. The ' +
      'client is notified (`booking.meals_changed`), not asked.',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiConflictResponse({
    description:
      '`BOOKING_LOCKED` (not pending or confirmed), `MENU_FROZEN`, ' +
      '`ALLERGEN_CONFLICT`, `ALLERGENS_UNVERIFIED` or `CHANGED_MEANWHILE`.',
  })
  @ApiClerkAuthResponses()
  setMeals(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChefBookingMealsDto,
  ) {
    return this.bookings.chefSetMeals(user.userId, id, body.meals);
  }

  @Post(':id/meals/replace')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    deprecated: true,
    summary: 'Closed: the client replaces a dish that clashes with their allergies',
    description:
      'Since 06/12/2026 the batch cooker no longer changes the client’s menu: the ' +
      'client chooses the replacing dish (`POST /me/bookings/{id}/meals/replace`) and ' +
      'the batch cooker is alerted (bell, email, line in the thread). Always answers ' +
      '403 `CLIENT_CHOOSES_DISH`; suggest a dish in the conversation instead.',
  })
  @ApiBookingId()
  @ApiForbiddenResponse({ description: '`CLIENT_CHOOSES_DISH`: always.' })
  @ApiClerkAuthResponses()
  replaceMeal(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReplaceMealDto,
  ) {
    return this.bookings.replaceConflictingMeal('chef', user.userId, id, body);
  }

  @Post(':id/report-issue')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report a problem with a prestation to Lab’s Food',
    description:
      'Once its date has passed the steps of a prestation close ' +
      '(`SESSION_DATE_PASSED`): the batch cooker says what happened instead, and the ' +
      'team settles it. One of ' +
      ISSUE_REASONS.map((reason) => `\`${reason}\``).join(', ') +
      ', with their own words (required for `other`). The report lands in the batch ' +
      'cooker’s thread with Lab’s Food, which alerts the team, and in the audit log. ' +
      'It is also kept for the console (« Signalées »), and the booking detail shows ' +
      'it as `issue` until the team settles it.',
  })
  @ApiBookingId()
  @ApiOkResponse({
    description: 'Sent to Lab’s Food.',
    example: {
      id: '0d4c3b2a-1f2e-4d5c-8b7a-6f5e4d3c2b1a',
      reportedAt: '2026-12-06T18:42:00.000Z',
    },
  })
  @ApiNotFoundResponse({
    description: '`BOOKING_NOT_FOUND`: no such prestation among mine.',
  })
  @ApiConflictResponse({
    description:
      '`BOOKING_LOCKED`: the prestation is cancelled. `ISSUE_ALREADY_OPEN`: a report ' +
      'on it is still waiting for Lab’s Food.',
  })
  @ApiClerkAuthResponses()
  reportIssue(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReportIssueDto,
  ) {
    return this.issues.report(user.userId, id, body);
  }

  @Get(':id/reschedule/busy')
  @ApiOperation({
    summary: 'The batch cooker’s other prestations, to choose a new time',
    description:
      'Bare times over `from`–`to` (31 days at most): a new start may not overlap ' +
      'them (`CHEF_ALREADY_BOOKED`). Any other hour can be proposed; the other side ' +
      'accepts or not.',
  })
  @ApiBookingId()
  @ApiOkResponse({
    description: 'The busy spans.',
    example: {
      busy: [
        { startsAt: '2027-01-23T13:00:00.000Z', endsAt: '2027-01-23T16:00:00.000Z' },
      ],
    },
  })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiClerkAuthResponses()
  busy(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RescheduleBusyQueryDto,
  ) {
    return this.reschedules.busy('chef', user.userId, id, query.from, query.to);
  }

  @Post(':id/reschedule')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Propose a new time', description: RESCHEDULE_HELP })
  @ApiBookingId()
  @ApiCreatedResponse({ description: 'The proposal.', example: RESCHEDULE_EXAMPLE })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiConflictResponse({ description: RESCHEDULE_PROPOSE_CONFLICTS })
  @ApiClerkAuthResponses()
  propose(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RescheduleDto,
  ) {
    return this.reschedules.propose('chef', user.userId, id, body);
  }

  @Patch(':id/reschedule')
  @ApiOperation({
    summary: 'Answer a new time',
    description:
      '`accepted` moves the prestation; `declined` keeps it; `withdrawn` takes back ' +
      'my own proposal.\n\n' +
      RESCHEDULE_HELP,
  })
  @ApiBookingId()
  @ApiOkResponse({
    description: 'The proposal, answered.',
    example: { ...RESCHEDULE_EXAMPLE, status: 'accepted' },
  })
  @ApiNotFoundResponse({
    description: '`RESCHEDULE_NOT_FOUND`: no new time waits. Or ' + NO_CHEF,
  })
  @ApiConflictResponse({ description: RESCHEDULE_DECIDE_CONFLICTS })
  @ApiClerkAuthResponses()
  decide(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RescheduleAnswerDto,
  ) {
    return this.reschedules.decide('chef', user.userId, id, body.decision);
  }

  @Post(':id/photos/upload-url')
  @ApiOperation({
    summary: 'Add a photo to my prestation, step 1 of 3: get an upload link',
    description:
      'Once the prestation has started (`shopping` on), 20 photos at most. The client ' +
      'sees them on their booking.\n\n' +
      photoStepsHelp('/chef/bookings/{id}/photos'),
  })
  @ApiBookingId()
  @ApiCreatedResponse({
    description: 'Where to send the file.',
    example: PHOTO_UPLOAD_EXAMPLE,
  })
  @ApiConflictResponse({ description: '`NOT_STARTED` or `TOO_MANY_PHOTOS`.' })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiClerkAuthResponses()
  photoUploadUrl(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PhotoUploadDto,
  ) {
    return this.photos.uploadUrl(user.userId, id, body);
  }

  @Post(':id/photos')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Add a photo to my prestation, step 3 of 3: confirm',
    description:
      'Once the `PUT` succeeded: the API checks the file is really there, with the ' +
      'type and size announced. Example: `{ "uploadId": "ph_9f2a…", "contentType": ' +
      '"image/jpeg", "caption": "Les bocaux étiquetés" }`.',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The prestation’s photos.', example: PHOTOS_EXAMPLE })
  @ApiConflictResponse({
    description: '`UPLOAD_NOT_CONFIRMED`, `NOT_STARTED` or `TOO_MANY_PHOTOS`.',
  })
  @ApiUnprocessableEntityResponse({ description: '`UNSUPPORTED_MEDIA_TYPE`.' })
  @ApiClerkAuthResponses()
  addPhoto(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BookingPhotoConfirmDto,
  ) {
    return this.photos.add(user.userId, id, body);
  }

  @Delete(':id/photos/:photoId')
  @ApiOperation({ summary: 'Remove a photo from my prestation' })
  @ApiBookingId()
  @ApiParam({ name: 'photoId', description: 'The photo id.' })
  @ApiOkResponse({ description: 'The photos left.', example: [] })
  @ApiNotFoundResponse({ description: '`PHOTO_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  removePhoto(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    return this.photos.remove(user.userId, id, photoId);
  }
}
