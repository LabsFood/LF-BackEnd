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
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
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
import {
  SaveSessionInvoiceDto,
  SessionInvoiceUploadUrlDto,
} from './dto/session-invoice.dto';
import { SessionInvoicesService } from './session-invoices.service';

const BOOKING_ID = 'b0e1c2d3-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const STORAGE_DOWN = '`DOCUMENT_STORAGE_UNAVAILABLE`: storage refused the file. Retry.';
const NOT_UPLOAD =
  '`INVOICING_NOT_UPLOAD`: this server generates the invoices (`INVOICING_MODE=generated`).';

const requestId = (req: { id?: unknown }) =>
  typeof req.id === 'string' ? req.id : undefined;

/**
 * The session invoices admins upload while the platform does not invoice itself
 * (`INVOICING_MODE=upload`): one PDF per booking, whatever paid it. The client finds it
 * in `GET /me/payment-invoices`; an immediate-advance request held for it goes to URSSAF.
 */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin')
export class AdminSessionInvoicesController {
  constructor(private readonly invoices: SessionInvoicesService) {}

  @Post('bookings/:id/session-invoice/upload-url')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin: get a signed link to upload a session invoice',
    description:
      'Step 1 of 2. PUT the PDF to `url` with the given headers (link valid 2 hours), ' +
      'then save it with `PUT /admin/bookings/{id}/session-invoice` and the `uploadId`.',
  })
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOkResponse({
    example: {
      uploadId: 'up_0123456789abcdef01234567',
      method: 'PUT',
      url: 'https://<project>.supabase.co/storage/v1/object/upload/sign/…',
      headers: { 'Content-Type': 'application/pdf' },
      expiresAt: '2026-12-08T12:00:00.000Z',
    },
  })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiConflictResponse({ description: NOT_UPLOAD })
  @ApiUnprocessableEntityResponse({
    description: '`UNSUPPORTED_MEDIA_TYPE` (PDF only), `FILE_TOO_LARGE` (10 MB at most).',
  })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  @ApiAdminAuthResponses()
  uploadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SessionInvoiceUploadUrlDto,
  ) {
    return this.invoices.uploadUrl(id, payload.contentType, payload.sizeBytes);
  }

  @Put('bookings/:id/session-invoice')
  @ApiOperation({
    summary: 'Admin: record or replace the session invoice',
    description:
      'Step 2 of 2. Checks the PDF landed, records its number and date (the amount is ' +
      'the booking total), emails the client and sends any immediate-advance request ' +
      'that waited for it to URSSAF. Replacing is allowed until URSSAF received the ' +
      'invoice; the former number, date and file stay in the audit ' +
      '(`session_invoice.uploaded` / `session_invoice.replaced`).',
  })
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOkResponse({
    example: {
      bookingId: BOOKING_ID,
      invoiceNumber: 'FA-2026-0042',
      invoiceDate: '2026-12-08',
      amountTtcCents: 18000,
      uploadedAt: '2026-12-08T10:00:00.000Z',
      replaced: false,
    },
  })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiConflictResponse({
    description:
      `${NOT_UPLOAD} \`SESSION_INVOICE_LOCKED\`: URSSAF received this invoice. ` +
      '`INVOICE_NUMBER_TAKEN`: another invoice carries this number.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`SESSION_INVOICE_INVALID` with `errors[{field, code}]` (`REQUIRED`, `TOO_LONG`, ' +
      '`INVALID_CHARACTERS`, `INVALID_DATE`, `IN_THE_FUTURE`, `BEFORE_SERVICE`). ' +
      '`UPLOAD_NOT_CONFIRMED`: no file under this `uploadId`. ' +
      '`UNSUPPORTED_MEDIA_TYPE` / `FILE_TOO_LARGE`.',
  })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  @ApiAdminAuthResponses()
  save(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SaveSessionInvoiceDto,
    @Req() req: { id?: unknown },
  ) {
    return this.invoices.save(user.userId, id, payload, requestId(req));
  }

  @Get('bookings/:id/session-invoice')
  @ApiOperation({
    summary: 'Admin: the session invoice on file',
    description:
      '`invoicingMode` says whether this server takes uploads (`upload`) or generates ' +
      'the invoices (`generated`). `invoice` is null until one is uploaded; `locked` ' +
      'once URSSAF received it in a payment request (it can no longer be replaced).',
  })
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOkResponse({
    example: {
      invoicingMode: 'upload',
      invoice: {
        invoiceNumber: 'FA-2026-0042',
        invoiceDate: '2026-12-08',
        amountTtcCents: 18000,
        uploadedAt: '2026-12-08T10:00:00.000Z',
        locked: false,
      },
    },
  })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  current(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.current(id);
  }

  @Get('bookings/:id/session-invoice/download-url')
  @ApiOperation({
    summary: 'Admin: get a download link for the session invoice',
    description: 'A signed link valid 5 minutes, named `facture-<number>.pdf`.',
  })
  @ApiParam({ name: 'id', description: 'The booking id.', example: BOOKING_ID })
  @ApiOkResponse({
    example: { url: 'https://…', expiresAt: '2026-12-08T10:05:00.000Z' },
  })
  @ApiNotFoundResponse({ description: '`SESSION_INVOICE_NOT_FOUND`.' })
  @ApiServiceUnavailableResponse({ description: STORAGE_DOWN })
  @ApiAdminAuthResponses()
  downloadUrl(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.adminDownloadUrl(id);
  }

  @Get('session-invoices/missing')
  @ApiOperation({
    summary: 'Admin: sessions still waiting for their invoice',
    description:
      'Bookings paid (or held at URSSAF) with no uploaded invoice, oldest session ' +
      'first, 200 at most. `urssafWaiting`: an immediate-advance request goes to URSSAF ' +
      'only once the invoice is uploaded.',
  })
  @ApiOkResponse({
    example: [
      {
        bookingId: BOOKING_ID,
        reference: 'LF-2026-0042',
        startsAt: '2026-12-07T18:00:00.000Z',
        amountTtcCents: 18000,
        clientName: 'Marie Dupont',
        chefName: 'Atelier Nadia',
        methods: ['avance_immediate'],
        urssafWaiting: true,
      },
    ],
  })
  @ApiAdminAuthResponses()
  missing() {
    return this.invoices.missing();
  }
}
