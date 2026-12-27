import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import type { BookingStatus } from '../../../generated/prisma/client';
import { PhotoConfirmDto } from '../../dishes/dto/photo.dto';
import {
  REQUEST_STATES,
  type ChosenMethod,
  type RequestState,
} from '../domain/booking-request.rules';
import { RESCHEDULE_REASONS, type RescheduleReason } from '../domain/reschedule.rules';
import { SERIES_RHYTHMS, type SeriesRhythm } from '../domain/series.rules';
import { BOOKING_STATUSES } from '../domain/booking-status';

export class BookingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: BOOKING_STATUSES, example: 'confirmed' })
  @IsOptional()
  @IsIn(BOOKING_STATUSES)
  status?: BookingStatus;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Prestations starting at or after this time.',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Prestations starting before this time.',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

export class ChefBookingsQueryDto extends BookingsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One client’s prestations only.' })
  @IsOptional()
  @IsUUID()
  clientId?: string;
}

export class AdminBookingsQueryDto extends ChefBookingsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One batch cooker page only.' })
  @IsOptional()
  @IsUUID()
  chefId?: string;

  @ApiPropertyOptional({
    enum: REQUEST_STATES,
    example: 'awaiting_card',
    description:
      'Where a booking request stands (CGV V1), as `request.state` says. Bookings of ' +
      'the pay-to-confirm model have no request and never match.',
  })
  @IsOptional()
  @IsIn(REQUEST_STATES)
  request?: RequestState;

  @ApiPropertyOptional({
    enum: ['pending', 'late'],
    description:
      'A new time waiting for an answer: any (`pending`), or a late one only, inside ' +
      'the 48 h before the start (`late`).',
  })
  @IsOptional()
  @IsIn(['pending', 'late'])
  reschedule?: 'pending' | 'late';

  @ApiPropertyOptional({
    enum: ['asc', 'desc'],
    default: 'desc',
    description: 'By start time. `asc` with `from`: the next prestations first.',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @ApiPropertyOptional({
    enum: ['regular', 'single'],
    description: 'Sessions of a series (« Sessions régulières »), or the others.',
  })
  @IsOptional()
  @IsIn(['regular', 'single'])
  series?: 'regular' | 'single';

  @ApiPropertyOptional({
    minLength: 2,
    maxLength: 100,
    example: 'LF-2026',
    description:
      'Search, case-insensitive: the reference, the client’s name or email, ' +
      'the batch cooker’s name, the town.',
  })
  @IsOptional()
  @IsString()
  @Length(2, 100)
  q?: string;
}

export class BookingMealDto {
  @ApiProperty({
    format: 'uuid',
    description: 'A published dish of the batch cooker, or of Lab’s Food.',
  })
  @IsUUID()
  mealId!: string;

  @ApiPropertyOptional({
    minimum: 0.5,
    maximum: 50,
    description:
      'Portions of this dish. Without it, the client’s household: adults plus half ' +
      'a portion per child (Recettes BLK-27).',
    example: 2.5,
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0.5)
  @Max(50)
  portions?: number;
}

/**
 * The boxes of the booking flow (CGV art. 5.1), ticked by the client. Their texts and
 * current version come from `GET /me/profile` (`contractTerms`).
 */
export class ContractConsentsDto {
  @ApiProperty({
    description:
      'The CGV version the texts were read in. Another version counts for nothing.',
    example: '1.0',
  })
  @IsString()
  @Length(1, 16)
  version!: string;

  @ApiPropertyOptional({ description: 'The CGV box.', example: true })
  @IsOptional()
  @IsBoolean()
  cgv?: boolean;

  @ApiPropertyOptional({
    description:
      'The débours mandate box, needed when the batch cooker does the shopping.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  deboursMandate?: boolean;

  @ApiPropertyOptional({
    description:
      'The express request to start before the 14-day withdrawal period ends, needed ' +
      'when the prestation falls inside it.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  earlyExecution?: boolean;
}

/** One date of a new series, held on another day than the rhythm gives. */
export class MovedSeriesDateDto {
  @ApiProperty({
    format: 'date',
    description: 'The day the rhythm gives (`plannedOn` of the preview).',
    example: '2027-01-27',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  plannedOn!: string;

  @ApiProperty({ type: String, format: 'date-time', example: '2027-01-28T08:00:00.000Z' })
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;
}

/** « Régulièrement »: this booking is the first session of a series (27/12/2026). */
export class RepeatBookingDto {
  @ApiProperty({ enum: SERIES_RHYTHMS, description: 'Every 1, 2 or 4 weeks.' })
  @IsIn(SERIES_RHYTHMS)
  everyWeeks!: SeriesRhythm;

  @ApiPropertyOptional({
    type: [MovedSeriesDateDto],
    description: 'The dates the client moved because the batch cooker was not free.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ArrayUnique((date: MovedSeriesDateDto) => date.plannedOn)
  @ValidateNested({ each: true })
  @Type(() => MovedSeriesDateDto)
  moved?: MovedSeriesDateDto[];
}

export class NewBookingDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The service offer booked: its duration and price.',
  })
  @IsUUID()
  serviceOfferId!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the prestation starts. The end follows from the offer’s duration.',
    example: '2026-10-21T07:00:00.000Z',
  })
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, example: 4 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  persons?: number;

  @ApiPropertyOptional({
    maxLength: 255,
    description:
      'With a postcode, the street is looked up in the official address base ' +
      '(data.geopf.fr); one it cannot place is kept as typed, never refused.',
    example: '12 rue des Lilas, 75011 Paris',
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  addressLine?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description:
      'The city, apart: the agenda shows it without the street. With a postcode ' +
      '(sent, or already booked), it must be a commune that postcode serves in the ' +
      'official base (geo.api.gouv.fr): otherwise 422 `ADDRESS_CITY_MISMATCH`, ' +
      '`communes` listing those it serves; 502/504 `GEO_UNAVAILABLE` when that base ' +
      'fails.',
    example: 'Paris',
  })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  addressCity?: string;

  @ApiPropertyOptional({ maxLength: 16, example: '75011' })
  @IsOptional()
  @IsString()
  @Length(1, 16)
  addressPostalCode?: string;

  @ApiPropertyOptional({ maxLength: 2000, example: 'Digicode 4521B, 3e étage.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ description: 'The client does the shopping.', default: false })
  @IsOptional()
  @IsBoolean()
  shoppingByClient?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 20,
    default: 0,
    description:
      'Extra dishes beyond what the offer covers (the "Plats supp." counter), each ' +
      'charged `extraMealCents` from `GET /service-offers/{id}/price`.',
    example: 2,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  extraMeals?: number;

  @ApiPropertyOptional({ type: [BookingMealDto], description: 'The dishes, 20 at most.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique((meal: BookingMealDto) => meal.mealId)
  @ValidateNested({ each: true })
  @Type(() => BookingMealDto)
  meals?: BookingMealDto[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'The dishes the client books knowingly: each one `ALLERGEN_CONFLICT` or ' +
      '`ALLERGENS_UNVERIFIED` named (`conflicts`, `mealIds`), with the box « J’ai ' +
      'compris, je réserve quand même » ticked under them. Without it those refusals ' +
      'stand. The date is kept on the dish. Ignored when a batch cooker or an admin ' +
      'books: only the client can accept it.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  acknowledgedMealIds?: string[];

  @ApiPropertyOptional({
    type: ContractConsentsDto,
    description:
      'The client’s boxes, sent with the « Commander avec obligation de paiement » ' +
      'click. Required from 2026-11-21 (`CONTRACT_CONSENT_REQUIRED` lists what is ' +
      'missing). Ignored when a batch cooker or an admin books: only the client can ' +
      'consent, through `POST /me/bookings/{id}/consents`.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ContractConsentsDto)
  consents?: ContractConsentsDto;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The menu this booking comes from (`GET /me/meal-plan`): it stops being a draft, ' +
      'and what the client said is at home is ticked on the list the batch cooker sends. ' +
      'The dishes and the price are still the ones sent here. Ignored when a batch cooker ' +
      'or an admin books.',
  })
  @IsOptional()
  @IsUUID()
  mealPlanId?: string;

  @ApiPropertyOptional({
    enum: ['cb', 'avance_immediate', 'cesu'],
    description:
      'CGV V1 5.1 (decision of 2026-11-19): how the client will pay, chosen now, paid ' +
      'after the session. With it, the booking is a **request**: the client saves a ' +
      'card (`POST /me/bookings/{id}/card`, whatever the method), the batch cooker ' +
      'accepts within 48 h, and the price is charged after the session. Without it, ' +
      'the older model: paying confirms the booking. Ignored when a batch cooker or an ' +
      'admin books. `METHOD_NOT_OFFERED`, `CARD_NOT_AVAILABLE`, `URSSAF_LINK_NONE`, ' +
      '`URSSAF_LINK_REFUSED`, `URSSAF_DOSSIER_MISSING` (422); a link under review is fine.',
  })
  @IsOptional()
  @IsIn(['cb', 'avance_immediate', 'cesu'])
  paymentMethod?: ChosenMethod;

  @ApiPropertyOptional({
    maxLength: 40,
    example: 'NOEL10',
    description:
      'A promo code or someone’s referral code (23/12). One per booking, on top of a gift ' +
      'card. 422 `CODE_FORMAT`, `CODE_NOT_VALID`, `CODE_IS_YOURS`, `CODE_MIN_ORDER` ' +
      '(`minOrderCents`), `CODE_NEW_CLIENTS_ONLY`, `CODE_NOT_HERE`, `CODE_OWN_CLIENT`; ' +
      '429 `CODE_ATTEMPTS_BLOCKED` (`blockedUntil`). Ignored when a batch cooker or an ' +
      'admin books, as the two below.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @ApiPropertyOptional({
    description:
      'True: leave the reduction waiting for the client (`GET /me/codes`) for a later ' +
      'booking. Without it, it applies when no `promoCode` is sent.',
  })
  @IsOptional()
  @IsBoolean()
  skipReduction?: boolean;

  @ApiPropertyOptional({
    description:
      'True: the gift cards of the account pay first, the rest is due by ' +
      '`paymentMethod`. Ignored without a `paymentMethod`.',
  })
  @IsOptional()
  @IsBoolean()
  useGiftCard?: boolean;

  @ApiPropertyOptional({
    type: RepeatBookingDto,
    description:
      'Start a series with this booking: the same slot is held every 1, 2 or 4 weeks, ' +
      'without commitment, and each session is confirmed on its own ' +
      '(`POST /me/booking-series/dates/{id}/confirm`). Only the first session is booked ' +
      'here. Needs a `paymentMethod` (422 `SERIES_NEEDS_PAYMENT_METHOD`); 409 ' +
      '`SERIES_DISABLED` while the team keeps it off. Ignored when a batch cooker or an ' +
      'admin books.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RepeatBookingDto)
  repeat?: RepeatBookingDto;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'An id the screen makes for this booking and sends again with the same body when ' +
      'the answer was lost: the booking already created is answered, never a second one ' +
      'nor `SLOT_UNAVAILABLE`. A changed body needs a new id.',
  })
  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export class NewBookingForClientDto extends NewBookingDto {
  @ApiProperty({ format: 'uuid', description: 'The client’s account.' })
  @IsUUID()
  clientId!: string;
}

/** What a client may change: the details while `pending`, and two statuses. */
export class UpdateBookingDto extends PartialType(
  OmitType(NewBookingDto, [
    'serviceOfferId',
    'consents',
    'paymentMethod',
    'repeat',
    'requestId',
  ] as const),
) {
  @ApiPropertyOptional({
    enum: ['cancelled', 'completed'],
    description: 'Cancel (nothing paid, not started), or close a delivered prestation.',
  })
  @IsOptional()
  @IsIn(['cancelled', 'completed'])
  status?: 'cancelled' | 'completed';

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'With `cancelled` inside the 48 h before the start (CGV art. 16 and 17): the late ' +
      'cancellation amount the screen showed, in cents, read from ' +
      '`GET …/cancellation-terms`. Refused with `CANCELLATION_FEE_NOT_ACKNOWLEDGED` ' +
      '(the terms attached) when missing or different.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  acknowledgedCancellationCents?: number;

  @ApiPropertyOptional({
    minLength: 5,
    maxLength: 500,
    description:
      'With a late `cancelled`: the serious and legitimate reason the client gives (CGV ' +
      'art. 16.5). The fee is then held 5 days, not charged, while the client sends ' +
      'their proof to the team; waived by the team, it is never charged, otherwise it ' +
      'goes on the saved card when the 5 days are over.',
  })
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  seriousReason?: string;
}

/** A batch cooker moves the prestation along; the details are the client's. */
export class ChefUpdateBookingDto {
  @ApiProperty({
    enum: ['cancelled', 'shopping', 'cooking', 'delivered', 'completed'],
    description:
      '`cooking` is the arrival on site: from 2 h before the start, it records `arrivedAt`.',
  })
  @IsIn(['cancelled', 'shopping', 'cooking', 'delivered', 'completed'])
  status!: 'cancelled' | 'shopping' | 'cooking' | 'delivered' | 'completed';
}

/**
 * Body of `PUT /chef/bookings/{id}/meals` (MajorD, 17/12): the batch cooker sets the
 * dishes of a prestation, until the menu freezes. The client is told, not asked.
 */
export class ChefBookingMealsDto {
  @ApiProperty({
    type: [BookingMealDto],
    description:
      'The whole new list, 20 at most, published dishes of mine. `portions` is ' +
      'ignored: a dish kept keeps its portions, a new one is cooked for the persons ' +
      'booked (change them afterwards in the shopping list).',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique((meal: BookingMealDto) => meal.mealId)
  @ValidateNested({ each: true })
  @Type(() => BookingMealDto)
  meals!: BookingMealDto[];
}

export class AdminUpdateBookingDto extends PartialType(
  OmitType(NewBookingDto, [
    'serviceOfferId',
    'consents',
    'paymentMethod',
    'repeat',
    'requestId',
  ] as const),
) {
  @ApiPropertyOptional({
    enum: BOOKING_STATUSES,
    description:
      'Any status, audited. `disputed` (never from `cancelled`) opens a dispute; ' +
      '`completed` or `cancelled` closes it.',
  })
  @IsOptional()
  @IsIn(BOOKING_STATUSES)
  status?: BookingStatus;

  @ApiPropertyOptional({
    enum: ['client', 'chef'],
    description:
      'With `cancelled`: whose cancellation it is, when Lab’s Food records it for one ' +
      'side. `client` inside the 48 h before the start: the client’s late fee applies ' +
      '(CGV art. 16), read first from `GET /admin/bookings/:id/cancellation-terms`. ' +
      '`chef`, or left out: nothing is owed (the batch cooker never pays the client).',
  })
  @IsOptional()
  @IsIn(['client', 'chef'])
  cancelledOnBehalfOf?: 'client' | 'chef';

  @ApiPropertyOptional({
    minLength: 5,
    maxLength: 500,
    description:
      'With `cancelled` and `cancelledOnBehalfOf: client`: the client has a serious and ' +
      'legitimate reason (CGV art. 16.5, 20), so the late fee is recorded as waived and ' +
      'never charged. The reason is kept on the fee and in the audit log.',
  })
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  cancellationFeeWaivedReason?: string;

  @ApiPropertyOptional({
    enum: RESCHEDULE_REASONS,
    description:
      'With a new `startsAt` on a booking that is not over: why the team moves it. ' +
      'As many times as needed, no window, no answer awaited (MajorD 17/12); kept in ' +
      'the history (`rescheduleHistory`, by `admin`), never counted in a side’s ' +
      'allowance, and both sides are told. Default `other`.',
  })
  @IsOptional()
  @IsIn(RESCHEDULE_REASONS)
  rescheduleReason?: RescheduleReason;

  @ApiPropertyOptional({
    maxLength: 300,
    description: 'What the reason means, for both sides.',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  rescheduleReasonNote?: string;

  @ApiPropertyOptional({ minimum: 0, description: 'Cents.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  priceCents?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'What the client pays, cents.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountTtc?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'After the tax credit, cents.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountAfterTax?: number;
}

/** Step 3 of a prestation photo: the dish-photo confirm, plus a caption. */
export class BookingPhotoConfirmDto extends PhotoConfirmDto {
  @ApiPropertyOptional({ maxLength: 160, example: 'Les bocaux étiquetés' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  caption?: string;
}

export class RescheduleDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description:
      'The new start, on the hour; the duration stays. Any hour the batch cooker has no other prestation. More than ' +
      '48 h before the start: more than 48 h away and at most 30 days after the ' +
      'prestation’s first date. Inside them (until 2 h before): at least 2 h away and ' +
      'at most 14 days after it, 3 once the groceries are bought.',
    example: '2026-10-28T08:00:00.000Z',
  })
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;

  @ApiProperty({
    enum: RESCHEDULE_REASONS,
    description: 'Why: shown to the other side and to the team.',
    example: 'health',
  })
  @IsIn(RESCHEDULE_REASONS)
  reason!: RescheduleReason;

  @ApiPropertyOptional({
    maxLength: 300,
    description: 'In the proposer’s words; required with `other`.',
  })
  @ValidateIf((dto: RescheduleDto) => dto.reason === 'other')
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reasonNote?: string;
}

export class RescheduleAnswerDto {
  @ApiProperty({
    enum: ['accepted', 'declined', 'withdrawn'],
    description:
      'The other side confirms (`accepted`) or declines; whoever proposed it withdraws.',
    example: 'accepted',
  })
  @IsIn(['accepted', 'declined', 'withdrawn'])
  decision!: 'accepted' | 'declined' | 'withdrawn';
}

/** Body of `POST …/bookings/{id}/meals/replace`: a dish in allergy conflict, and the new one. */
export class ReplaceMealDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The dish in conflict with the client’s allergies.',
  })
  @IsUUID()
  from!: string;

  @ApiProperty({
    format: 'uuid',
    description:
      'A published dish of the batch cooker or of Lab’s Food, safe for the client.',
  })
  @IsUUID()
  to!: string;
}

/** A batch cooker's answer to a request (CGV 5.2): only a refusal carries a reason. */
export class RefuseBookingDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Shown to the client in the refusal e-mail.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** Where the card setup page sends the client back. */
export class BookingCardSetupDto {
  @ApiProperty({ example: 'https://batchcooking.labsfood.fr/reservation/carte?ok=1' })
  @IsString()
  successUrl!: string;

  @ApiProperty({ example: 'https://batchcooking.labsfood.fr/reservation/carte?ok=0' })
  @IsString()
  cancelUrl!: string;
}

export class BookingCardConfirmDto {
  @ApiProperty({ description: 'The `session_id` Stripe put on the return URL.' })
  @IsString()
  @MaxLength(255)
  sessionId!: string;
}

/** `GET …/:id/reschedule/busy`: the span to read, at most 31 days. */
export class RescheduleBusyQueryDto {
  @ApiProperty({ type: String, format: 'date-time', example: '2027-01-23T00:00:00.000Z' })
  @Type(() => Date)
  @IsDate()
  from!: Date;

  @ApiProperty({ type: String, format: 'date-time', example: '2027-01-24T00:00:00.000Z' })
  @Type(() => Date)
  @IsDate()
  to!: Date;
}
