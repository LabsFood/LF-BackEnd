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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { ClerkAuthGuard, ClerkUser } from '../../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../../common/swagger/auth-responses';
import { TAGS } from '../../../common/swagger/tags';
import { CLIENT_DETAIL_EXAMPLE } from '../swagger-examples';
import { BookingSeriesService } from './booking-series.service';
import {
  ConfirmSeriesDateDto,
  PauseSeriesDto,
  SeriesDateTimeDto,
  SeriesMenuDto,
  SeriesPreviewQueryDto,
} from './dto/series.dto';
import {
  DATE_CLOSED,
  DATE_NOT_FOUND,
  DATE_REFUSED,
  SERIES_DATE_EXAMPLE,
  SERIES_EXAMPLE,
  SERIES_GONE,
  SERIES_LIST_EXAMPLE,
  SERIES_MENU_EXAMPLE,
  SERIES_PREVIEW_EXAMPLE,
} from './swagger-examples';

/** « Vos sessions régulières »: the signed-in client's series. */
@ApiTags(TAGS.bookings)
@ApiBearerAuth()
@Controller('me/booking-series')
@UseGuards(ClerkAuthGuard)
export class MeBookingSeriesController {
  constructor(private readonly series: BookingSeriesService) {}

  @Get()
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'My regular sessions',
    description:
      'The running series, with the dates ahead. `enabled: false`: no new one can be ' +
      'started, the running ones go on. A date is `held` (kept, not yet to confirm), ' +
      '`to_confirm`, `unavailable` (the batch cooker is not free), `skipped`, then ' +
      '`awaiting_card`, `awaiting_chef` or `confirmed` once it is a booking. Held until ' +
      '`confirmBy`, then freed at no cost.',
  })
  @ApiOkResponse({ example: SERIES_LIST_EXAMPLE })
  list(@CurrentClerkUser() user: ClerkUser) {
    return this.series.mine(user.userId);
  }

  @Get('preview')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'The dates a series would hold',
    description:
      'After a first session at `startsAt`. `available: false`: the batch cooker is not ' +
      'free; send another time for it in `repeat.moved` of `POST /me/bookings`, or ' +
      'leave it.',
  })
  @ApiOkResponse({ example: SERIES_PREVIEW_EXAMPLE })
  preview(@Query() query: SeriesPreviewQueryDto) {
    return this.series.preview(query);
  }

  @Get('dates/:id')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'A date to confirm',
    description:
      'With the previous session to start from: its dishes (`available: false`: to ' +
      'replace), its people, its payment method and its card.',
  })
  @ApiOkResponse({ example: SERIES_DATE_EXAMPLE })
  @ApiNotFoundResponse({ description: DATE_NOT_FOUND })
  @ApiConflictResponse({ description: DATE_CLOSED })
  date(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.dateDetail(user.userId, id);
  }

  @Post('dates/:id/menu')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Ask Artemis for a menu for this session',
    description:
      'Chosen among the batch cooker’s published dishes the household can eat, from what ' +
      'Artemis remembers. Nothing is written: send the dishes kept with the confirmation.',
  })
  @ApiOkResponse({ example: SERIES_MENU_EXAMPLE })
  @ApiNotFoundResponse({ description: DATE_NOT_FOUND })
  @ApiConflictResponse({ description: DATE_CLOSED })
  menu(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SeriesMenuDto,
  ) {
    return this.series.suggest(user.userId, id, body.excludeMealIds ?? []);
  }

  @Post('dates/:id/confirm')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Confirm a session',
    description:
      'A booking request like `POST /me/bookings`, on the held slot, at today’s price: ' +
      'same boxes (`consents`, débours mandate included), same refusals. What is left ' +
      'out is taken from the previous session, its card included: the batch cooker then ' +
      'has 48 h to accept. With `newCard`, save it next with `POST /me/bookings/{id}/card`.',
  })
  @ApiCreatedResponse({ description: 'The booking.', example: CLIENT_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({ description: DATE_NOT_FOUND })
  @ApiConflictResponse({
    description:
      DATE_CLOSED +
      ' `SLOT_UNAVAILABLE`: the batch cooker is no longer free. `SERIES_UNPAID`: an ' +
      'earlier session (`bookingId`) is not paid.',
  })
  @ApiUnprocessableEntityResponse({ description: 'As `POST /me/bookings`.' })
  confirm(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ConfirmSeriesDateDto,
  ) {
    return this.series.confirm(user.userId, id, body);
  }

  @Patch('dates/:id')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Take another time for one date',
    description: 'The rhythm does not move. A skipped date is held again this way.',
  })
  @ApiOkResponse({ example: SERIES_LIST_EXAMPLE })
  @ApiNotFoundResponse({ description: DATE_NOT_FOUND })
  @ApiConflictResponse({ description: `${DATE_CLOSED} \`SLOT_UNAVAILABLE\`.` })
  @ApiUnprocessableEntityResponse({ description: DATE_REFUSED })
  move(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SeriesDateTimeDto,
  ) {
    return this.series.move(user.userId, id, body.startsAt);
  }

  @Post('dates/:id/skip')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'Pass one date: its slot is freed' })
  @ApiOkResponse({ example: SERIES_LIST_EXAMPLE })
  @ApiNotFoundResponse({ description: DATE_NOT_FOUND })
  @ApiConflictResponse({ description: DATE_CLOSED })
  skip(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.skip(user.userId, id);
  }

  @Post(':id/pause')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Pause my regular sessions',
    description: 'No slot is held before `until`. The confirmed sessions stay.',
  })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  @ApiUnprocessableEntityResponse({ description: '`SERIES_PAUSE_INVALID`.' })
  pause(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PauseSeriesDto,
  ) {
    return this.series.pause(
      { role: 'client', clerkUserId: user.userId },
      id,
      body.until,
    );
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'Take my regular sessions up again' })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  resume(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.resume({ role: 'client', clerkUserId: user.userId }, id);
  }

  @Post(':id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Stop my regular sessions',
    description:
      'The held slots are freed at once, at no cost. The confirmed sessions stay: each ' +
      'is cancelled on its own.',
  })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  stop(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.stop({ role: 'client', clerkUserId: user.userId }, id);
  }
}
