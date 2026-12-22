import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { ClientInvitationsService } from './client-invitations.service';
import { CLIENT_OVERVIEW_EXAMPLE } from './client-overview.example';
import { ClientOverviewService } from './client-overview.service';
import { ClientInvitationDto, PreRegisterClientDto } from './dto/admin-user.dto';

const CLERK_DOWN = '`CLERK_NOT_CONFIGURED`: the server has no Clerk key.';

/** What the console does with a client's account: pre-register it, and read all of it. */
@ApiTags(TAGS.adminUsers)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin')
export class AdminClientAccountsController {
  constructor(
    private readonly invitations: ClientInvitationsService,
    private readonly overview: ClientOverviewService,
  ) {}

  @Post('users')
  @ApiOperation({
    summary: 'Pre-register a client',
    description:
      'Creates a **client** account without a password and emails its single-use ' +
      'sign-in link, valid 7 days, to that address only: the link is not in the answer. ' +
      'The person then fills in their own profile, address and allergies.\n\n' +
      'The body takes no role. A batch cooker is pre-registered with ' +
      '`POST /admin/chef-applications`; an admin is created in the database. No route ' +
      'changes the role of an account.\n\n' +
      '`delivered: false` means the account exists but the email did not leave: use ' +
      '`POST /admin/users/{id}/sign-in-link`.',
  })
  @ApiCreatedResponse({ type: ClientInvitationDto })
  @ApiConflictResponse({
    description: '`EMAIL_ALREADY_USED`: this address has an account.',
  })
  @ApiUnprocessableEntityResponse({
    description: '`VALIDATION_FAILED`: Clerk refused the address.',
  })
  @ApiServiceUnavailableResponse({ description: CLERK_DOWN })
  @ApiAdminAuthResponses()
  preRegister(
    @Body() body: PreRegisterClientDto,
    @CurrentClerkUser() user: ClerkUser,
  ): Promise<ClientInvitationDto> {
    return this.invitations.preRegister(user.userId, body);
  }

  @Post('users/:id/sign-in-link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Email a client a new sign-in link',
    description:
      "For a client whose link expired or never arrived. It goes to the account's own " +
      'address and is not in the answer. Audited. For a batch cooker: ' +
      '`POST /admin/chef-users/{id}/resend-invitation`.',
  })
  @ApiParam({ name: 'id', description: 'The account id (`users.id`).' })
  @ApiOkResponse({ type: ClientInvitationDto })
  @ApiNotFoundResponse({ description: '`USER_NOT_FOUND`: no such account, or archived.' })
  @ApiConflictResponse({ description: '`NOT_A_CLIENT`.' })
  @ApiServiceUnavailableResponse({ description: CLERK_DOWN })
  @ApiAdminAuthResponses()
  resend(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentClerkUser() user: ClerkUser,
  ): Promise<ClientInvitationDto> {
    return this.invitations.resend(user.userId, id);
  }

  @Get('clients/:id/overview')
  @ApiOperation({
    summary: 'Everything the console knows about a client',
    description:
      'What waits for the team (`todo`, oldest first), payments with their invoice, ' +
      'message threads, contact-form messages, custom requests, reports and reviews, ' +
      'newest first, 200 of each at most, and where the client stands with URSSAF.\n\n' +
      'Only facts to list: no message content, no URSSAF dossier field, no allergy. ' +
      'Those open from their own routes, which are audited. Bookings are read with ' +
      '`GET /admin/bookings?clientId=`.\n\n' +
      '`{id}` is the client profile id or the account id. An amount with ' +
      '`vatRateBps: null` carries no VAT of ours: groceries advanced for the client.',
  })
  @ApiParam({ name: 'id', description: 'The client profile id, or the account id.' })
  @ApiOkResponse({ example: CLIENT_OVERVIEW_EXAMPLE })
  @ApiNotFoundResponse({ description: '`CLIENT_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  read(@Param('id', ParseUUIDPipe) id: string) {
    return this.overview.read(id);
  }
}
