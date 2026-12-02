import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

/** Shape only: IBAN checksum, SEPA zone and BIC are `bank-account.rules.ts` (422). */
export class BankAccountUploadUrlDto {
  @ApiProperty({ example: 'application/pdf' })
  @IsString()
  @MaxLength(120)
  mimeType!: string;

  @ApiProperty({ example: 184320, description: 'Bytes, 10 MB at most.' })
  @IsInt()
  @Min(1)
  sizeBytes!: number;
}

export class SaveBankAccountDto {
  @ApiProperty({
    example: 'Atelier Nadia Batch SAS',
    description: 'The account holder as the bank writes it: the business.',
    maxLength: 140,
  })
  @IsString()
  @MaxLength(140)
  holderName!: string;

  @ApiProperty({ example: 'FR76 3000 6000 0112 3456 7890 189', maxLength: 42 })
  @IsString()
  @MaxLength(42)
  iban!: string;

  @ApiProperty({ example: 'AGRIFRPPXXX', maxLength: 14 })
  @IsString()
  @MaxLength(14)
  bic!: string;

  @ApiProperty({
    example: 'up_9f2a0c1d2e3f4a5b6c7d8e9f',
    description: 'From `POST /me/bank-account/upload-url`, once the file was `PUT`.',
  })
  @IsString()
  @Matches(/^up_[0-9a-f]{24}$/, { message: 'uploadId is not one this API handed out.' })
  uploadId!: string;

  @ApiPropertyOptional({ example: 'rib-atelier-nadia.pdf', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;
}

export class DecideBankAccountDto {
  @ApiProperty({ enum: ['verify', 'reject'] })
  @IsIn(['verify', 'reject'])
  decision!: 'verify' | 'reject';

  @ApiPropertyOptional({
    example: 'Le titulaire du RIB n’est pas votre entreprise.',
    description: 'Required to reject. Shown to the batch cooker as written.',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
