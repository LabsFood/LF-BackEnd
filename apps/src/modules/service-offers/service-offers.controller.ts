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
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { UsersService } from '../users/users.service';
import {
  AdminCreateServiceOfferDto,
  CreateServiceOfferDto,
  OfferPriceQueryDto,
  UpdateServiceOfferDto,
} from './dto/service-offer.dto';
import { ServiceOffersService } from './service-offers.service';

const OFFER_EXAMPLE = {
  id: '9c3ebc99-9c0b-4ef8-bb6d-6bb9bd380a99',
  name: 'Session 4 heures',
  description: null,
  durationMinutes: 240,
  priceCents: 18000,
  currency: 'EUR',
  shoppingIncluded: true,
  shoppingFeeCents: 1500,
  mealsIncluded: 3,
  includedPersons: 2,
  extraPersonCents: 1800,
  includedPortions: 4,
  extraPortionCents: 300,
  supplements: {
    includedPersons: 2,
    extraPersonCents: 1800,
    includedPortions: 4,
    extraPortionCents: 300,
  },
  active: true,
};

const NO_CHEF = 'No batch cooker page for this account (`NOT_A_CHEF`).';
const NOT_VERIFIED = 'The candidature is not approved yet (`CHEF_NOT_VERIFIED`).';
const OFFER_ID = {
  name: 'id',
  description: 'The service offer id.',
  example: OFFER_EXAMPLE.id,
};

@ApiTags(TAGS.chefBookings)
@ApiBearerAuth()
@Controller('me/chef/service-offers')
@UseGuards(ClerkAuthGuard)
export class ServiceOffersController {
  constructor(private readonly offers: ServiceOffersService) {}

  @Get()
  @ApiOperation({
    summary: 'My service offers',
    description:
      'What I sell: a length of visit and its price. Clients book one of the active ' +
      'ones, and the length sets the slot they are offered. `supplements` is what ' +
      'applies: the people and portions I set, else the platform’s rule.',
  })
  @ApiOkResponse({ description: 'My offers, active first.', example: [OFFER_EXAMPLE] })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiForbiddenResponse({ description: NOT_VERIFIED })
  @ApiClerkAuthResponses()
  list(@CurrentClerkUser() user: ClerkUser) {
    return this.offers.list(user.userId);
  }

  @Post()
  @ApiOperation({ summary: 'Add a service offer' })
  @ApiCreatedResponse({ description: 'The offer.', example: OFFER_EXAMPLE })
  @ApiUnprocessableEntityResponse({
    description:
      '`SHOPPING_FEE_WITHOUT_SHOPPING`: a fee without `shoppingIncluded`. ' +
      '`PORTION_PRICE_WITHOUT_PORTIONS`: `extraPortionCents` without ' +
      '`includedPortions`. `OFFER_NAME_INVALID`: blank, or a reserved name.',
  })
  @ApiNotFoundResponse({ description: NO_CHEF })
  @ApiForbiddenResponse({ description: NOT_VERIFIED })
  @ApiClerkAuthResponses()
  create(@CurrentClerkUser() user: ClerkUser, @Body() body: CreateServiceOfferDto) {
    return this.offers.create(user.userId, body);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Change a service offer',
    description:
      'Only the fields sent change. Bookings already made keep their price and length. ' +
      'Turning `shoppingIncluded` off resets the fee to 0; `includedPortions: null` ' +
      'makes the portions free and clears `extraPortionCents`.',
  })
  @ApiParam(OFFER_ID)
  @ApiOkResponse({ description: 'The offer as saved.', example: OFFER_EXAMPLE })
  @ApiUnprocessableEntityResponse({
    description:
      '`SHOPPING_FEE_WITHOUT_SHOPPING`, `PORTION_PRICE_WITHOUT_PORTIONS` or ' +
      '`OFFER_NAME_INVALID`.',
  })
  @ApiNotFoundResponse({ description: `\`OFFER_NOT_FOUND\`, or ${NO_CHEF}` })
  @ApiForbiddenResponse({ description: NOT_VERIFIED })
  @ApiClerkAuthResponses()
  update(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateServiceOfferDto,
  ) {
    return this.offers.update(user.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a service offer',
    description: 'Only an offer that was never booked. Otherwise turn it off.',
  })
  @ApiParam(OFFER_ID)
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiConflictResponse({ description: '`OFFER_IN_USE`: it has bookings.' })
  @ApiNotFoundResponse({ description: `\`OFFER_NOT_FOUND\`, or ${NO_CHEF}` })
  @ApiForbiddenResponse({ description: NOT_VERIFIED })
  @ApiClerkAuthResponses()
  remove(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.offers.remove(user.userId, id);
  }
}

const PRICE_EXAMPLE = {
  serviceOfferId: OFFER_EXAMPLE.id,
  currency: 'EUR',
  priceCents: 18000,
  extraPersonsCents: 1800,
  extraMealsCents: 0,
  extraPortionsCents: 900,
  shoppingFeeCents: 1500,
  amountTtc: 22200,
  amountAfterTax: 11100,
  coveredPortions: 6,
  rules: {
    includedPersons: 2,
    extraPersonCents: 1800,
    extraMealCents: 800,
    includedPortions: 4,
    extraPortionCents: 300,
  },
};

/**
 * The back office reads every batch cooker's offers, and can add, change or delete
 * one for them (MajorD, 08/12): audited, and the batch cooker is told in-app.
 */
