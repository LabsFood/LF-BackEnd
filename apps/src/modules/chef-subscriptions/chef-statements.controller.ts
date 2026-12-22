import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { MONTH } from './dto/chef-subscriptions.dto';
import { MonthlyStatementsService } from './monthly-statements.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

const PDF = {
  content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
} as const;

export function sendPdf(reply: FastifyReply, file: { pdf: Buffer; fileName: string }) {
  reply
    .header('Content-Type', 'application/pdf')
    .header('Content-Disposition', `inline; filename="${file.fileName}"`)
    .header('Cache-Control', 'private, no-store');
  return new StreamableFile(file.pdf);
}

/** What a batch cooker keeps each month: the statement, and the subscription's invoice. */
@ApiTags('Chef subscription')
@ApiBearerAuth()
@Controller('me/chef')
@UseGuards(ClerkAuthGuard)
export class ChefStatementsController {
  constructor(
    private readonly statements: MonthlyStatementsService,
    private readonly invoices: SubscriptionInvoicesService,
  ) {}

  @Get('statements')
  @ApiClerkAuthResponses()
  @ApiOperation({
    summary: 'My months: commissions kept, subscription, and what I can download',
    description:
      'Newest first, months with a payout or a subscription payment only. The running ' +
      'month is there with `statementReady: false`: its statement comes at the start of ' +
      'the next one. `invoiceNumber: null`: the invoice is still to come.',
  })
  @ApiOkResponse({
    example: [
      {
        month: '2026-12',
        statementReady: true,
        sessionsCount: 4,
        commissionCents: 20000,
        netCents: 80000,
        subscription: [
          {
            id: '5f0f7c1e-6f0a-4a0e-9d3b-2f1f5a3c9b10',
            paidAt: '2026-12-05T19:00:00.000Z',
            tierLabel: 'Atelier',
            plan: 'committed',
            amountHtCents: 2499,
            amountVatCents: 500,
            vatRateBps: 2000,
            amountTtcCents: 2999,
            invoiceNumber: 'FA-2026-0107',
          },
        ],
      },
    ],
  })
  @ApiNotFoundResponse({ description: '`CHEF_PROFILE_NOT_FOUND`.' })
  mine(@CurrentClerkUser() user: ClerkUser) {
    return this.statements.mine(user.userId);
  }

  @Get('statements/:month/pdf')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'The statement of a month (`YYYY-MM`), as a PDF' })
  @ApiProduces('application/pdf')
  @ApiOkResponse(PDF)
  @ApiNotFoundResponse({
    description: '`CHEF_PROFILE_NOT_FOUND`, `STATEMENT_NOT_FOUND`.',
  })
  async statementPdf(
    @CurrentClerkUser() user: ClerkUser,
    @Param('month') month: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!MONTH.test(month)) {
      throw new BadRequestException({ code: 'INVALID_MONTH', message: 'YYYY-MM.' });
    }
    return sendPdf(reply, await this.statements.pdf(user.userId, month));
  }

  @Get('subscription/invoices/:id/pdf')
  @ApiClerkAuthResponses()
  @ApiOperation({ summary: 'The invoice of one of my subscription payments, as a PDF' })
  @ApiProduces('application/pdf')
  @ApiOkResponse(PDF)
  @ApiNotFoundResponse({ description: '`CHEF_PROFILE_NOT_FOUND`, `INVOICE_NOT_FOUND`.' })
  @ApiServiceUnavailableResponse({ description: '`DOCUMENT_STORAGE_UNAVAILABLE`.' })
  async invoicePdf(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return sendPdf(reply, await this.invoices.minePdf(user.userId, id));
  }
}
