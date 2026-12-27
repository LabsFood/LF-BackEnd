import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { UserRole } from '../../../generated/prisma/client';

export const ADMIN_USER_SORTS = ['name', 'email', 'role', 'createdAt'] as const;
export type AdminUserSort = (typeof ADMIN_USER_SORTS)[number];

/** Query string for `GET /admin/users`: search, role and order, plus pagination. */
export class ListAdminUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 80,
    description:
      'Only accounts whose name or email holds every word of this. Case is ignored.',
    example: 'marie dupont',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({ enum: UserRole, description: 'Only accounts with this role.' })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({
    enum: ADMIN_USER_SORTS,
    description: 'Newest first when left out.',
    example: 'name',
  })
  @IsOptional()
  @IsIn(ADMIN_USER_SORTS)
  sort?: AdminUserSort;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}
