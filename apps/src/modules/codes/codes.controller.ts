import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  ApiProperty,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsString, Matches, MaxLength } from 'class-validator';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import {
  BuyGiftCardDto,
  CheckoutPriceDto,
  CodesOnlineDto,
  TypedCodeDto,
} from './dto/codes.dto';
import { GiftCardSalesService } from './gift-card-sales.service';
import { MyCodesService } from './my-codes.service';

const REFUSED =
  '`CODE_FORMAT`, `CODE_NOT_VALID` (unknown, stopped, over or used up: never said ' +
  'which), `CODE_IS_YOURS`, `CODE_MIN_ORDER` (with `minOrderCents`), ' +
  '`CODE_NEW_CLIENTS_ONLY`, `CODE_NOT_HERE`, `CODE_OWN_CLIENT`.';
const BLOCKED =
  '`CODE_ATTEMPTS_BLOCKED`: five wrong codes, nothing is read for fifteen minutes ' +
  '(`blockedUntil`).';

class GiftCardReturnDto {
  @ApiProperty({ example: 'cs_live_a1b2c3' })
  @IsString()
  @MaxLength(255)
  @Matches(/^cs_[A-Za-z0-9_]+$/)
  sessionId!: string;
}

class OfferedCodesDto extends CodesOnlineDto {
  @ApiProperty({ description: 'On sale, or a card already sold can still be spent.' })
  giftCardsUsable!: boolean;
}

/** What the public pages show or hide. */
@ApiTags(TAGS.codes)
@Controller('codes')
@UseGuards(ThrottlerGuard)
@SkipThrottle({ payments: true, register: true })
export class OfferedCodesController {
  constructor(private readonly mine: MyCodesService) {}

  @Get('online')
  @ApiOperation({
    summary: 'What the site offers: referral, campaign codes, gift cards',
    description: 'Set by the team in the console. What is off is not shown.',
  })
  @ApiOkResponse({ type: OfferedCodesDto })
  online() {
    return this.mine.online();
  }
}

/** Buying a gift card: no account needed. */
@ApiTags(TAGS.codes)
@Controller('gift-cards')
@UseGuards(ThrottlerGuard)
export class GiftCardsController {
  constructor(private readonly sales: GiftCardSalesService) {}

  @Post()
  @Throttle({ register: { limit: 20, ttl: 3_600_000 } })
  @ApiOperation({
    summary: 'Buy a gift card',
    description:
      'Answers the Stripe page to pay on. The card is worth nothing until it is paid; ' +
      'then its code goes by e-mail, with a PDF, to the person it is for, on the day ' +
      'chosen. The code is never returned here.',
  })
  @ApiCreatedResponse({
    example: { url: 'https://checkout.stripe.com/c/pay/cs_live_a1b2c3' },
  })
  @ApiConflictResponse({ description: '`GIFT_CARDS_NOT_SOLD`: switched off.' })
  @ApiServiceUnavailableResponse({
    description: '`PAYMENTS_UNAVAILABLE` or `GIFT_CARDS_UNAVAILABLE`.',
  })
  buy(@Body() dto: BuyGiftCardDto) {
    return this.sales.buy(dto);
  }

  @Get('confirm')
  @SkipThrottle({ register: true })
  @ApiOperation({ summary: 'Back from Stripe: is the gift card paid?' })
  @ApiOkResponse({
    example: {
      paid: true,
      amountCents: 10_000,
      recipientName: 'Inès Bernard',
      sendOn: null,
    },
  })
  @ApiNotFoundResponse({ description: '`GIFT_CARD_NOT_FOUND`.' })
  confirm(@Query() query: GiftCardReturnDto) {
    return this.sales.confirm(query.sessionId);
  }
}

@ApiTags(TAGS.codes)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me')
export class MyCodesController {
  constructor(private readonly mine: MyCodesService) {}

  @Get('codes')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'My gift cards, my referral code and who used it',
    description:
      '`waitingReduction` applies by itself to the next booking. Lists hold five rows ' +
      'at most.',
  })
  @ApiOkResponse({
    example: {
      referral: {
        code: 'LEA-7K4M',
        refereeBps: 500,
        sponsorBps: 500,
        total: 1,
        people: [
          {
            id: '5f0f7c1e-6f0a-4a0e-9d3b-2f1f5a3c9b10',
            name: 'Nina F.',
            sessionAt: '2027-01-23T08:00:00.000Z',
            settledAt: null,
            rewardBps: 500,
            reward: 'pending',
          },
        ],
      },
      waitingReduction: { source: 'referral_sponsor', kind: 'percent', value: 500 },
      giftCards: {
        balanceCents: 5_000,
        cards: [
          {
            last4: 'K2VD',
            buyerName: 'Hugo Bernard',
            balanceCents: 5_000,
            expiresAt: '2027-06-23T21:59:59.000Z',
          },
        ],
        movements: [],
      },
      blockedUntil: null,
    },
  })
  get(@CurrentClerkUser() user: ClerkUser) {
    return this.mine.mine(user.userId);
  }

  @Post('gift-cards')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'Add a gift card to my account' })
  @ApiOkResponse({
    example: {
      last4: 'K2VD',
      balanceCents: 5_000,
      expiresAt: '2027-06-23T21:59:59.000Z',
    },
  })
  @ApiUnprocessableEntityResponse({ description: '`CODE_FORMAT` or `CODE_NOT_VALID`.' })
  @ApiTooManyRequestsResponse({ description: BLOCKED })
  addGiftCard(@CurrentClerkUser() user: ClerkUser, @Body() dto: TypedCodeDto) {
    return this.mine.addGiftCard(user.userId, dto.code);
  }

  @Post('checkout/price')
  @HttpCode(HttpStatus.OK)
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'The price of a booking with its code and gift cards',
    description:
      'Nothing is written. `toPayCents` is due by card, CESU or immediate advance; ' +
      '`taxCreditCents` is the tax credit on that part only: with the immediate advance ' +
      'it is taken off at once, otherwise the tax office gives it back later.',
  })
  @ApiOkResponse({ description: 'The recap, line by line.' })
  @ApiUnprocessableEntityResponse({ description: REFUSED })
  @ApiTooManyRequestsResponse({ description: BLOCKED })
  price(@CurrentClerkUser() user: ClerkUser, @Body() dto: CheckoutPriceDto) {
    return this.mine.price(user.userId, dto);
  }

  @Get('chef/codes')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'Batch cooker: my referral code and what it brought' })
  @ApiOkResponse({
    example: {
      code: 'CAMILLE-7K4M',
      clientRefereeBps: 500,
      chefRefereeBps: 500,
      sponsorBps: 500,
      people: 3,
      rewards: 2,
      leftThisMonth: 1,
    },
  })
  @ApiNotFoundResponse({ description: '`CHEF_PROFILE_NOT_FOUND`: not approved yet.' })
  chef(@CurrentClerkUser() user: ClerkUser) {
    return this.mine.chef(user.userId);
  }
}
