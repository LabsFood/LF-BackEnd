import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { HIDE_REASONS, REPORT_REASONS } from '../domain/review.rules';
import type { HideReason, ReportReason } from '../domain/review.rules';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

export class CreateReviewDto {
  @ApiProperty({
    minimum: 1,
    maximum: 5,
    example: 5,
    description: 'Whole stars, 1 to 5.',
  })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({
    minLength: 10,
    maxLength: 2000,
    example: 'Trois plats, zéro vaisselle, et le frigo plein pour la semaine.',
    description: 'Optional: a rating alone is a review.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(10, 2000)
  comment?: string;
}

export class ReplyReviewDto {
  @ApiProperty({
    minLength: 2,
    maxLength: 1000,
    example: 'Merci Sophie, à dans deux semaines !',
  })
  @Transform(trim)
  @IsString()
  @Length(2, 1000)
  body!: string;
}

export class ReportReviewDto {
  @ApiProperty({ enum: REPORT_REASONS, example: 'defamation' })
  @IsIn(REPORT_REASONS)
  reason!: ReportReason;

  @ApiProperty({
    minLength: 10,
    maxLength: 1000,
    example: 'Je suis arrivée à l’heure, le client était absent.',
  })
  @Transform(trim)
  @IsString()
  @Length(10, 1000)
  detail!: string;
}

export const MODERATION_DECISIONS = ['keep', 'hide'] as const;
export type ModerationDecision = (typeof MODERATION_DECISIONS)[number];

export class ModerateReviewDto {
  @ApiProperty({
    enum: MODERATION_DECISIONS,
    example: 'hide',
    description:
      '`keep` publishes it (again); `hide` takes it down and out of the average.',
  })
  @IsIn(MODERATION_DECISIONS)
  decision!: ModerationDecision;

  @ApiPropertyOptional({
    enum: HIDE_REASONS,
    example: 'off_topic',
    description: 'Required to hide: the only grounds CGU art. 9 allows.',
  })
  @IsOptional()
  @IsIn(HIDE_REASONS)
  reason?: HideReason;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'Sent to the author and the batch cooker.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 1000)
  note?: string;
}

export const ADMIN_REVIEW_FILTERS = ['reported', 'published', 'hidden'] as const;
export type AdminReviewFilter = (typeof ADMIN_REVIEW_FILTERS)[number];

export class AdminReviewsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ADMIN_REVIEW_FILTERS,
    description: '`reported`: reported and not yet decided. Default: every review.',
  })
  @IsOptional()
  @IsIn(ADMIN_REVIEW_FILTERS)
  filter?: AdminReviewFilter;

  @ApiPropertyOptional({ format: 'uuid', description: 'One batch cooker’s reviews.' })
  @IsOptional()
  @IsUUID()
  chefProfileId?: string;
}
