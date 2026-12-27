import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminGuard } from '../../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../../auth/current-clerk-user.decorator';
import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../../common/swagger/auth-responses';
import { TAGS } from '../../../common/swagger/tags';
import { BOOKING_DETAIL_EXAMPLE } from '../swagger-examples';
import { BookingSeriesService } from './booking-series.service';
import { PauseSeriesDto, SeriesDateTimeDto } from './dto/series.dto';
import { DATE_REFUSED, SERIES_EXAMPLE, SERIES_GONE } from './swagger-examples';

/** A regular client, seen by their batch cooker. */
@ApiTags(TAGS.chefBookings)
@ApiBearerAuth()
@ApiForbiddenResponse({ description: '`CHEF_NOT_VERIFIED`.' })
@Controller('chef')
@UseGuards(ClerkAuthGuard)
export class ChefBookingSeriesController {
  constructor(private readonly series: BookingSeriesService) {}

  @Get('booking-series/:id')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'The regular sessions of one of my clients' })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  detail(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.forChef(user.userId, id);
  }

  @Post('booking-series/:id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Stop keeping this slot',
    description:
      'The held slots are free again and the client is told. The sessions already ' +
      'accepted stay.',
  })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  stop(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.stop({ role: 'chef', clerkUserId: user.userId }, id);
  }

  @Post('bookings/:id/other-date')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'Offer another date for a session of a series',
    description:
      'Instead of accepting or refusing the request: it is closed, nothing is charged, ' +
      'and the new slot is held until the client confirms it.',
  })
  @ApiOkResponse({ description: 'The closed request.', example: BOOKING_DETAIL_EXAMPLE })
  @ApiNotFoundResponse({
    description: '`SERIES_DATE_NOT_FOUND`: not mine, or not a session of a series.',
  })
  @ApiConflictResponse({ description: '`NOT_A_REQUEST` or `SLOT_UNAVAILABLE`.' })
  @ApiUnprocessableEntityResponse({ description: DATE_REFUSED })
  otherDate(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SeriesDateTimeDto,
  ) {
    return this.series.proposeDate(user.userId, id, body.startsAt);
  }
}

/** The console: the series of a client, and what the team does at their request. */
@ApiTags(TAGS.adminBookings)
@ApiBearerAuth()
@Controller('admin')
@UseGuards(ClerkAuthGuard, AdminGuard)
export class AdminBookingSeriesController {
  constructor(private readonly series: BookingSeriesService) {}

  @Get('clients/:id/booking-series')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'The regular sessions of a client',
    description: 'The running ones. `{id}` is the account’s id.',
  })
  @ApiOkResponse({ example: { data: [SERIES_EXAMPLE] } })
  ofClient(@Param('id', ParseUUIDPipe) id: string) {
    return this.series.ofClient(id);
  }

  @Post('booking-series/:id/pause')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Pause a series at the client’s request' })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  @ApiUnprocessableEntityResponse({ description: '`SERIES_PAUSE_INVALID`.' })
  pause(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PauseSeriesDto,
  ) {
    return this.series.pause({ role: 'admin', clerkUserId: user.userId }, id, body.until);
  }

  @Post('booking-series/:id/resume')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Take a series up again at the client’s request' })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  resume(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.resume({ role: 'admin', clerkUserId: user.userId }, id);
  }

  @Post('booking-series/:id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Stop a series at the client’s request',
    description: 'The client and the batch cooker are told. The confirmed sessions stay.',
  })
  @ApiOkResponse({ example: SERIES_EXAMPLE })
  @ApiNotFoundResponse({ description: SERIES_GONE })
  stop(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.series.stop({ role: 'admin', clerkUserId: user.userId }, id);
  }
}
