import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsString, MaxLength, ValidateIf } from 'class-validator';

export class TasteConsentDto {
  @ApiProperty({
    description:
      '« Utiliser mes avis et mes messages ». `false` erases at once what came from them.',
  })
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({
    description: 'Required to turn it on: the version of the text the client accepted.',
    example: '2026-12-23',
  })
  @ValidateIf((body: TasteConsentDto) => body.enabled)
  @IsString()
  @MaxLength(32)
  consentVersion?: string;
}