@ApiTags(TAGS.adminCatalog)
@ApiBearerAuth()
@Controller('admin/service-offers')
@UseGuards(ClerkAuthGuard, AdminGuard)
export class AdminServiceOffersController {
  constructor(
    private readonly offers: ServiceOffersService,
    private readonly users: UsersService,
  ) {}

  /** The admin's Postgres uuid: the audit records a person. */
  private async adminId(user: ClerkUser): Promise<string> {
    const row = await this.users.findByClerkId(user.userId);
    return row!.id;
  }

  @Get()
  @ApiOperation({
    summary: 'Admin: every batch cooker’s service offers',
    description:
      'The offers batch cookers sell (a length of visit and its price), grouped by cook ' +
      'then active first and by price, with how many bookings each carries and its ' +
      'revenue (bookings not cancelled, TTC split HT and VAT at `vatRateBps`). Not the ' +
      'formules table, which the demo used and nothing reads any more.',
  })
  @ApiOkResponse({
    description: 'Every offer, with its batch cooker.',
    example: [
      {
        ...OFFER_EXAMPLE,
        chef: {
          id: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
          displayName: 'Chef Marie D.',
        },
        bookingsCount: 3,
        vatRateBps: 1000,
        priceHtCents: 16364,
        revenue: { ttcCents: 54000, htCents: 49091, vatCents: 4909 },
      },
    ],
  })
  @ApiAdminAuthResponses()
  list() {
    return this.offers.listAll();
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Admin: batch cookers no client can book',
    description:
      'Online batch cookers (verified, active) without a single active offer: clients ' +
      'cannot book them.',
  })
  @ApiOkResponse({
    description: 'Who has no active offer.',
    example: {
      chefsWithoutActiveOffer: [
        { id: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33', displayName: 'Chef Marie D.' },
      ],
    },
  })
  @ApiAdminAuthResponses()
  summary() {
    return this.offers.adminSummary();
  }

  @Post()
  @ApiOperation({
    summary: 'Admin: add an offer for a batch cooker',
    description:
      'Same rules as the batch cooker’s own route. Audited; the batch cooker is told.',
  })
  @ApiCreatedResponse({ description: 'The offer.', example: OFFER_EXAMPLE })
  @ApiUnprocessableEntityResponse({
    description:
      '`SHOPPING_FEE_WITHOUT_SHOPPING`, `PORTION_PRICE_WITHOUT_PORTIONS` or ' +
      '`OFFER_NAME_INVALID`.',
  })
  @ApiNotFoundResponse({ description: '`CHEF_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  async create(
    @CurrentClerkUser() user: ClerkUser,
    @Body() body: AdminCreateServiceOfferDto,
  ) {
    const { chefProfileId, ...dto } = body;
    return this.offers.adminCreate(await this.adminId(user), chefProfileId, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Admin: change a batch cooker’s offer',
    description:
      'Same fields and rules as the batch cooker’s own route; bookings already made keep ' +
      'their price. Audited; the batch cooker is told.',
  })
  @ApiParam(OFFER_ID)
  @ApiOkResponse({ description: 'The offer as saved.', example: OFFER_EXAMPLE })
  @ApiUnprocessableEntityResponse({
    description:
      '`SHOPPING_FEE_WITHOUT_SHOPPING`, `PORTION_PRICE_WITHOUT_PORTIONS` or ' +
      '`OFFER_NAME_INVALID`.',
  })
  @ApiNotFoundResponse({ description: '`OFFER_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  async update(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateServiceOfferDto,
  ) {
    return this.offers.adminUpdate(await this.adminId(user), id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Admin: delete a batch cooker’s offer',
    description:
      'Only an offer never booked; otherwise turn it off. Audited; the batch cooker is told.',
  })
  @ApiParam(OFFER_ID)
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiConflictResponse({ description: '`OFFER_IN_USE`: it has bookings.' })
  @ApiNotFoundResponse({ description: '`OFFER_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  async remove(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.offers.adminRemove(await this.adminId(user), id);
  }
}

/** What a client sees before booking: public, no token. */
@ApiTags(TAGS.catalog)
@Controller('service-offers')
export class PublicServiceOffersController {
  constructor(private readonly offers: ServiceOffersService) {}

  @Get(':id/price')
  @ApiOperation({
    summary: 'Price a booking of a service offer',
    description:
      'The amounts `POST /me/bookings` will set, line by line: the offer’s price, ' +
      'adults beyond `rules.includedPersons`, the `extraMeals` asked for, the portions ' +
      'of each dish beyond `coveredPortions` (a person paid in addition brings their ' +
      'own), and the shopping fee unless `shoppingByClient`. `amountTtc` is what the client pays, ' +
      '`amountAfterTax` what they bear after the 50 % tax credit. Show these: never ' +
      'add supplements on the page. Public.\n\n' +
      'Example: `?persons=3&portions=7&meals=3&shoppingByClient=false`.',
  })
  @ApiParam(OFFER_ID)
  @ApiOkResponse({ description: 'The price, line by line.', example: PRICE_EXAMPLE })
  @ApiNotFoundResponse({
    description: '`OFFER_NOT_FOUND`: no active offer of a listed batch cooker.',
  })
  price(@Param('id', ParseUUIDPipe) id: string, @Query() query: OfferPriceQueryDto) {
    return this.offers.price(id, query);
  }
}
