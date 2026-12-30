import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';
import { oneLine, text } from '../../../common/dto/clean-text';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  Matches,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { ContractConsentsDto } from '../../bookings/dto/bookings.dto';
import { ALLERGEN_CODES } from '../../dishes/domain/dishes.rules';
import {
  EXPRESS_DESCRIPTION_MAX,
  EXPRESS_NAME_MAX,
  MAX_EXPRESS_DISHES,
  MAX_OFFER_DISHES,
  MAX_OFFER_MENUS,
  MAX_NET_CENTS,
  MAX_VALIDITY_DAYS,
  MIN_NET_CENTS,
  MIN_VALIDITY_DAYS,
  QUOTE_STATUSES,
  QUOTE_STATUS_HELP,
  START_TIME,
  TIME_SLOT_KEYS,
  TimeSlot,
} from '../domain/quote.rules';

export { QUOTE_STATUSES, QUOTE_STATUS_HELP };

/** A list of labels: each one cleaned, empty ones dropped, doubles removed. */
const labels = ({ value }: { value: unknown }) => {
  if (!Array.isArray(value)) return value;
  const seen = new Set<string>();
  return value.filter((item) => {
    if (typeof item !== 'string') return true; // left for `IsString` to refuse
    const key = item.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const cleanLabels = ({ value }: { value: unknown }) =>
  labels({
    value: Array.isArray(value)
      ? value.map((item: unknown) => oneLine({ value: item }))
      : value,
  });

/** At least one letter: a title of dashes or digits says nothing. */
const HAS_LETTER = /\p{L}/u;
const CITY = /^\p{L}[\p{L} .'’-]*$/u;
/** Metropolitan France and overseas departments: five digits. */
const POSTAL_CODE = /^\d{5}$/;

export const MAX_BUDGET_CENTS = 10_000_000; // 100 000 €

const SLOT_HELP =
  '`morning` (9 h–13 h), `afternoon` (14 h–18 h) or `evening` (18 h–22 h), Paris time.';

const START_HELP =
  'The hour the batch cooker arrives, `08:00` to `19:45` by quarter hour, Paris time. ' +
  'The prestation lasts 4 hours. It wins over the half-day.';
const START_MESSAGE = 'must be a quarter hour between 08:00 and 19:45';

export class CreateQuoteDto {
  @ApiProperty({
    description: 'Short label for the event or request.',
    example: 'Dîner d’anniversaire pour 12',
    maxLength: 255,
  })
  @Transform(oneLine)
  @IsString()
  @Length(3, 255)
  @Matches(HAS_LETTER, { message: 'title must contain letters' })
  title!: string;

  @ApiPropertyOptional({
    description:
      'The batch cooker the client wants (`id` in `GET /chefs/{id}`). Must be ' +
      'verified. Left out: an admin gives the request to one.',
    example: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
  })
  @IsOptional()
  @IsUUID()
  chefProfileId?: string;

  @ApiPropertyOptional({ example: 'Anniversaire', maxLength: 160 })
  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @MaxLength(160)
  occasion?: string;

  @ApiProperty({
    description:
      'The day wanted for the prestation (`YYYY-MM-DD`), tomorrow at the earliest.',
    example: '2026-11-14',
  })
  @IsDateString({ strict: true })
  @Length(10, 10)
  desiredDate!: string;

  @ApiPropertyOptional({
    enum: TIME_SLOT_KEYS,
    description: `Required without \`startTime\`. ${SLOT_HELP}`,
    example: 'evening',
  })
  @ValidateIf(
    (quote: CreateQuoteDto) => quote.startTime == null || quote.timeSlot != null,
  )
  @IsIn(TIME_SLOT_KEYS)
  timeSlot?: TimeSlot;

  @ApiPropertyOptional({
    description: START_HELP,
    example: '10:30',
    pattern: START_TIME.source,
  })
  @IsOptional()
  @Matches(START_TIME, { message: `startTime ${START_MESSAGE}` })
  startTime?: string;

  @ApiProperty({ minimum: 1, maximum: 200, example: 12 })
  @IsInt()
  @Min(1)
  @Max(200)
  persons!: number;

  @ApiProperty({
    minimum: 1,
    maximum: 50,
    description: 'Number of dishes wanted.',
    example: 3,
  })
  @IsInt()
  @Min(1)
  @Max(50)
  mealsCount!: number;

  @ApiProperty({
    description: 'Desired cuisine style or region.',
    example: 'Méditerranéenne',
    maxLength: 120,
  })
  @Transform(oneLine)
  @IsString()
  @Length(2, 120)
  @Matches(HAS_LETTER, { message: 'cuisine must contain letters' })
  cuisine!: string;

  @ApiPropertyOptional({ type: [String], example: ['végétarien'] })
  @IsOptional()
  @Transform(cleanLabels)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(60, { each: true })
  diet?: string[];

  @ApiPropertyOptional({ type: [String], example: ['gluten', 'fruits à coque'] })
  @IsOptional()
  @Transform(cleanLabels)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(60, { each: true })
  allergies?: string[];

  @ApiProperty({
    description: 'What the client wants, in their words.',
    example: 'Dîner dans le jardin, service simple, dessert indispensable.',
    maxLength: 4000,
  })
  @Transform(text)
  @IsString()
  @Length(10, 4000)
  @Matches(HAS_LETTER, { message: 'brief must contain letters' })
  brief!: string;

  @ApiProperty({
    description:
      'Where the prestation takes place. The batch cooker only sees the city and ' +
      'the postcode until an offer is accepted. The street is looked up in the ' +
      'official address base (data.geopf.fr); one it cannot place is kept as typed, ' +
      'never refused. 502/504 `GEO_UNAVAILABLE` when that base fails.',
    example: '12 rue des Lilas',
    maxLength: 255,
  })
  @Transform(oneLine)
  @IsString()
  @Length(3, 255)
  @Matches(HAS_LETTER, { message: 'addressLine must contain a street name' })
  addressLine!: string;

  @ApiProperty({
    example: 'Nice',
    maxLength: 120,
    description:
      'A commune that `addressPostalCode` serves in the official base ' +
      '(geo.api.gouv.fr): otherwise 422 `ADDRESS_CITY_MISMATCH`, `communes` listing ' +
      'those it serves; 502/504 `GEO_UNAVAILABLE` when that base fails.',
  })
  @Transform(oneLine)
  @IsString()
  @Length(1, 120)
  @Matches(CITY, { message: 'addressCity must be a town name' })
  addressCity!: string;

  @ApiProperty({ example: '06000', pattern: '^\\d{5}$', description: 'French postcode.' })
  @Transform(oneLine)
  @IsString()
  @Matches(POSTAL_CODE, { message: 'addressPostalCode must be 5 digits' })
  addressPostalCode!: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: MAX_BUDGET_CENTS,
    description: 'A budget hint for the batch cooker, in cents. Not a commitment.',
    example: 40000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_BUDGET_CENTS)
  budgetCents?: number;
}

/** The fields an admin may correct on a request. Never the client's address. */
class EditableQuoteFieldsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(3, 255)
  @Matches(HAS_LETTER, { message: 'title must contain letters' })
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  persons?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  mealsCount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(2, 120)
  @Matches(HAS_LETTER, { message: 'cuisine must contain letters' })
  cuisine?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @Transform(cleanLabels)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(60, { each: true })
  diet?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(text)
  @IsString()
  @Length(10, 4000)
  @Matches(HAS_LETTER, { message: 'brief must contain letters' })
  brief?: string;
}

export class UpdateQuoteAdminDto extends PartialType(EditableQuoteFieldsDto) {
  @ApiPropertyOptional({
    enum: ['submitted', 'in_review', 'closed'],
    description:
      '`in_review` to show the team is on it, `submitted` to put it back, `closed` to ' +
      'close it without follow-up (Lab’s Food’s call, not the client’s refusal): an ' +
      'offer still waiting is withdrawn, and a closed request cannot be reopened. The ' +
      'other statuses follow what the batch cooker and the client do.',
  })
  @IsOptional()
  @IsIn(['submitted', 'in_review', 'closed'])
  status?: 'submitted' | 'in_review' | 'closed';

  @ApiPropertyOptional({
    nullable: true,
    description:
      'The batch cooker who takes the request: their account id (`userId` in ' +
      '`GET /admin/chefs`). Only a verified batch cooker can be assigned, else ' +
      '`422 CHEF_NOT_ASSIGNABLE`. Send `null` to unassign.\n\n' +
      'Assigning puts the request back to `submitted`, withdraws an offer the ' +
      'previous batch cooker left open, and emails the new one.',
    example: 'f5eebc99-9c0b-4ef8-bb6d-6bb9bd380a66',
  })
  // Left out: untouched. `null`: unassign. Anything else must be a uuid.
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsUUID()
  assignedChefUserId?: string | null;
}

/**
 * An express dish (« plat express »): written in a few words for this request, no
 * recipe. Its allergens are what the batch cooker knows of; it always counts as not
 * verified.
 */
export class ExpressDishDto {
  @ApiProperty({
    example: 'Gâteau d’anniversaire au chocolat',
    maxLength: EXPRESS_NAME_MAX,
  })
  @Transform(oneLine)
  @IsString()
  @IsNotEmpty()
  @MaxLength(EXPRESS_NAME_MAX)
  name!: string;

  @ApiPropertyOptional({
    example: 'Trois étages, ganache noire, pour 12 personnes.',
    maxLength: EXPRESS_DESCRIPTION_MAX,
  })
  @IsOptional()
  @Transform(text)
  @IsString()
  @MaxLength(EXPRESS_DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({
    type: [String],
    enum: ALLERGEN_CODES,
    description:
      'The regulated allergens the batch cooker knows the dish contains, by code ' +
      '(`GET /referentials/allergens`). Optional: an express dish is never verified, ' +
      'so the client is always invited to talk about it.',
    example: ['eggs', 'milk', 'gluten'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(ALLERGEN_CODES.length)
  @IsIn(ALLERGEN_CODES, { each: true })
  allergens?: string[];
}

/** Body of `POST …/quotes/:id/offers`. */
export class CreateQuoteOfferDto {
  @ApiPropertyOptional({
    minimum: MIN_NET_CENTS,
    maximum: MAX_NET_CENTS,
    description:
      'What the client pays, VAT included, in cents (MajorD, 22/12). VAT and the Lab’s ' +
      'Food part come out of it; the net is stored with the offer. One of ' +
      '`clientPriceCents` and `netCents`, never both (`PRICE_GIVEN_TWICE`).',
    example: 22000,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_NET_CENTS)
  @Max(MAX_NET_CENTS)
  clientPriceCents?: number;

  @ApiPropertyOptional({
    minimum: MIN_NET_CENTS,
    maximum: MAX_NET_CENTS,
    description:
      'Or what the batch cooker wants to receive, in cents: the API adds the Lab’s Food ' +
      'part and VAT to get the client price. Required without `clientPriceCents`.',
    example: 17000,
  })
  @ValidateIf((offer: CreateQuoteOfferDto) => offer.clientPriceCents == null)
  @IsInt()
  @Min(MIN_NET_CENTS)
  @Max(MAX_NET_CENTS)
  netCents?: number;

  @ApiPropertyOptional({
    minimum: MIN_VALIDITY_DAYS,
    maximum: MAX_VALIDITY_DAYS,
    default: 7,
    description: 'How many days the client has to answer. After that the offer expires.',
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_VALIDITY_DAYS)
  @Max(MAX_VALIDITY_DAYS)
  validityDays?: number;

  @ApiPropertyOptional({
    description: 'What is included, what is not: shopping, travel, service.',
    example: 'Courses incluses. Déplacement compris dans un rayon de 30 km.',
    maxLength: 2000,
  })
  @IsOptional()
  @Transform(text)
  @IsString()
  @MaxLength(2000)
  conditions?: string;

  @ApiPropertyOptional({
    description:
      'Another day than the one asked (`YYYY-MM-DD`), when the batch cooker is not ' +
      'free then. Left out: the day the client asked for.',
    example: '2026-11-15',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @Length(10, 10)
  proposedDate?: string;

  @ApiPropertyOptional({
    enum: TIME_SLOT_KEYS,
    description: `Another slot. ${SLOT_HELP}`,
  })
  @IsOptional()
  @IsIn(TIME_SLOT_KEYS)
  proposedTimeSlot?: TimeSlot;

  @ApiPropertyOptional({
    description: `Another hour. ${START_HELP}`,
    example: '15:00',
    pattern: START_TIME.source,
  })
  @IsOptional()
  @Matches(START_TIME, { message: `proposedStartTime ${START_MESSAGE}` })
  proposedStartTime?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      `Published dishes of the batch cooker, by id, at most ${MAX_OFFER_DISHES} in all ` +
      "with the menus' dishes and the express ones. They become the prestation's " +
      'dishes when the client accepts. An express dish already written for this ' +
      'request, and not dropped, can be put again.',
    example: ['8c1d9f3e-7a2b-4c5d-9e0f-1a2b3c4d5e6f'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_OFFER_DISHES)
  @IsUUID('4', { each: true })
  dishIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Published menus of the batch cooker, by id: each brings its dishes, shown ' +
      'grouped under the menu.',
    example: ['3f2e1d0c-9b8a-4765-8432-10fedcba9876'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_OFFER_MENUS)
  @IsUUID('4', { each: true })
  menuIds?: string[];

  @ApiPropertyOptional({
    type: [ExpressDishDto],
    description:
      `Express dishes written for this request, at most ${MAX_EXPRESS_DISHES}. They stay ` +
      "out of the batch cooker's catalogue until they keep or drop them, after the " +
      'prestation.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EXPRESS_DISHES)
  @ValidateNested({ each: true })
  @Type(() => ExpressDishDto)
  expressDishes?: ExpressDishDto[];
}

/** Body of `POST /me/express-dishes/{id}/decision`. */
export class ExpressDecisionDto {
  @ApiProperty({
    enum: ['kept', 'dropped'],
    description:
      '`kept`: the dish joins the catalogue as a draft, to complete before publishing. ' +
      '`dropped`: it is archived; the prestations it was cooked in keep it.',
  })
  @IsIn(['kept', 'dropped'])
  decision!: 'kept' | 'dropped';
}

/** Body of the routes that say no, with an optional reason. */
export class DeclineDto {
  @ApiPropertyOptional({
    description: 'Why, in a sentence. Read by the other side.',
    example: 'Je ne suis pas disponible ce week-end.',
    maxLength: 1000,
  })
  @IsOptional()
  @Transform(text)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export const ADMIN_QUOTE_FILTERS = ['needs_chef'] as const;

/** Body of an acceptance: the booking boxes, ticked with the « accept » click. */
export class AcceptOfferDto {
  @ApiPropertyOptional({
    type: ContractConsentsDto,
    description:
      'Accepting concludes the contract: from 2026-11-21 the CGV box is required, and ' +
      'the early-execution request when the prestation falls inside the 14-day ' +
      'withdrawal period (`CONTRACT_CONSENT_REQUIRED` lists what is missing).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ContractConsentsDto)
  consents?: ContractConsentsDto;
}

/**
 * Body of `POST /me/chef/quotes`: a free offer. The batch cooker writes what a
 * client writes in a custom request (title, day, slot, persons, dishes, cuisine,
 * brief) and prices it at once, as an answer to a request. No address: the
 * session happens at the client's, as their profile gives it. No diets: the
 * client's allergies are read from their profile by the offer's check.
 */
export class CreateChefQuoteDto extends IntersectionType(
  PickType(CreateQuoteDto, [
    'title',
    'desiredDate',
    'timeSlot',
    'startTime',
    'persons',
    'mealsCount',
    'cuisine',
    'brief',
  ] as const),
  OmitType(CreateQuoteOfferDto, [
    'proposedDate',
    'proposedTimeSlot',
    'proposedStartTime',
  ] as const),
) {
  @ApiProperty({
    format: 'uuid',
    description:
      'The client, by account id: one the batch cooker already knows (a booking or a ' +
      'conversation between them), else `404 CLIENT_NOT_FOUND`.',
  })
  @IsUUID()
  clientId!: string;
}
