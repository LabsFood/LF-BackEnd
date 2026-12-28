import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
  UrssafCallsQueryDto,
  UrssafClientsQueryDto,
  UrssafRequestsQueryDto,
} from './dto/urssaf-tracking.dto';
import { UrssafTrackingService } from './urssaf-tracking.service';

const PAYMENT_ID = '5f0c2a4e-8d7b-4a63-9c1e-2b3d4e5f6a7b';
const USER_ID = '3b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a66';
const AMOUNT = { ttcCents: 18000, htCents: 16364, vatRateBps: 1000 };
const LAST_CALL = {
  at: '2026-12-16T14:00:41.000Z',
  operation: '070',
  httpStatus: 200,
  outcome: 'ok',
  errorCode: null,
  errorMessage: null,
  durationMs: 180,
};
const REQUEST = {
  paymentId: PAYMENT_ID,
  state: 'in_progress',
  gateway: 'sandbox',
  amount: AMOUNT,
  urssafReference: 'a3f9c2d1-0b7e-4c55-9e21-6f1a2b3c4d5e',
  invoiceNumber: 'LF-CUS26-00012',
  urssafStatus: {
    code: '20',
    label: 'En attente de validation',
    at: '2026-12-16T09:30:00Z',
  },
  sendAttempts: 2,
  lastDeferredAt: '2026-12-15T21:00:00.000Z',
  failureReason: null,
  createdAt: '2026-12-15T21:00:00.000Z',
  paidAt: null,
  booking: {
    id: '9a2ebc99-9c0b-4ef8-bb6d-6bb9bd380a55',
    reference: 'LF-SM-2026-0012',
    startsAt: '2026-12-14T09:00:00.000Z',
    clientId: USER_ID,
    clientName: 'Sophie Marchand',
    chefProfileId: '0e6f7a52-3d0b-4c1e-9a55-2b7c9d1e4f60',
    chefName: 'Camille Rousseau',
  },
  lastCall: LAST_CALL,
};
const CALL = {
  id: 'b3a1c2d4-77e0-4f1a-9c8b-0d1e2f3a4b5c',
  at: '2026-12-16T14:00:12.000Z',
  mode: 'sandbox',
  operation: '010',
  method: 'POST',
  path: '/particulier',
  httpStatus: 500,
  outcome: 'failed',
  errorCode: 'ERREUR_TECHNIQUE',
  errorMessage: 'Format de date invalide',
  durationMs: 640,
  attempts: 1,
  urssafRequestId: 'b3a1c2d4-1f2e-4d3c-8b7a-77e0aa18c401',
  correlationId: 'job-urssaf-links-refresh-a07c91d2',
  userId: USER_ID,
  paymentIds: [],
  user: { id: USER_ID, name: 'Julie Martin' },
  payments: [],
};

/**
 * The console's URSSAF page: clients and their registration, payment requests and
 * their history, every call to the API. Never a body nor a dossier field.
 */
