import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsBoolean, IsISO8601, IsOptional } from 'class-validator';

import { UrssafDossierDto } from './urssaf-dossier.dto';

/** The form as corrected, without the bank account: sending one is a `400`. */
export class CorrectUrssafDossierDto extends OmitType(UrssafDossierDto, [
  'iban',
  'bic',
  'accountHolder',
] as const) {
  @ApiPropertyOptional({
    description:
      'The client agreed to the change. Required beyond punctuation, spaces and the ' +
      'order of the address lines. Kept in the audit log.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  clientAgreed?: boolean;

  @ApiProperty({
    description:
      '`updatedAt` of the dossier read: a change made since is not overwritten.',
    example: '2026-12-26T10:00:00.000Z',
  })
  @IsISO8601()
  basedOn!: string;
}
