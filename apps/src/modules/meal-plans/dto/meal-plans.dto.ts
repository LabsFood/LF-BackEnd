import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { MAX_PLAN_ITEMS } from '../domain/menu.rules';
import { MAX_PANTRY } from '../domain/pantry.rules';

export class StartMealPlanDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The service offer: it brings the batch cooker, the price and the count.',
  })
  @IsUUID()
  serviceOfferId!: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description: 'Default: the household of the profile, a child as half a person.',
    example: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  persons?: number;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Dishes already chosen; the rest of the menu is filled in.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PLAN_ITEMS)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  mealIds?: string[];
}

export class UpdateMealPlanDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, example: 4 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  persons?: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 500,
    maximum: 100_000,
    description:
      'The groceries, at most, in cents: dearer dishes are swapped for others that hold ' +
      'in it. Null takes the limit away and changes no dish.',
    example: 4500,
  })
  @IsOptional()
  @IsInt()
  @Min(500)
  @Max(100_000)
  groceriesBudgetCents?: number | null;
}

export class SwapDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  itemId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  mealId!: string;
}

export class SwapsDto {
  @ApiProperty({ type: [SwapDto], description: 'All applied, or none.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PLAN_ITEMS)
  @ArrayUnique((swap: SwapDto) => swap.itemId)
  @ValidateNested({ each: true })
  @Type(() => SwapDto)
  swaps!: SwapDto[];
}

export class PickDishDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The dish wanted; left out, the best one that suits the household.',
  })
  @IsOptional()
  @IsUUID()
  mealId?: string;
}

export class AlternativesQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The dish to replace.' })
  @IsOptional()
  @IsUUID()
  itemId?: string;
}

export class PantryItemDto {
  @ApiProperty({ example: 'Riz basmati' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ example: 'g', description: 'The unit of the line, as served.' })
  @IsString()
  @MaxLength(32)
  unit!: string;

  @ApiProperty({ description: '« J’ai déjà » ticked, or unticked.' })
  @IsBoolean()
  have!: boolean;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'How much of it, in `unit`; null or left out: all that is needed.',
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(100_000)
  qty?: number | null;
}

export class SetPantryDto {
  @ApiProperty({ type: [PantryItemDto] })
  @IsArray()
  @ArrayMaxSize(MAX_PANTRY)
  @ValidateNested({ each: true })
  @Type(() => PantryItemDto)
  items!: PantryItemDto[];
}
