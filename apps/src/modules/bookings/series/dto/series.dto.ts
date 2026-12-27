import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';

import { SERIES_RHYTHMS, type SeriesRhythm } from '../../domain/series.rules';
import { NewBookingDto } from '../../dto/bookings.dto';

export class SeriesPreviewQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceOfferId!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'The first session.',
    example: '2027-01-13T08:00:00.000Z',
  })
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;

  @ApiProperty({ enum: SERIES_RHYTHMS, example: 1 })
  @Type(() => Number)
  @IsInt()
  @IsIn(SERIES_RHYTHMS)
  everyWeeks!: SeriesRhythm;
}

/** A booking of the series' offer at the held time: the rest as for a new booking. */
export class ConfirmSeriesDateDto extends OmitType(NewBookingDto, [
  'serviceOfferId',
  'startsAt',
  'repeat',
] as const) {
  @ApiPropertyOptional({
    description:
      'True: pay with another card. The booking then waits for `POST …/{id}/card`, as a ' +
      'first one does. Without it, the card of the previous session is used.',
  })
  @IsOptional()
  @IsBoolean()
  newCard?: boolean;
}

export class SeriesDateTimeDto {
  @ApiProperty({ type: String, format: 'date-time', example: '2027-01-28T08:00:00.000Z' })
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;
}

export class PauseSeriesDto {
  @ApiProperty({
    format: 'date',
    description: 'The first day sessions are wanted again.',
    example: '2027-02-24',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  until!: string;
}

export class SeriesMenuDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: '« Un autre menu »: the dishes of the proposals turned down.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsUUID(undefined, { each: true })
  excludeMealIds?: string[];
}
