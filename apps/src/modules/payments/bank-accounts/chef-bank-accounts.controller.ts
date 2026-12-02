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
  ApiBadRequestResponse,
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

import { AdminGuard } from '../../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../../auth/current-clerk-user.decorator';
import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../../common/swagger/auth-responses';
import { TAGS } from '../../../common/swagger/tags';
import {
  BankAccountUploadUrlDto,
  DecideBankAccountDto,
  SaveBankAccountDto,
} from './bank-account.dto';
import { ChefBankAccountsService } from './chef-bank-accounts.service';

const CHEF_ID = '0e6f7a52-3d0b-4c1e-9a55-2b7c9d1e4f60';
const NOT_A_CHEF = 'No batch cooker profile for this account.';

const requestId = (req: { id?: unknown }) =>
  typeof req.id === 'string' ? req.id : undefined;

const VIEW_EXAMPLE = {
  status: 'pending',
  holderName: 'Atelier Nadia Batch SAS',
  ibanCountry: 'FR',
  ibanLast4: '0189',
  bic: 'AGRIFRPPXXX',
  document: {
    fileName: 'rib-atelier-nadia.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 184320,
  },
  submittedAt: '2026-12-02T09:40:00.000Z',
  rejectionReason: null,
};

const PURPOSE =
  'The RIB of the batch cooker’s business: where Lab’s Food sends a bank transfer ' +
  'when the money does not go through Stripe (CESU, immediate advance, or a Stripe ' +
  'account that cannot be opened). The IBAN is sealed and only ever shown as its ' +
  'last four, except to an admin who reveals it to make the transfer (audited).';

/** The batch cooker's own RIB, « Rémunération » page. */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/bank-account')
export class ChefBankAccountController {
  constructor(private readonly accounts: ChefBankAccountsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'My RIB',
    description:
      PURPOSE +
      '\n\n`status`: `missing` (none yet), `pending` (checked by the team before any ' +
      'transfer), `verified`, `rejected` (`rejectionReason` says why).',
  })
  @ApiOkResponse({ description: 'The RIB on file.', example: VIEW_EXAMPLE })
  @ApiNotFoundResponse({ description: NOT_A_CHEF })
  @ApiClerkAuthResponses()
  mine(@CurrentClerkUser() user: ClerkUser) {
    return this.accounts.mine(user.userId);
  }

  @Post('upload-url')
  @ApiOperation({
    summary: 'Deposit a RIB, step 1 of 3: get an upload link for the document',
    description:
      '1. This call. 2. `PUT` the file to `url` with `headers`. 3. `PUT /me/bank-account` ' +
      'with the `uploadId` and the account. PDF, JPEG, PNG or WebP, 10 MB at most.',
  })
  @ApiCreatedResponse({ description: 'Where to send the file.' })
  @ApiUnprocessableEntityResponse({
    description: '`UNSUPPORTED_MEDIA_TYPE` or `FILE_TOO_LARGE`.',
  })
  @ApiNotFoundResponse({ description: NOT_A_CHEF })
  @ApiClerkAuthResponses()
  uploadUrl(@CurrentClerkUser() user: ClerkUser, @Body() body: BankAccountUploadUrlDto) {
    return this.accounts.uploadUrl(user.userId, body.mimeType, body.sizeBytes);
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Deposit a RIB, step 3 of 3: record it, or replace the one on file',
    description:
      'Always with a new document. The RIB goes back to `pending`: a new account is ' +
      'checked by the team before any transfer, and the batch cooker is told by e-mail ' +
      'that it changed.',
  })
  @ApiOkResponse({ description: 'The RIB, as `GET` shows it.', example: VIEW_EXAMPLE })
  @ApiUnprocessableEntityResponse({
    description:
      '`BANK_ACCOUNT_INVALID`: `errors[]` names each field (`INVALID_IBAN`, ' +
      '`IBAN_OUTSIDE_SEPA`, `INVALID_BIC`, `REQUIRED`).',
  })
  @ApiConflictResponse({
    description: '`UPLOAD_NOT_CONFIRMED`: no file arrived for this `uploadId`.',
  })
  @ApiServiceUnavailableResponse({
    description: '`BANK_ACCOUNT_UNAVAILABLE`: it cannot be stored right now.',
  })
  @ApiNotFoundResponse({ description: NOT_A_CHEF })
  @ApiClerkAuthResponses()
  save(
    @CurrentClerkUser() user: ClerkUser,
    @Body() body: SaveBankAccountDto,
    @Req() req: { id?: unknown },
  ) {
    return this.accounts.save(user.userId, body, requestId(req));
  }

  @Get('document-url')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Open my RIB document',
    description: 'A private link valid 5 minutes.',
  })
  @ApiOkResponse({ description: 'The link.' })
  @ApiNotFoundResponse({ description: `${NOT_A_CHEF} Or \`BANK_ACCOUNT_MISSING\`.` })
  @ApiClerkAuthResponses()
  documentUrl(@CurrentClerkUser() user: ClerkUser, @Req() req: { id?: unknown }) {
    return this.accounts.ownDocumentUrl(user.userId, requestId(req));
  }
}

