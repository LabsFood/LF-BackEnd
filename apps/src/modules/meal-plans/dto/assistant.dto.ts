import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBase64,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Length,
  Max,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { ALLERGEN_CODES } from '../../dishes/domain/dishes.rules';

/** A pasted list of wishes, a whole fridge: long, but one screen of text. */
export const MAX_MESSAGE = 1500;
/** The browser shrinks the photo first; the API refuses a body over 1 MB anyway. */
export const MAX_PHOTO_BASE64 = 900_000;

export class AskAssistantDto {
  @ApiProperty({ example: 'mercredi végétarien', maxLength: MAX_MESSAGE })
  @IsString()
  @Length(1, MAX_MESSAGE)
  message!: string;
}

export class FridgePhotoDto {
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['image/jpeg', 'image/png', 'image/webp'])
  mimeType!: string;

  @ApiProperty({ description: 'The photo, base64. Read once, never stored.' })
  @IsBase64()
  @MaxLength(MAX_PHOTO_BASE64)
  base64!: string;
}

export class FridgeItemDto {
  @ApiProperty({ example: 'Courgettes' })
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 3 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(100_000)
  qty?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'piece' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  unit?: string | null;
}

export class CookFridgeDto {
  @ApiProperty({ type: [FridgeItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => FridgeItemDto)
  items!: FridgeItemDto[];
}

export class ConfirmAllergyDto {
  @ApiProperty({ type: [String], enum: ALLERGEN_CODES, example: ['peanuts'] })
  @IsArray()
  @ArrayMaxSize(14)
  @IsIn(ALLERGEN_CODES, { each: true })
  codes!: string[];

  @ApiProperty({
    type: [String],
    description: 'What the 14 do not cover.',
    example: ['kiwi'],
  })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @Length(1, 60, { each: true })
  custom!: string[];

  @ApiProperty({ description: 'The `consent.version` of the card the client accepted.' })
  @IsString()
  @MaxLength(32)
  consentVersion!: string;
}
