import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CancellationFeeCheckoutDto {
  @ApiProperty({
    description: 'Where Stripe sends the client back once paid. One of our own sites.',
    example: 'https://batchcooking.labsfood.fr/espace-client/commandes/c2eebc99?frais=ok',
  })
  @IsString()
  @MaxLength(2000)
  successUrl!: string;

  @ApiProperty({
    description:
      'Where Stripe sends the client back if they give up. One of our own sites.',
    example: 'https://batchcooking.labsfood.fr/espace-client/commandes/c2eebc99',
  })
  @IsString()
  @MaxLength(2000)
  cancelUrl!: string;
}

export class CancellationChargesQueryDto {
  @ApiPropertyOptional({ enum: ['due', 'processing', 'paid', 'failed', 'waived'] })
  @IsOptional()
  @IsIn(['due', 'processing', 'paid', 'failed', 'waived'])
  status?: 'due' | 'processing' | 'paid' | 'failed' | 'waived';
}

export class WaiveCancellationChargeDto {
  @ApiProperty({
    minLength: 5,
    maxLength: 500,
    description:
      'Why it is not due: force majeure or serious event justified (art. 16.5, 20)… ' +
      'Kept in the audit log.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}