/** The console checks the RIB and reads it to make a transfer (« Versements »). */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/chefs')
export class AdminChefBankAccountController {
  constructor(private readonly accounts: ChefBankAccountsService) {}

  @Get(':id/bank-account')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'A batch cooker’s RIB, with the automatic checks',
    description:
      PURPOSE +
      '\n\n`checks`: the IBAN key (always valid on file), the BIC country against the ' +
      'IBAN, the holder against the legal name or the person’s name (`match`, ' +
      '`mismatch`, `unknown` without a legal name), and whether it is the account of ' +
      'the direct-debit mandate (`null` without one). The IBAN stays masked here.',
  })
  @ApiParam({ name: 'id', description: 'The chef profile id.', example: CHEF_ID })
  @ApiOkResponse({
    description: 'The RIB and its checks.',
    example: {
      ...VIEW_EXAMPLE,
      decidedAt: null,
      checks: {
        ibanChecksum: true,
        bicMatchesCountry: true,
        holder: 'match',
        legalName: 'Atelier Nadia Batch SAS',
        sameAsMandate: false,
        mandateIbanLast4: '3000',
      },
    },
  })
  @ApiNotFoundResponse({ description: 'No batch cooker with this id.' })
  @ApiAdminAuthResponses()
  view(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.adminView(id);
  }

  @Get(':id/bank-account/reveal')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Reveal the whole IBAN, to make the transfer',
    description: 'Every call is audited (`bank_account.revealed`).',
  })
  @ApiParam({ name: 'id', description: 'The chef profile id.', example: CHEF_ID })
  @ApiOkResponse({
    description: 'The account.',
    example: {
      holderName: 'Atelier Nadia Batch SAS',
      iban: 'FR7630006000011234567890189',
      bic: 'AGRIFRPPXXX',
      status: 'verified',
    },
  })
  @ApiNotFoundResponse({ description: '`BANK_ACCOUNT_MISSING`.' })
  @ApiServiceUnavailableResponse({ description: '`BANK_ACCOUNT_UNAVAILABLE`.' })
  @ApiAdminAuthResponses()
  reveal(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { id?: unknown },
  ) {
    return this.accounts.reveal(user.userId, id, requestId(req));
  }

  @Get(':id/bank-account/document-url')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Open the RIB document',
    description:
      'A private link valid 5 minutes. Audited (`bank_account.document_read`).',
  })
  @ApiParam({ name: 'id', description: 'The chef profile id.', example: CHEF_ID })
  @ApiOkResponse({ description: 'The link.' })
  @ApiNotFoundResponse({ description: '`BANK_ACCOUNT_MISSING`.' })
  @ApiAdminAuthResponses()
  documentUrl(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { id?: unknown },
  ) {
    return this.accounts.adminDocumentUrl(user.userId, id, requestId(req));
  }

  @Post(':id/bank-account/decision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify or refuse the RIB',
    description:
      '`verify` after comparing the document with the IBAN typed and the holder with ' +
      'the business. `reject` needs a `reason`, e-mailed to the batch cooker as written.',
  })
  @ApiParam({ name: 'id', description: 'The chef profile id.', example: CHEF_ID })
  @ApiOkResponse({ description: 'The RIB and its checks, as `GET` shows them.' })
  @ApiBadRequestResponse({ description: '`REASON_REQUIRED`: a refusal without reason.' })
  @ApiNotFoundResponse({ description: '`BANK_ACCOUNT_MISSING`.' })
  @ApiAdminAuthResponses()
  decide(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideBankAccountDto,
    @Req() req: { id?: unknown },
  ) {
    return this.accounts.decide(
      user.userId,
      id,
      body.decision,
      body.reason,
      requestId(req),
    );
  }
}
