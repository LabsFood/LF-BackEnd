import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { ChefSubscriptionsService } from './chef-subscriptions.service';
import {
  ChangeSubscriptionDto,
  ConfirmSubscriptionDto,
  ReturnUrlDto,
  SubscriptionChangeDto,
} from './dto/chef-subscriptions.dto';

const VIEW = {
  gridActive: true,
  tier: 'tier_2',
  tierLabel: 'Atelier',
  commissionBps: 2000,
  welcome: null,
  subscription: {
    plan: 'committed',
    priceTtcCents: 2999,
    billed: true,
    currentPeriodEnd: '2027-01-22T19:00:00.000Z',
    commitmentEndsAt: '2027-12-22T19:00:00.000Z',
    commitmentMonthsLeft: 11,
  },
  cardLast4: '4242',
  unpaid: null,
  scheduled: null,
  pausedAt: null,
  resume: null,
  confirmedBookings: 2,
  canChange: true,
  canPause: true,
  tiers: [
    {
      tier: 'tier_2',
      tierLabel: 'Atelier',
      commissionBps: 2000,
      committedMonthlyTtcCents: 2999,
      monthlyTtcCents: 3299,
    },
  ],
};
const OUTCOME = { checkoutUrl: null, subscription: VIEW };
const OUTCOME_HELP =
  'The saved card is charged at once. `checkoutUrl` is set when there is none, or when ' +
  'the bank refused or asks for the person: send them there, nothing has changed yet. ' +
  'Back with `abonnement=paye&session_id=…`, call `POST …/confirm`.';

@ApiTags('Chef subscription')
@ApiBearerAuth()
@Controller('me/chef/subscription')
@UseGuards(ClerkAuthGuard)
@ApiNotFoundResponse({ description: '`CHEF_PROFILE_NOT_FOUND`.' })
export class ChefSubscriptionsController {
  constructor(private readonly subscriptions: ChefSubscriptionsService) {}

  @Get()
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'My tier and my subscription',
    description:
      'The commission is the one on the clients of the showcase. `billed: false`: the ' +
      'team recorded the plan, no card is charged. Prices include VAT.',
  })
  @ApiOkResponse({ example: VIEW })
  mine(@CurrentClerkUser() user: ClerkUser) {
    return this.subscriptions.view(user.userId);
  }

  @Get('preview')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'What a change would cost and when it would start',
    description:
      '`on_payment`: in force once `dueTodayTtcCents` is paid. `scheduled`: at the date ' +
      '`at`, the end of the commitment or of the month paid. `now`: nothing to pay.',
  })
  @ApiOkResponse({
    example: {
      when: 'on_payment',
      at: null,
      commitmentEndsAt: '2027-12-22T19:00:00.000Z',
      creditTtcCents: 1548,
      dueTodayTtcCents: 6451,
      vatRateBps: 2000,
    },
  })
  @ApiConflictResponse({
    description:
      '`TIER_GRID_OFF`, `CHEF_PAUSED`, `SUBSCRIPTION_UNCHANGED`, `COMMITMENT_RUNNING`, ' +
      '`TIER_NOT_SELF_SERVE`.',
  })
  preview(@CurrentClerkUser() user: ClerkUser, @Query() query: SubscriptionChangeDto) {
    return this.subscriptions.preview(user.userId, query);
  }

  @Post('change')
  @ApiClerkAuthResponses()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Subscribe, change tier or plan, or end the subscription (`tier_1`)',
    description:
      'A higher tier starts once paid, less the unused days of the current month. ' +
      `Anything else is scheduled.\n\n${OUTCOME_HELP}`,
  })
  @ApiOkResponse({ example: OUTCOME })
  @ApiForbiddenResponse({ description: '`CHEF_NOT_VERIFIED`.' })
  @ApiConflictResponse({
    description:
      'As on `preview`, and `SUBSCRIPTION_UNPAID`, `PAYMENT_IN_PROGRESS`, ' +
      '`SUBSCRIPTION_JUST_PAID`.',
  })
  change(@CurrentClerkUser() user: ClerkUser, @Body() body: ChangeSubscriptionDto) {
    return this.subscriptions.change(user.userId, body);
  }

  @Delete('scheduled')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'Give up the scheduled change' })
  @ApiOkResponse({ example: VIEW })
  cancelScheduled(@CurrentClerkUser() user: ClerkUser) {
    return this.subscriptions.cancelScheduled(user.userId);
  }

  @Post('pay')
  @ApiClerkAuthResponses()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Pay a month the card refused',
    description: 'Stripe’s page. The card used there is kept for the next months.',
  })
  @ApiOkResponse({ example: { url: 'https://checkout.stripe.com/c/pay/cs_test_a1b2' } })
  @ApiConflictResponse({ description: '`NOTHING_TO_PAY`, `PAYMENT_IN_PROGRESS`.' })
  pay(@CurrentClerkUser() user: ClerkUser, @Body() body: ReturnUrlDto) {
    return this.subscriptions.payUnpaid(user.userId, body.returnUrl);
  }

  @Post('confirm')
  @ApiClerkAuthResponses()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Back from Stripe’s page: read the payment at once' })
  @ApiOkResponse({ example: { paid: true, subscription: VIEW } })
  confirm(@CurrentClerkUser() user: ClerkUser, @Body() body: ConfirmSubscriptionDto) {
    return this.subscriptions.confirm(user.userId, body.sessionId);
  }

  @Post('pause')
  @ApiClerkAuthResponses()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Pause my activity',
    description:
      'Tier 1, storefront off, nothing charged, commitment suspended. Confirmed ' +
      'prestations stay to be done.',
  })
  @ApiOkResponse({ example: VIEW })
  @ApiConflictResponse({ description: '`CHEF_PAUSED`: already paused.' })
  pause(@CurrentClerkUser() user: ClerkUser) {
    return this.subscriptions.pause(user.userId);
  }

  @Post('resume')
  @ApiClerkAuthResponses()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resume my activity',
    description:
      'The tier and the storefront come back, the commitment runs for the months left. ' +
      `Free while the month already paid is running.\n\n${OUTCOME_HELP}`,
  })
  @ApiOkResponse({ example: OUTCOME })
  @ApiConflictResponse({ description: '`CHEF_NOT_PAUSED`, `PAYMENT_IN_PROGRESS`.' })
  resume(@CurrentClerkUser() user: ClerkUser, @Body() body: ReturnUrlDto) {
    return this.subscriptions.resume(user.userId, body.returnUrl);
  }

  @Get('invoices')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'My subscription invoices, newest first' })
  @ApiOkResponse({
    example: [
      {
        id: '5f0f7c1e-6f0a-4a0e-9d3b-2f1f5a3c9b10',
        number: 'LF-ABO-2026-0001',
        paidAt: '2026-12-22T19:00:00.000Z',
        periodStart: '2026-12-22T19:00:00.000Z',
        periodEnd: '2027-01-22T19:00:00.000Z',
        tierLabel: 'Atelier',
        amountHtCents: 2499,
        amountVatCents: 500,
        vatRateBps: 2000,
        amountTtcCents: 2999,
      },
    ],
  })
  invoices(@CurrentClerkUser() user: ClerkUser) {
    return this.subscriptions.invoices(user.userId);
  }

  @Get('invoices/:id/pdf')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'One of my subscription invoices, as a PDF' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({ description: '`INVOICE_NOT_FOUND`.' })
  async invoicePdf(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { pdf, fileName } = await this.subscriptions.invoicePdf(user.userId, id);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="${fileName}"`)
      .header('Cache-Control', 'private, no-store');
    return new StreamableFile(pdf);
  }
}
