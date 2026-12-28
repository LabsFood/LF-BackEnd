import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, Length } from 'class-validator';

export class MarkEatenDto {
  @ApiProperty({ description: '`true`: « Marquer comme mangé ». `false` undoes it.' })
  @IsBoolean()
  eaten!: boolean;
}

export class NewMemoDto {
  @ApiProperty({
    minLength: 2,
    maxLength: 200,
    example: 'Le curry était trop épicé pour les enfants',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value,
  )
  @IsString()
  @Length(2, 200)
  text!: string;
}

export class TickMemoDto {
  @ApiProperty({ description: '`true`: taken into account.' })
  @IsBoolean()
  taken!: boolean;
}
