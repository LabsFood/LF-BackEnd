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
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { UsersService } from '../users/users.service';
import { AdminCodesService } from './admin-codes.service';
import { ClientCodesService } from './client-codes.service';
import {
  ApplyCodeDto,
  CodesOnlineDto,
  CreatePromoCodeDto,
  IssueGiftCardDto,
  PromoGainsQueryDto,
  ReferralRatesDto,
  UpdatePromoCodeDto,
} from './dto/codes.dto';
import { GiftCardSalesService } from './gift-card-sales.service';
import { PromoCodesService } from './promo-codes.service';

const PROMO_NOT_FOUND = '`PROMO_CODE_NOT_FOUND`.';

/** « Codes et cartes » of the console, and the codes of one client. */
@ApiTags(TAGS.adminCodes)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin')
export class AdminCodesController {
  constructor(
    private readonly users: UsersService,
    private readonly promos: PromoCodesService,
    private readonly codes: AdminCodesService,
    private readonly sales: GiftCardSalesService,
    private readonly clients: ClientCodesService,
  ) {}

  // ── Campaigns ─────────────────────────────────────────────────────────────

  @Get('promo-codes')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: campaign codes',
    description:
      '`state`: `scheduled`, `active` or `ended`. `costHtCents` is what the bookings ' +
      'carrying it cost Lab’s Food; `costTtcCents` is null for a batch cooker’s code.',
  })
  @ApiOkResponse({ description: 'A page of codes.' })
  listPromos(@Query() query: PaginationQueryDto) {
    return this.promos.list(query);
  }

  @Get('promo-codes/stats')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: what the codes brought and cost this month' })
  @ApiOkResponse({
    example: {
      since: '2026-12-01',
      codesUsed: 33,
      newClients: 21,
      newChefs: 3,
      costHtCents: 29_046,
    },
  })
  promoStats() {
    return this.promos.stats();
  }

  @Get('promo-codes/gains')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: who gains what with a reduction, per tier',
    description:
      'On a session of `sessionTtcCents`, in fractional cents: round after multiplying. ' +
      'One row with `tier: null` while the tier grid is off.',
  })
  @ApiOkResponse({ description: 'One row per tier.' })
  promoGains(@Query() query: PromoGainsQueryDto) {
    return this.promos.gains(query);
  }

  @Post('promo-codes')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: create a campaign code' })
  @ApiConflictResponse({ description: '`PROMO_CODE_TAKEN`.' })
  async createPromo(
    @CurrentClerkUser() user: ClerkUser,
    @Body() dto: CreatePromoCodeDto,
  ) {
    return this.promos.create(await this.adminId(user), dto);
  }

  @Patch('promo-codes/:id')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: change a code',
    description:
      'For the bookings made from now on. A new `endsOn` restarts a stopped one.',
  })
  @ApiNotFoundResponse({ description: PROMO_NOT_FOUND })
  @ApiConflictResponse({ description: '`PROMO_CODE_USED`, `PROMO_CODE_TAKEN`.' })
  async updatePromo(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePromoCodeDto,
  ) {
    return this.promos.update(await this.adminId(user), id, dto);
  }

  @Post('promo-codes/:id/stop')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: stop a code now' })
  @ApiNotFoundResponse({ description: PROMO_NOT_FOUND })
  async stopPromo(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.promos.stop(await this.adminId(user), id);
  }

  @Delete('promo-codes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: delete a code',
    description: 'Once used it only leaves the list: bookings and invoices keep it.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: PROMO_NOT_FOUND })
  async deletePromo(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.promos.remove(await this.adminId(user), id);
  }

  // ── Referral ──────────────────────────────────────────────────────────────

  @Get('referrals')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: who brought whom',
    description: 'Amounts are null until a booking carries the reduction.',
  })
  @ApiOkResponse({ description: 'A page of referrals.' })
  referrals(@Query() query: PaginationQueryDto) {
    return this.codes.referrals(query);
  }

  @Get('settings/referral-rates')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: the referral rates and their periods' })
  @ApiOkResponse({ description: 'Usual rates, periods, and the ones running today.' })
  rates() {
    return this.codes.rates();
  }

  @Put('settings/referral-rates')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: set the referral rates and periods',
    description: 'A referral already made keeps its rates.',
  })
  @ApiOkResponse({ description: 'The rates as saved.' })
  async setRates(@CurrentClerkUser() user: ClerkUser, @Body() dto: ReferralRatesDto) {
    return this.codes.setRates(await this.adminId(user), dto);
  }

  // ── What the site offers ──────────────────────────────────────────────────

  @Get('settings/codes-online')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: what is offered on the site',
    description: 'Referral, campaign codes, sale of gift cards. All off by default.',
  })
  @ApiOkResponse({ type: CodesOnlineDto })
  online() {
    return this.codes.online();
  }

  @Put('settings/codes-online')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: switch the referral, the campaign codes, the sale of gift cards',
    description:
      'Every value, every time. Off, nothing new starts: a code is refused ' +
      '(`CODE_NOT_VALID`), for the team too, and no card is sold. Reductions already ' +
      'earned, referrals under way and cards already sold go on. Recorded in the audit log.',
  })
  @ApiOkResponse({ type: CodesOnlineDto })
  async setOnline(@CurrentClerkUser() user: ClerkUser, @Body() dto: CodesOnlineDto) {
    return this.codes.setOnline(await this.adminId(user), dto);
  }

  // ── Gift cards ────────────────────────────────────────────────────────────

  @Get('gift-cards')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: gift cards',
    description: 'The code is never shown: only its last four characters.',
  })
  @ApiOkResponse({ description: 'A page of gift cards.' })
  giftCards(@Query() query: PaginationQueryDto) {
    return this.codes.giftCards(query);
  }

  @Get('gift-cards/stats')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: gift cards sold, still to serve, about to expire' })
  @ApiOkResponse({
    example: {
      sold: { count: 14, amountTtcCents: 130_000 },
      toServe: { count: 9, balanceCents: 82_000 },
      expiring: { count: 1, balanceCents: 8_000 },
    },
  })
  giftCardStats() {
    return this.codes.giftCardStats();
  }

  @Post('gift-cards')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: give a gift card, sent by e-mail' })
  async issueGiftCard(
    @CurrentClerkUser() user: ClerkUser,
    @Body() dto: IssueGiftCardDto,
  ) {
    const card = await this.sales.issue(await this.adminId(user), dto);
    return this.codes.cardView(card);
  }

  @Post('gift-cards/:id/refund')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: refund an unused card within 14 days' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: '`GIFT_CARD_NOT_REFUNDABLE`.' })
  async refundGiftCard(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.sales.refund(await this.adminId(user), id);
  }

  // ── One client ────────────────────────────────────────────────────────────

  @Get('clients/:id/codes')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: a client’s codes, balance, and whether they are blocked',
  })
  @ApiNotFoundResponse({ description: '`CLIENT_NOT_FOUND`.' })
  clientCodes(@Param('id', ParseUUIDPipe) id: string) {
    return this.clients.of(id);
  }

  @Post('clients/:id/codes/preview')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: what a code would change, nothing written' })
  @ApiUnprocessableEntityResponse({ description: 'The same refusals as a client’s.' })
  previewCode(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApplyCodeDto) {
    return this.clients.preview(id, dto);
  }

  @Post('clients/:id/codes')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: apply a code or a gift card for a client',
    description:
      'With `bookingId`, that booking’s price changes at once; without, the next.',
  })
  @ApiConflictResponse({ description: '`BOOKING_PRICE_LOCKED`, `BOOKING_HAS_CODE`.' })
  async applyCode(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyCodeDto,
  ) {
    return this.clients.apply(await this.adminId(user), id, dto);
  }

  @Post('clients/:id/codes/unblock')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: let a client type a code again' })
  async unblock(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.clients.unblock(await this.adminId(user), id);
  }

  private async adminId(user: ClerkUser): Promise<string> {
    return (await this.users.ensurePersistedFromClerk(user.userId)).id;
  }
}
