import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, Matches, MaxLength, Min } from 'class-validator';

/** Shape only: number charset, dates and the session day are `session-invoice.rules.ts` (422). */
export class SessionInvoiceUploadUrlDto {
  @ApiProperty({ example: 'application/pdf', description: 'PDF only.' })
  @IsString()
  @MaxLength(120)
  contentType!: string;

  @ApiProperty({ example: 184320, description: 'Bytes, 10 MB at most.' })
  @IsInt()
  @Min(1)
  sizeBytes!: number;
}

export class SaveSessionInvoiceDto {
  @ApiProperty({
    example: 'up_0123456789abcdef01234567',
    description: 'The `uploadId` the upload-url call returned, once the PUT succeeded.',
  })
  @Matches(/^up_[0-9a-f]{24}$/)
  uploadId!: string;

  @ApiProperty({
    example: 'FA-2026-0042',
    maxLength: 32,
    description: 'As printed on the PDF. Letters, digits and `. _ / -`; unique.',
  })
  @IsString()
  @MaxLength(32)
  invoiceNumber!: string;

  @ApiProperty({
    example: '2026-12-08',
    description:
      'As printed on the PDF: on or after the session day, never in the future.',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  invoiceDate!: string;
}