@ApiTags(TAGS.payments)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, AdminGuard)
@Controller('admin/urssaf')
export class AdminUrssafTrackingController {
  constructor(private readonly tracking: UrssafTrackingService) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'URSSAF at a glance',
    description:
      'The gateway mode, the last and next run of the 30-minute jobs, clients ' +
      'registered and awaiting acceptance, requests in progress, failed calls of the ' +
      'last 24 hours.',
  })
  @ApiOkResponse({
    example: {
      mode: 'sandbox',
      callsApi: true,
      lastRunAt: '2026-12-16T14:00:09.000Z',
      nextRunAt: '2026-12-16T14:30:00.000Z',
      clients: { dossiers: 12, registered: 9, awaitingAcceptance: 2 },
      requests: {
        inProgress: 4,
        amount: { ttcCents: 61800, htCents: 56182, vatRateBps: 1000 },
      },
      failedCallsLast24h: 3,
    },
  })
  @ApiAdminAuthResponses()
  overview() {
    return this.tracking.overview();
  }

  @Get('clients')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Clients with an URSSAF dossier and where each stands',
    description:
      '`state`: `to_register`, `registration_failed` (last method 010 failed), ' +
      '`pending` (registered, the client has not accepted URSSAF’s email), `active`, ' +
      '`blocked`. With `withMissing=true`, also `form_missing`: the clients who have not ' +
      'filled the form (`dossierFilledAt` null). `askedAt`: the last reminder the team ' +
      'sent. `counts` gives every state for the filter. 20 rows a page.',
  })
  @ApiOkResponse({
    example: {
      items: [
        {
          userId: USER_ID,
          name: 'Julie Martin',
          state: 'registration_failed',
          dossierFilledAt: '2026-12-14T10:00:00.000Z',
          registration: {
            registered: false,
            registeredAt: null,
            failedAttempts: 3,
            lastError: {
              code: 'ERREUR_TECHNIQUE',
              message: 'Format de date invalide',
              at: '2026-12-16T14:00:12.000Z',
            },
          },
          transmission: null,
          links: { active: 0, pending: 1, refused: 0 },
          lastCall: {
            ...LAST_CALL,
            operation: '010',
            httpStatus: 500,
            outcome: 'failed',
          },
          askedAt: null,
          registrationRequestedAt: null,
        },
      ],
      total: 12,
      page: 1,
      pageSize: 20,
      counts: {
        all: 12,
        form_missing: 0,
        to_register: 1,
        registration_failed: 1,
        pending: 2,
        active: 7,
        blocked: 1,
      },
    },
  })
  @ApiAdminAuthResponses()
  clients(@Query() query: UrssafClientsQueryDto) {
    return this.tracking.clients(query);
  }

  @Get('requests')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Immediate-advance payment requests, as URSSAF sees them',
    description:
      '`state`: `awaiting_invoice`, `sending`, `deferred` (URSSAF could not be ' +
      'reached, sent again by the job), `in_progress`, `paid`, `refused`. ' +
      '`urssafStatus` is URSSAF’s last status (10, 20, 30…). Newest first, 20 a page. ' +
      'Corrections stay on `/admin/urssaf-payments`.',
  })
  @ApiOkResponse({
    example: {
      items: [REQUEST],
      total: 17,
      page: 1,
      pageSize: 20,
      counts: {
        all: 17,
        awaiting_invoice: 1,
        sending: 0,
        deferred: 1,
        in_progress: 3,
        paid: 11,
        refused: 1,
      },
    },
  })
  @ApiAdminAuthResponses()
  requests(@Query() query: UrssafRequestsQueryDto) {
    return this.tracking.requests(query);
  }

  @Get('requests/:paymentId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'One request: its history and the calls made for it',
    description:
      '`history`, newest first: `created`, `status` (URSSAF’s status changes, with ' +
      'their label), `send_failed` (a send URSSAF did not get), and the audit rows ' +
      '(`urssaf.payment_transmitted`, `urssaf.payment_unpaid`, admin answers). ' +
      '`calls`: the last 20 calls.',
  })
  @ApiOkResponse({
    example: {
      ...REQUEST,
      history: [
        {
          at: '2026-12-16T09:30:00.000Z',
          kind: 'status',
          outcome: 'ok',
          code: '20',
          label: 'En attente de validation',
        },
        {
          at: '2026-12-15T21:00:00.000Z',
          kind: 'send_failed',
          outcome: 'failed',
          code: 'URSSAF_UNREACHABLE',
          label: 'URSSAF cannot be reached.',
        },
      ],
      calls: [{ ...CALL, operation: '070', paymentIds: [PAYMENT_ID] }],
    },
  })
  @ApiNotFoundResponse({ description: '`URSSAF_REQUEST_NOT_FOUND`.' })
  @ApiAdminAuthResponses()
  request(@Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.tracking.request(paymentId);
  }

  @Get('calls')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'The journal of calls to URSSAF',
    description:
      'Every call, newest first, 20 a page, kept 180 days. `q` matches the start of ' +
      'an `urssafRequestId`, a run or request id, a client’s name or a booking ' +
      'reference. No body is ever stored.',
  })
  @ApiOkResponse({ example: { items: [CALL], total: 248, page: 1, pageSize: 20 } })
  @ApiAdminAuthResponses()
  calls(@Query() query: UrssafCallsQueryDto) {
    return this.tracking.calls(query);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run the URSSAF jobs now',
    description:
      'Registers and checks the waiting clients (010, 020), sends what was deferred ' +
      'and reads the requests’ status (050, 070), without waiting for the next ' +
      'half hour. Audited (`urssaf.refresh_requested`).',
  })
  @ApiOkResponse({
    example: {
      links: { pending: 2, active: 1 },
      requests: { in_progress: 3, transmitted: 1 },
    },
  })
  @ApiConflictResponse({
    description: '`URSSAF_API_OFF`: manual, simulated or disabled.',
  })
  @ApiAdminAuthResponses()
  refresh(@CurrentClerkUser() user: ClerkUser) {
    return this.tracking.refresh(user.userId);
  }
}
