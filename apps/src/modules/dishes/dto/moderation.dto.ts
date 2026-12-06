import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { MODERATION_REASON_CODES, REASON_LENGTH } from '../domain/moderation.rules';

export class ContentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ['pending'],
    description:
      '`pending`: the review queue, dishes **and** menus that were published and ' +
      'that nobody has looked at since. Without it: everything batch cookers wrote.',
    example: 'pending',
  })
  @IsOptional()
  @IsIn(['pending'])
  review?: 'pending';

  @ApiPropertyOptional({ enum: ['dish', 'menu'], description: 'Only one kind.' })
  @IsOptional()
  @IsIn(['dish', 'menu'])
  type?: 'dish' | 'menu';

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only this batch cooker’s content.',
  })
  @IsOptional()
  @IsUUID('4')
  chefId?: string;

  @ApiPropertyOptional({
    maxLength: 80,
    description:
      'Only content whose name, or whose batch cooker’s name, contains this. Case and ' +
      'accents are ignored.',
    example: 'velouté',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}

export class ReviewDto {
  @ApiProperty({
    enum: ['ok'],
    description: 'Looked at, nothing to change.',
    example: 'ok',
  })
  @IsIn(['ok'])
  outcome!: 'ok';

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'For other admins; the batch cooker never sees it.',
    example: 'Allergène libre « sarrasin » légitime.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ModerationDto {
  @ApiProperty({
    enum: ['suspended', 'published'],
    description: '`suspended` takes it down; `published` lifts a suspension.',
    example: 'suspended',
  })
  @IsIn(['suspended', 'published'])
  status!: 'suspended' | 'published';

  @ApiProperty({
    minLength: REASON_LENGTH.min,
    maxLength: REASON_LENGTH.max,
    description:
      `Why, in ${REASON_LENGTH.min} to ${REASON_LENGTH.max} characters, else ` +
      '`422 REASON_REQUIRED`. The batch cooker reads it exactly as written.',
    example:
      'Les allergènes ne mentionnent pas le lait, alors que la recette contient du ' +
      'beurre et du parmesan. Merci de compléter la déclaration avant de republier.',
  })
  // No length limit here: the service checks 15–500 and answers REASON_REQUIRED
  // for any other length, as documented. The request body limit bounds the rest.
  @IsString()
  reason!: string;

  @ApiPropertyOptional({
    enum: MODERATION_REASON_CODES,
    default: 'other',
    description: 'For a suspension: which kind of problem.',
    example: 'allergens-incomplete',
  })
  @IsOptional()
  @IsIn(MODERATION_REASON_CODES)
  reasonCode?: string;

  @ApiPropertyOptional({
    default: true,
    description: 'Email the batch cooker about the suspension.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  notifyChef?: boolean;
}

/** How many dishes and menus one group action takes. */
export const MODERATION_BATCH_MAX = 100;

export class ContentRefDto {
  @ApiProperty({ format: 'uuid', description: 'The dish or the menu.' })
  @IsUUID()
  id!: string;

  @ApiProperty({ enum: ['dish', 'menu'], example: 'dish' })
  @IsIn(['dish', 'menu'])
  kind!: 'dish' | 'menu';
}

export class ReviewBatchDto {
  @ApiProperty({ type: [ContentRefDto], minItems: 1, maxItems: MODERATION_BATCH_MAX })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MODERATION_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => ContentRefDto)
  items!: ContentRefDto[];
}

export class ModerationBatchDto extends ReviewBatchDto {
  @ApiProperty({
    minLength: REASON_LENGTH.min,
    maxLength: REASON_LENGTH.max,
    description:
      'Why, as for one dish: every batch cooker concerned reads it exactly as written, ' +
      'so it must hold for all of them.',
    example:
      'Les allergènes déclarés ne correspondent pas aux ingrédients de la recette.',
  })
  // No length limit here: the service answers REASON_REQUIRED, as for one dish.
  @IsString()
  reason!: string;

  @ApiPropertyOptional({ enum: MODERATION_REASON_CODES, default: 'other' })
  @IsOptional()
  @IsIn(MODERATION_REASON_CODES)
  reasonCode?: string;

  @ApiPropertyOptional({
    default: true,
    description: 'Email the batch cookers: one email each, however many items.',
  })
  @IsOptional()
  @IsBoolean()
  notifyChef?: boolean;
}
