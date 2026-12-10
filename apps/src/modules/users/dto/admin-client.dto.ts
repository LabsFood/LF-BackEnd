import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { ClientProfileStatus } from '../../../generated/prisma/client';

/**
 * CRM statuses in the order a client moves through them. Set by admins only: no
 * code changes a status on its own.
 */
export const CLIENT_STATUSES = ['prospect', 'active', 'vip', 'inactive'] as const;
/**
 * What a client has done, computed from their bookings: never read from a field an
 * admin types. A session counts once it is paid (`confirmed` and every later step)
 * and not cancelled nor in dispute.
 */
export const CLIENT_ACTIVITIES = ['booked', 'never', 'dormant', 'archived'] as const;
export type ClientActivity = (typeof CLIENT_ACTIVITIES)[number];
/** How long without a session before a client counts as `dormant`. */
export const DORMANT_AFTER_DAYS = 90;
export const CLIENT_ACTIVITY_HELP =
  '`booked`: at least one session. `never`: no session yet. `dormant`: had sessions, ' +
  `none in the last ${DORMANT_AFTER_DAYS} days nor booked ahead. A session is a booking ` +
  'that was paid: `confirmed`, `shopping`, `cooking`, `delivered` or `completed`. ' +
  '`archived`: deleted accounts, kept read-only until the end of their legal retention ' +
  'period; the other filters, and no filter, leave them out.';

export const CLIENT_STATUS_HELP =
  '`prospect`: not a customer yet. `active`: a current client, the default. `vip`: a ' +
  'client to look after first. `inactive`: no longer orders. Admins set it by hand.';

/** Query string for `GET /admin/clients` — CRM status filter plus pagination. */
export class ListAdminClientsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: CLIENT_STATUSES,
    description: `Keep only clients with this status. ${CLIENT_STATUS_HELP}`,
    example: ClientProfileStatus.active,
  })
  @IsOptional()
  @IsEnum(ClientProfileStatus)
  status?: ClientProfileStatus;

  @ApiPropertyOptional({
    enum: CLIENT_ACTIVITIES,
    description: `Keep only clients in this situation. ${CLIENT_ACTIVITY_HELP}`,
    example: 'dormant',
  })
  @IsOptional()
  @IsIn(CLIENT_ACTIVITIES)
  activity?: ClientActivity;

  @ApiPropertyOptional({
    maxLength: 80,
    description: 'Only clients whose name or email contains this. Case is ignored.',
    example: 'dupont',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}
