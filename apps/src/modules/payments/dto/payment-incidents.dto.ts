import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class PaymentIncidentsQueryDto {
  @ApiPropertyOptional({
    enum: ['open', 'all'],
    default: 'open',
    description: '`open`: only what still waits for the team.',
  })
  @IsOptional()
  @IsIn(['open', 'all'])
  filter?: 'open' | 'all';
}

export class NameFaultDto {
  @ApiProperty({
    enum: ['chef', 'platform'],
    description:
      '`chef`: their share of the disputed amount is taken back. `platform`: ' +
      'Lab’s Food bears it all.',
  })
  @IsIn(['chef', 'platform'])
  fault!: 'chef' | 'platform';
}

export class UpdatePaymentIncidentDto {
  @ApiPropertyOptional({
    example: 'AV-2026-0004',
    description: 'The number of the credit note issued to the client.',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(1, 64)
  creditNoteNumber?: string;

  @ApiPropertyOptional({
    example: 'Virement reçu le 28/12',
    description: 'How the batch cooker’s share was taken back, when done by hand.',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(1, 255)
  recoveryReference?: string;
}
