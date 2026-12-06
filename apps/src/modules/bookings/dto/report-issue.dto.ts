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

/** What the team decided (console): the prestation took place, is cancelled, or nothing. */
export const ISSUE_RESOLUTIONS = ['completed', 'cancelled', 'dismissed'] as const;
export type IssueResolution = (typeof ISSUE_RESOLUTIONS)[number];

export class ResolveIssueDto {
  @ApiProperty({
    enum: ISSUE_RESOLUTIONS,
    example: 'completed',
    description:
      '`completed`: the prestation took place, it moves to `delivered`. `cancelled`: it ' +
      'is cancelled, both sides are alerted. `dismissed`: nothing changes on the ' +
      'prestation. Either way the report is closed.',
  })
  @IsIn(ISSUE_RESOLUTIONS)
  resolution!: IssueResolution;
}

export const ISSUE_LIST_STATES = ['open', 'resolved', 'all'] as const;

export class ListIssuesQueryDto {
  @ApiPropertyOptional({ enum: ISSUE_LIST_STATES, default: 'open' })
  @IsOptional()
  @IsIn(ISSUE_LIST_STATES)
  state?: (typeof ISSUE_LIST_STATES)[number];
}
