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
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import {
  SaveSessionInvoiceDto,
  SessionInvoiceUploadUrlDto,
} from '../payments/dto/session-invoice.dto';
import { sendPdf } from './chef-statements.controller';
import { SubscriptionInvoicesQueryDto } from './dto/chef-subscriptions.dto';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

const CHARGE_ID = '5f0f7c1e-6f0a-4a0e-9d3b-2f1f5a3c9b10';
const STORAGE_DOWN = '`DOCUMENT_STORAGE_UNAVAILABLE`: storage refused the file. Retry.';
const REFUSED =
  '`INVOICING_NOT_UPLOAD`: this server generates the invoices (`INVOICING_MODE=generated`). ' +
  '`INVOICE_ALREADY_ISSUED`: the platform issued this one.';
const NOT_FOUND = '`SUBSCRIPTION_CHARGE_NOT_FOUND`: not a paid subscription payment.';

const requestId = (req: { id?: unknown }) =>
  typeof req.id === 'string' ? req.id : undefined;

/** The invoices of the batch cookers' subscriptions, one per payment. */
@ApiTags('Chef subscription')
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/subscription-invoices')
export class AdminSubscriptionInvoicesController {
  constructor(private readonly invoices: SubscriptionInvoicesService) {}

  @Get()
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: subscription payments of a month, with their invoice',
    description:
      '`months` lists every month with a payment and how many invoices it misses; ' +
      '`missing` is their total.',
  })
  @ApiOkResponse({
    example: {
      invoicingMode: 'upload',
      month: '2026-12',
      months: [{ month: '2026-12', missing: 1 }],
      missing: 1,
      items: [
        {
          id: CHARGE_ID,
          chefProfileId: 'c0000000-0000-4000-8000-000000000001',
          chefName: 'Camille Roussel',
          tierLabel: 'Atelier',
          plan: 'committed',
          paidAt: '2026-12-05T19:00:00.000Z',
          periodStart: '2026-12-05T19:00:00.000Z',
          amountHtCents: 2499,
          amountVatCents: 500,
          vatRateBps: 2000,
          amountTtcCents: 2999,
          invoice: {
            invoiceNumber: 'FA-2026-0107',
            invoiceDate: '2026-12-05',
            uploaded: true,
          },
        },
      ],
    },
  })
  list(@Query() query: SubscriptionInvoicesQueryDto) {
    return this.invoices.list(query.month);
  }

  @Post(':id/upload-url')
  @HttpCode(HttpStatus.OK)
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: get a signed link to upload a subscription invoice',
    description:
      'Step 1 of 2. PUT the PDF to `url` with the given headers (link valid 2 hours), ' +
      'then save it with `PUT /admin/subscription-invoices/{id}` and the `uploadId`.',
  })
  @ApiOkResponse({
    example: {
      uploadId: 'up_0123456789abcdef01234567',
      method: 'PUT',
      url: 'https://<project>.supabase.co/storage/v1/object/upload/sign/…',
      headers: { 'Content-Type': 'application/pdf' },
      expiresAt: '2026-12-22T12:00:00.000Z',
    },
  })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({ description: REFUSED })
  @ApiUnprocessableEntityResponse({
    description: '`UNSUPPORTED_MEDIA_TYPE` (PDF only), `FILE_TOO_LARGE` (10 MB at most).',
  })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  uploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SessionInvoiceUploadUrlDto,
  ) {
    return this.invoices.uploadUrl(id, payload.contentType, payload.sizeBytes);
  }

  @Put(':id')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Admin: record or replace a subscription invoice',
    description:
      'Step 2 of 2. Checks the PDF landed, records its number and date (from the first ' +
      'day of the month paid to today) and tells the batch cooker the first time. A ' +
      'replaced invoice stays in the audit (`subscription_invoice.replaced`).',
  })
  @ApiOkResponse({
    example: {
      id: CHARGE_ID,
      invoiceNumber: 'FA-2026-0107',
      invoiceDate: '2026-12-05',
      replaced: false,
    },
  })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({
    description: `${REFUSED} \`INVOICE_NUMBER_TAKEN\`: another invoice carries this number.`,
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`SUBSCRIPTION_INVOICE_INVALID` with `errors[{field, code}]` (`REQUIRED`, ' +
      '`TOO_LONG`, `INVALID_CHARACTERS`, `RESERVED` for `LF-ABO-…`, `INVALID_DATE`, ' +
      '`IN_THE_FUTURE`, `BEFORE_SERVICE`). `UPLOAD_NOT_CONFIRMED`: no file under this ' +
      '`uploadId`. `UNSUPPORTED_MEDIA_TYPE` / `FILE_TOO_LARGE`.',
  })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  save(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SaveSessionInvoiceDto,
    @Req() req: { id?: unknown },
  ) {
    return this.invoices.save(user.userId, id, payload, requestId(req));
  }

  @Get(':id/pdf')
  @ApiAdminAuthResponses()
  @ApiOperation({ summary: 'Admin: a subscription invoice, uploaded or generated' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse({ description: '`INVOICE_NOT_FOUND`.' })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  async pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return sendPdf(reply, await this.invoices.pdf(id));
  }
}
