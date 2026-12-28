import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { CorrectUrssafDossierDto } from './dto/urssaf-client-actions.dto';
import { UrssafClientActionsService } from './urssaf-client-actions.service';

/** The action of each row of the console's URSSAF page, tab Clients. */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/urssaf/clients/:userId')
export class AdminUrssafClientActionsController {
  constructor(private readonly actions: UrssafClientActionsService) {}

  @Get('check')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Would this client’s form pass at URSSAF?',
    description:
      '`problems` names each field to correct and why, never what it holds. ' +
      '`corrections`: the last five made by the team, with who, when, which fields and ' +
      'whether the client agreed.',
  })
  @ApiOkResponse({
    example: {
      filled: true,
      filledAt: '2026-12-26T10:00:00.000Z',
      ibanLast4: '0189',
      registered: false,
      problems: [{ field: 'email', code: 'INVALID_EMAIL' }],
      corrections: [
        {
          at: '2026-12-28T00:20:00.000Z',
          by: 'Julie Martin',
          fields: ['address.line1', 'address.line2'],
          clientAgreed: false,
        },
      ],
    },
  })
  @ApiNotFoundResponse({ description: '`CLIENT_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  check(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.actions.check(userId);
  }

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Register this client with URSSAF (method 010)',
    description:
      'URSSAF then emails the client, who accepts. Audited ' +
      '(`urssaf.registration_requested`).',
  })
  @ApiOkResponse({ example: { state: 'pending' } })
  @ApiConflictResponse({ description: '`URSSAF_API_OFF`.' })
  @ApiUnprocessableEntityResponse({
    description:
      '`URSSAF_DOSSIER_MISSING`, `URSSAF_DOSSIER_INVALID` (`errors[]`), ' +
      '`URSSAF_REGISTRATION_REFUSED` (`urssafMessage`).',
  })
  @ApiServiceUnavailableResponse({
    description: '`URSSAF_UNAVAILABLE`: kept, sent again every 30 minutes.',
  })
  @ApiAdminAuthResponses()
  register(
    @CurrentClerkUser() user: ClerkUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.actions.register(user.userId, userId);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Read this client’s status at URSSAF now (method 020)',
    description: 'Audited (`urssaf.client_refresh_requested`).',
  })
  @ApiOkResponse({ example: { state: 'active' } })
  @ApiConflictResponse({ description: '`URSSAF_API_OFF`, `URSSAF_NOT_REGISTERED`.' })
  @ApiServiceUnavailableResponse({ description: '`URSSAF_UNAVAILABLE`.' })
  @ApiAdminAuthResponses()
  refresh(
    @CurrentClerkUser() user: ClerkUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.actions.refresh(user.userId, userId);
  }

  @Post('ask')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remind the client of what waits for them',
    description:
      'By e-mail and in-app. `what`: `form` (not filled), `correction` (a field URSSAF ' +
      'would refuse) or `acceptance` (URSSAF’s e-mail not validated). The same reminder ' +
      'leaves once an hour at most. Audited (`urssaf.client_asked`).',
  })
  @ApiOkResponse({ example: { what: 'form', emailed: true } })
  @ApiConflictResponse({
    description: '`URSSAF_ALREADY_ASKED`, `URSSAF_NOTHING_TO_ASK`.',
  })
  @ApiAdminAuthResponses()
  ask(
    @CurrentClerkUser() user: ClerkUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.actions.ask(user.userId, userId);
  }

  @Put('dossier')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Correct the client’s form for them',
    description:
      'The whole form but the bank account, which only the client changes. Punctuation, ' +
      'spaces and the order of the address lines need nothing; any other change needs ' +
      '`clientAgreed: true`. The audit row (`urssaf.dossier_corrected`: who, which ' +
      'fields, the agreement) is written with the change, or neither is. The client is ' +
      'told. Refused once URSSAF has the form.',
  })
  @ApiOkResponse({ example: { fields: ['email'], formOnly: true } })
  @ApiConflictResponse({
    description: '`URSSAF_ALREADY_REGISTERED`, `URSSAF_DOSSIER_CHANGED`.',
  })
  @ApiNotFoundResponse({ description: '`URSSAF_DOSSIER_MISSING`, `CLIENT_NOT_FOUND`.' })
  @ApiUnprocessableEntityResponse({
    description:
      '`URSSAF_AGREEMENT_REQUIRED` (`fields`), `URSSAF_DOSSIER_INVALID` (`errors[]`).',
  })
  @ApiAdminAuthResponses()
  correct(
    @CurrentClerkUser() user: ClerkUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: CorrectUrssafDossierDto,
    @Req() req: { id?: unknown },
  ) {
    return this.actions.correct(
      user.userId,
      userId,
      body,
      typeof req.id === 'string' ? req.id : undefined,
    );
  }
}
