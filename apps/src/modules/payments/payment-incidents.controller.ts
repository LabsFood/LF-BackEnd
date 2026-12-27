import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  HttpCode,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiAdminAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import {
  NameFaultDto,
  PaymentIncidentsQueryDto,
  UpdatePaymentIncidentDto,
} from './dto/payment-incidents.dto';
import { PaymentIncidentsService } from './payment-incidents.service';

const EXAMPLE = {
  id: '5b0f8f6e-7f0d-4f0e-9c0e-0a4c5d0f9b11',
  kind: 'refund',
  amountCents: 5000,
  reason: null,
  status: 'closed',
  fault: null,
  faultDue: false,
  chefShareCents: 2727,
  recoveryStatus: 'pending',
  recoveryReference: null,
  creditNoteNumber: null,
  creditNoteDue: true,
  createdAt: '2026-12-27T15:04:00.000Z',
  chef: { id: '0e6f7a52-3d0b-4c1e-9a55-2b7c9d1e4f60', name: 'Camille' },
  subject: 'service',
  paymentMethod: 'cb',
  invoiceNumber: 'F-2026-0042',
  booking: {
    id: '7a1f8f6e-7f0d-4f0e-9c0e-0a4c5d0f9b22',
    reference: 'LF-1042',
    clientName: 'Claire D.',
  },
  vatRateBps: 1000,
  amountHtCents: 4545,
  amountVatCents: 455,
};

/** Refunds, URSSAF reversals and bank disputes, and what the team still has to do. */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/payment-incidents')
export class PaymentIncidentsController {
  constructor(private readonly incidents: PaymentIncidentsService) {}

  @Get()
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Money that went back after a payment',
    description:
      'Refunds, requests URSSAF took back and bank disputes. A refund takes the same ' +
      'share off the batch cooker’s net; `recoveryStatus: pending` is a share to take ' +
      'back by hand, `creditNoteDue` a credit note to issue, `faultDue` a lost dispute to ' +
      'attribute. Open: one of these, or a dispute the bank has not decided.',
  })
  @ApiOkResponse({ example: { openCount: 1, items: [EXAMPLE] } })
  list(@Query() query: PaymentIncidentsQueryDto) {
    return this.incidents.list(query.filter !== 'all');
  }

  @Patch(':id')
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Record the credit note, or the share taken back by hand',
    description: 'Audited as `payment.incident_updated`.',
  })
  @ApiOkResponse({ example: EXAMPLE })
  @ApiNotFoundResponse({ description: 'No incident with this id.' })
  @ApiConflictResponse({
    description: '`NOTHING_TO_RECOVER` or `NO_CREDIT_NOTE_EXPECTED`.',
  })
  update(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: UpdatePaymentIncidentDto,
  ) {
    return this.incidents.update(user.userId, id, payload);
  }

  @Post(':id/fault')
  @HttpCode(200)
  @ApiAdminAuthResponses()
  @ApiOperation({
    summary: 'Name who bears a lost bank dispute',
    description:
      'Said once. For `chef`, their share leaves the payout not paid yet, or the ' +
      'transfer is reversed; `recoveryStatus: pending` when neither is possible. ' +
      'Audited as `payment.dispute_fault_named`.',
  })
  @ApiOkResponse({ example: EXAMPLE })
  @ApiNotFoundResponse({ description: 'No incident with this id.' })
  @ApiConflictResponse({ description: '`NO_FAULT_TO_NAME`, `FAULT_ALREADY_NAMED`.' })
  nameFault(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: NameFaultDto,
  ) {
    return this.incidents.nameFault(user.userId, id, dto.fault);
  }
}
