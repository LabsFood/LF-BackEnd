import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SetAttackModeDto {
  @ApiProperty({
    example: true,
    description: '`true` turns it on for 24 hours, or extends it to 24 hours from now.',
  })
  @IsBoolean()
  active!: boolean;
}

export class BlockAccountDto {
  @ApiProperty({
    example: 'Comptes créés en série, demandes répétées à Artemis.',
    description: 'For the team only: the person never reads it.',
  })
  @Transform(trim)
  @IsString()
  @Length(5, 500)
  reason!: string;
}
