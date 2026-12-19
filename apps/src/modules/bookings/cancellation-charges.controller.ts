import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { BookingCancellationsService } from './booking-cancellations.service';
import {
  CancellationChargesQueryDto,
  CancellationFeeCheckoutDto,
  WaiveCancellationChargeDto,
} from './dto/cancellation.dto';
import { ApiBookingId } from './swagger-examples';

const TERMS_HELP =
  'What cancelling now costs the client (CGV art. 16), to show before the button. ' +
  'Nothing more than 48 h before the start, nor on a booking not confirmed yet, nor ' +
  'while the client can still withdraw. Then 50 % of the prestation’s price until 24 h ' +
  'before, 100 % after, charged on the saved card. HT, VAT rate and TTC detailed. ' +
  'Send `amountTtcCents` back as `acknowledgedCancellationCents` with ' +
  '`status: cancelled`.';

const TERMS_EXAMPLE = {
  charge: true,
  reason: null,
  shareBps: 5000,
  amountTtcCents: 11000,
  vatRateBps: 1000,
  amountHtCents: 10000,
  amountVatCents: 1000,
  halfFrom: '2027-01-18T09:00:00.000Z',
  fullFrom: '2027-01-19T09:00:00.000Z',
  card: { brand: 'visa', last4: '4242' },
};

/** The client's side: the cost before cancelling, and paying an unpaid fee. */
@ApiTags(TAGS.bookings)
@ApiBearerAuth()
@Controller('me/bookings')
@UseGuards(ClerkAuthGuard)
export class MeCancellationController {
  constructor(private readonly cancellations: BookingCancellationsService) {}

  @Get(':id/cancellation-terms')
  @ApiOperation({
    summary: 'What cancelling my booking now costs',
    description: TERMS_HELP,
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The terms.', example: TERMS_EXAMPLE })
  @ApiNotFoundResponse({
    description: '`BOOKING_NOT_FOUND`: no such booking, or not mine.',
  })
  @ApiClerkAuthResponses()
  terms(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cancellations.terms(user.userId, id);
  }

  @Post(':id/cancellation-fee/checkout')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Pay my late cancellation fee by card',
    description:
      'When the saved card was refused, or none was saved: a Stripe Checkout page for ' +
      'the fee. A second click gets the same page.',
  })
  @ApiBookingId()
  @ApiCreatedResponse({
    description: 'The Stripe page.',
    example: {
      sessionId: 'cs_test_a1B2c3',
      url: 'https://checkout.stripe.com/c/pay/cs_test_a1B2c3',
    },
  })
  @ApiNotFoundResponse({ description: '`CANCELLATION_FEE_NOT_FOUND`.' })
  @ApiConflictResponse({
    description: '`CANCELLATION_FEE_NOT_DUE`: paid, waived, or being paid.',
  })
  @ApiClerkAuthResponses()
  checkout(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancellationFeeCheckoutDto,
  ) {
    return this.cancellations.checkout(user.userId, id, body);
  }
}

/** Lab’s Food's side: every late cancellation fee, and its waiver. */
@ApiTags(TAGS.adminBookings)
@ApiBearerAuth()
@Controller('admin/cancellation-charges')
@UseGuards(ClerkAuthGuard, AdminGuard)
export class AdminCancellationChargesController {
  constructor(private readonly cancellations: BookingCancellationsService) {}

  @Get()
  @ApiOperation({
    summary: 'List the late cancellation fees',
    description: 'Open ones first (`due`, `processing`, `failed`), oldest first.',
  })
  @ApiOkResponse({
    description: 'At most 200, each with its booking, client and batch cooker.',
  })
  @ApiAdminAuthResponses()
  list(@Query() query: CancellationChargesQueryDto) {
    return this.cancellations.list(query);
  }

  @Post(':id/waive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Waive a late cancellation charge',
    description:
      'Force majeure or serious event justified within 5 days (art. 16.5, 20). A fee ' +
      'already paid is refunded in full. Audited.',
  })
  @ApiOkResponse({ description: 'The charge, `waived`.' })
  @ApiNotFoundResponse({ description: '`CANCELLATION_CHARGE_NOT_FOUND`.' })
  @ApiConflictResponse({
    description: '`CANCELLATION_CHARGE_PROCESSING` or `CANCELLATION_CHARGE_SETTLED`.',
  })
  @ApiAdminAuthResponses()
  waive(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: WaiveCancellationChargeDto,
  ) {
    return this.cancellations.waive(user.userId, id, body.reason);
  }
}

/** Before an admin cancels for the client. */
@ApiTags(TAGS.adminBookings)
@ApiBearerAuth()
@Controller('admin/bookings')
@UseGuards(ClerkAuthGuard, AdminGuard)
export class AdminCancellationTermsController {
  constructor(private readonly cancellations: BookingCancellationsService) {}

  @Get(':id/cancellation-terms')
  @ApiOperation({
    summary: 'What cancelling now would cost the client',
    description:
      TERMS_HELP +
      ' Then `PATCH /admin/bookings/:id` with `status: cancelled` and ' +
      '`cancelledOnBehalfOf: client`.',
  })
  @ApiBookingId()
  @ApiOkResponse({ description: 'The terms.', example: TERMS_EXAMPLE })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  terms(@Param('id', ParseUUIDPipe) id: string) {
    return this.cancellations.termsForAdmin(id);
  }
}
