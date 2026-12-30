import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
  ArrayMaxSize,
} from 'class-validator';

import type { PromoCodeAudience, PromoCodeKind } from '../../../generated/prisma/client';
import { OfferPriceQueryDto } from '../../service-offers/dto/service-offer.dto';
import type { CodesOnline } from '../domain/codes-online';
import { GIFT_CARD_LIMITS } from '../domain/codes.rules';
import { REFERRAL_TARGETS, type ReferralTarget } from '../domain/referral-rates';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class TypedCodeDto {
  @ApiProperty({ maxLength: 40, example: 'LF-7K4M-Q2XP-9TRA' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  code!: string;
}

/** What the booking screen shows before anything is booked. */
export class CheckoutPriceDto extends OfferPriceQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceOfferId!: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Some codes are for one town.' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  addressCity?: string;

  @ApiPropertyOptional({ maxLength: 40, example: 'NOEL10' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @ApiPropertyOptional({ description: 'Leaves the reduction waiting for the client.' })
  @IsOptional()
  @IsBoolean()
  skipReduction?: boolean;

  @ApiPropertyOptional({ description: 'The gift cards of the account pay first.' })
  @IsOptional()
  @IsBoolean()
  useGiftCard?: boolean;
}

export class IssueGiftCardDto {
  @ApiProperty({
    minimum: GIFT_CARD_LIMITS.minCents,
    maximum: GIFT_CARD_LIMITS.maxCents,
    description: 'VAT included, in cents: 30 to 300 €.',
    example: 10000,
  })
  @IsInt()
  @Min(GIFT_CARD_LIMITS.minCents)
  @Max(GIFT_CARD_LIMITS.maxCents)
  amountCents!: number;

  @ApiProperty({ minLength: 2, maxLength: 120, example: 'Inès Bernard' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  recipientName!: string;

  @ApiProperty({ format: 'email', example: 'ines@exemple.fr' })
  @IsEmail()
  @MaxLength(320)
  recipientEmail!: string;

  @ApiPropertyOptional({ maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  message?: string;

  @ApiPropertyOptional({
    format: 'date',
    description: 'The day it is e-mailed, 8 AM in Paris. Without it, at once.',
    example: '2027-02-14',
  })
  @IsOptional()
  @Matches(DAY)
  sendOn?: string;
}

export class BuyGiftCardDto extends IssueGiftCardDto {
  @ApiProperty({ minLength: 2, maxLength: 120, example: 'Hugo Bernard' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  buyerName!: string;

  @ApiProperty({ format: 'email', example: 'hugo@exemple.fr' })
  @IsEmail()
  @MaxLength(320)
  buyerEmail!: string;

  @ApiProperty({
    description:
      'The page of our site to come back to: `carte=payee&session_id=…`, or ' +
      '`carte=annulee`.',
    example: 'https://batchcooking.labsfood.fr/carte-cadeau',
  })
  @IsUrl({ require_tld: false })
  returnUrl!: string;
}

export const PROMO_KINDS = ['percent', 'amount', 'commission'] as const;
export const PROMO_AUDIENCES = ['new_clients', 'all_clients', 'new_chefs'] as const;

/** Fields a code keeps being able to change; what changes counts for later bookings. */
export class UpdatePromoCodeDto {
  @ApiPropertyOptional({
    description:
      'Basis points for `percent` (up to 5000) and `commission` (up to 10000), cents for ' +
      '`amount`.',
    example: 1000,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30_000)
  value?: number;

  @ApiPropertyOptional({ nullable: true, type: Number, example: 10000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  minOrderCents?: number | null;

  @ApiPropertyOptional({ format: 'date', example: '2027-01-04' })
  @IsOptional()
  @Matches(DAY)
  startsOn?: string;

  @ApiPropertyOptional({
    format: 'date',
    description: 'Included.',
    example: '2027-01-31',
  })
  @IsOptional()
  @Matches(DAY)
  endsOn?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100_000, example: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  maxUses?: number;

  @ApiPropertyOptional({ nullable: true, type: Number, minimum: 1, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxPerPerson?: number | null;

  @ApiPropertyOptional({ enum: PROMO_AUDIENCES })
  @IsOptional()
  @IsIn(PROMO_AUDIENCES)
  audience?: PromoCodeAudience;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 120, example: 'Nice' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  chefProfileId?: string | null;

  @ApiPropertyOptional({ description: 'Another code, as long as nobody used this one.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  code?: string;
}

export class CreatePromoCodeDto extends UpdatePromoCodeDto {
  @ApiProperty({ example: 'NICE10', description: '4 to 24 letters, digits or dashes.' })
  @IsString()
  @MaxLength(40)
  declare code: string;

  @ApiProperty({ enum: PROMO_KINDS })
  @IsIn(PROMO_KINDS)
  kind!: PromoCodeKind;

  @ApiProperty({ example: 1000 })
  @IsInt()
  @Min(1)
  @Max(30_000)
  declare value: number;

  @ApiProperty({ format: 'date', example: '2027-01-04' })
  @Matches(DAY)
  declare startsOn: string;

  @ApiProperty({ format: 'date', example: '2027-01-31' })
  @Matches(DAY)
  declare endsOn: string;

  @ApiProperty({ minimum: 1, example: 50 })
  @IsInt()
  @Min(1)
  @Max(100_000)
  declare maxUses: number;

  @ApiProperty({ enum: PROMO_AUDIENCES })
  @IsIn(PROMO_AUDIENCES)
  declare audience: PromoCodeAudience;
}

export class PromoGainsQueryDto {
  @ApiProperty({ enum: PROMO_KINDS })
  @IsIn(PROMO_KINDS)
  kind!: PromoCodeKind;

  @ApiProperty({ example: 1000 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30_000)
  value!: number;
}

class ReferralUsualDto implements Record<ReferralTarget, number> {
  @ApiProperty({ minimum: 0, maximum: 5000, example: 500 })
  @IsInt()
  @Min(0)
  @Max(5000)
  clientReferee!: number;

  @ApiProperty({ minimum: 0, maximum: 5000, example: 500 })
  @IsInt()
  @Min(0)
  @Max(5000)
  clientSponsor!: number;

  @ApiProperty({ minimum: 0, maximum: 5000, example: 500 })
  @IsInt()
  @Min(0)
  @Max(5000)
  chefReferee!: number;

  @ApiProperty({ minimum: 0, maximum: 5000, example: 500 })
  @IsInt()
  @Min(0)
  @Max(5000)
  chefSponsor!: number;
}

class ReferralPeriodDto {
  @ApiProperty({ enum: REFERRAL_TARGETS })
  @IsIn(REFERRAL_TARGETS)
  target!: ReferralTarget;

  @ApiProperty({ minimum: 0, maximum: 5000, example: 800 })
  @IsInt()
  @Min(0)
  @Max(5000)
  bps!: number;

  @ApiProperty({ format: 'date' })
  @Matches(DAY)
  from!: string;

  @ApiProperty({ format: 'date', description: 'Included.' })
  @Matches(DAY)
  to!: string;
}

/** `codes-online.ts`. */
export class CodesOnlineDto implements CodesOnline {
  @ApiProperty({ description: 'The referral codes of clients and batch cookers.' })
  @IsBoolean()
  referral!: boolean;

  @ApiProperty({ description: 'The campaign codes.' })
  @IsBoolean()
  promo!: boolean;

  @ApiProperty({ description: 'The sale of gift cards.' })
  @IsBoolean()
  giftCards!: boolean;
}

export class ReferralRatesDto {
  @ApiProperty({ type: ReferralUsualDto })
  @ValidateNested()
  @Type(() => ReferralUsualDto)
  usual!: ReferralUsualDto;

  @ApiProperty({ type: [ReferralPeriodDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ReferralPeriodDto)
  periods!: ReferralPeriodDto[];
}

/** An admin applies a code for a client: on one of their bookings, or for the next. */
export class ApplyCodeDto extends TypedCodeDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The booking to change. Without it: the client’s next booking.',
  })
  @IsOptional()
  @IsUUID()
  bookingId?: string;
}
