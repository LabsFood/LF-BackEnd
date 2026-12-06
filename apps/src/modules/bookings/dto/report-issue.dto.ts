import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/**
 * Why a batch cooker reports a prestation to Lab's Food (MajorD 06/12), mostly once
 * its date has passed and the steps are closed: the team settles it in the console.
 */
export const ISSUE_REASONS = [
  'done_not_recorded',
  'client_absent',
  'chef_absent',
  'client_wants_cancel',
  'other',
] as const;
export type IssueReason = (typeof ISSUE_REASONS)[number];

/** How the team reads each reason in the batch cooker's support thread. */
export const ISSUE_REASON_LABELS: Record<IssueReason, string> = {
  done_not_recorded: 'Prestation faite, mais pas pointée',
  client_absent: 'Client absent',
  chef_absent: 'Je n’ai pas pu venir',
  client_wants_cancel: 'Le client veut annuler',
  other: 'Autre',
};

export class ReportIssueDto {
  @ApiProperty({ enum: ISSUE_REASONS, example: 'done_not_recorded' })
  @IsIn(ISSUE_REASONS)
  reason!: IssueReason;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'What happened, in the batch cooker’s words. Required for `other`.',
    example: 'J’ai bien cuisiné samedi, j’ai oublié de pointer mon arrivée.',
  })
  @ValidateIf((o: ReportIssueDto) => o.reason === 'other' || o.details !== undefined)
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  @IsOptional()
  details?: string;
}
