import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { UsersService } from '../users/users.service';
import { BlockAccountDto, SetAttackModeDto } from './dto/protection.dto';
import { ProtectionService } from './protection.service';

const OVERVIEW_EXAMPLE = {
  attackMode: {
    active: true,
    since: '2026-12-28T09:12:00.000Z',
    until: '2026-12-29T09:12:00.000Z',
    by: 'Marie Dupont',
  },
  lastHour: {
    counts: { refused: 412, signUps: 3, applications: 0, contacts: 1 },
    thresholds: { refused: 300, signUps: 20, applications: 10, contacts: 20 },
  },
  heldApplications: 2,
  blockedAccounts: 1,
};

@ApiTags(TAGS.adminProtection)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin')
export class ProtectionController {
  constructor(
    private readonly protection: ProtectionService,
    private readonly users: UsersService,
  ) {}

  private async adminId(user: ClerkUser): Promise<string> {
    const admin =
      (await this.users.findByClerkId(user.userId)) ??
      (await this.users.ensurePersistedFromClerk(user.userId));
    return admin.id;
  }

  @Get('protection')
  @ApiOperation({
    summary: 'Is the API under attack?',
    description:
      'Attack mode, what happened in the last hour next to the level that e-mails the ' +
      'team, the candidatures kept aside and the blocked accounts. `refused` starts ' +
      'again from 0 when the hour strikes.',
  })
  @ApiOkResponse({ example: OVERVIEW_EXAMPLE })
  @ApiAdminAuthResponses()
  overview() {
    return this.protection.overview();
  }

  @Put('protection/attack-mode')
  @ApiOperation({
    summary: 'Turn attack mode on or off',
    description:
      'While it is on: a candidature is kept aside (no account, no e-mail) until an ' +
      'admin opens it; contact messages reach the inbox without an e-mail to the team; ' +
      'Artemis answers no account under 7 days old, and those accounts may make five ' +
      'times fewer requests a minute. Everyone else notices nothing. It takes at most ' +
      '30 seconds to apply everywhere, and ends by itself after 24 hours. Audited, and ' +
      'the team is e-mailed.',
  })
  @ApiOkResponse({ example: OVERVIEW_EXAMPLE })
  @ApiAdminAuthResponses()
  async setAttackMode(
    @Body() body: SetAttackModeDto,
    @CurrentClerkUser() user: ClerkUser,
  ) {
    return this.protection.setAttackMode(body.active, await this.adminId(user));
  }

  @Get('blocked-accounts')
  @ApiOperation({
    summary: 'List the blocked accounts',
    description:
      'The latest first, with the reason written for the team. `chefProfileId` is null ' +
      'for a client.',
  })
  @ApiOkResponse({
    example: {
      data: [
        {
          id: '7f1c0a52-3d0e-4d3b-9a3e-0f6f0b1f2c11',
          fullName: 'Alex Test',
          email: 'alex@exemple.fr',
          role: 'client',
          blockedAt: '2026-12-28T09:12:00.000Z',
          blockedReason: 'Comptes créés en série.',
          chefProfileId: null,
        },
      ],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    },
  })
  @ApiAdminAuthResponses()
  blocked(@Query() query: PaginationQueryDto) {
    return this.protection.blocked(query);
  }

  @Post('users/:id/block')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Block an account',
    description:
      'Every request of this account is then refused (`403 ACCOUNT_BLOCKED`), within 30 ' +
      'seconds. Nothing is deleted, and its address cannot open another account. A batch ' +
      'cooker’s showcase goes offline. No prestation is cancelled: `upcomingBookings` ' +
      'says how many need a decision. Calling it again changes the reason. Audited.',
  })
  @ApiParam({ name: 'id', description: 'The account id (`users.id`).' })
  @ApiOkResponse({
    example: { blockedAt: '2026-12-28T09:12:00.000Z', upcomingBookings: 1 },
  })
  @ApiNotFoundResponse({ description: '`USER_NOT_FOUND`: no such account, or deleted.' })
  @ApiConflictResponse({ description: '`CANNOT_BLOCK_ADMIN`.' })
  @ApiAdminAuthResponses()
  async block(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BlockAccountDto,
    @CurrentClerkUser() user: ClerkUser,
  ) {
    return this.protection.block(id, body.reason, await this.adminId(user));
  }

  @Post('users/:id/unblock')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Unblock an account',
    description:
      'The person gets their space back within 30 seconds. A batch cooker’s showcase ' +
      'stays offline until `PATCH /admin/chefs/{id}/verification`. Audited.',
  })
  @ApiParam({ name: 'id', description: 'The account id (`users.id`).' })
  @ApiOkResponse({ example: { blockedAt: null } })
  @ApiNotFoundResponse({ description: '`USER_NOT_FOUND`: no such account, or deleted.' })
  @ApiAdminAuthResponses()
  async unblock(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentClerkUser() user: ClerkUser,
  ) {
    return this.protection.unblock(id, await this.adminId(user));
  }
}
