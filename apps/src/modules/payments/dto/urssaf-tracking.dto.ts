import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

import {
  URSSAF_CLIENT_STATES,
  URSSAF_REQUEST_STATES,
  type UrssafClientState,
  type UrssafRequestState,
} from '../domain/urssaf-tracking.rules';

class PagedQuery {
  @ApiPropertyOptional({ description: 'Page, from 1. 20 rows a page.', example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: 'Search text.', example: 'Marchand' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

export class UrssafClientsQueryDto extends PagedQuery {
  @ApiPropertyOptional({ enum: URSSAF_CLIENT_STATES })
  @IsOptional()
  @IsIn(URSSAF_CLIENT_STATES)
  state?: UrssafClientState;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: 'Also list the clients who have not filled the form (`form_missing`).',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  withMissing?: 'true' | 'false';
}

export class UrssafRequestsQueryDto extends PagedQuery {
  @ApiPropertyOptional({ enum: URSSAF_REQUEST_STATES })
  @IsOptional()
  @IsIn(URSSAF_REQUEST_STATES)
  state?: UrssafRequestState;
}

export class UrssafCallsQueryDto extends PagedQuery {
  @ApiPropertyOptional({ enum: ['ok', 'failed'] })
  @IsOptional()
  @IsIn(['ok', 'failed'])
  outcome?: 'ok' | 'failed';

  @ApiPropertyOptional({ enum: ['010', '020', '050', '070', 'token'] })
  @IsOptional()
  @IsIn(['010', '020', '050', '070', 'token'])
  operation?: string;

  @ApiPropertyOptional({ enum: ['24h', '7d', '30d'], default: '24h' })
  @IsOptional()
  @IsIn(['24h', '7d', '30d'])
  since?: string;
}
