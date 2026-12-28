import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../common/swagger/auth-responses';
import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { TAGS } from '../../common/swagger/tags';
import { AdminAttentionService } from './admin-attention.service';
import { StatsService } from './stats.service';

@ApiBearerAuth()
@Controller()
@UseGuards(ClerkAuthGuard)
export class StatsController {
  constructor(
    private readonly stats: StatsService,
    private readonly attention: AdminAttentionService,
  ) {}

  @Get('me/dashboard')
  @ApiTags(TAGS.dashboards)
  @ApiOperation({
    summary: 'My dashboard',
    description:
      "The client's home screen figures: how many bookings and quotes they have, and " +
      '`nextBooking`, the session ahead of them — pending, confirmed or under way, ' +
      'not yet over — or `null` when there is none.',
  })
  @ApiOkResponse({
    description: 'The figures.',
    example: {
      bookingsCount: 3,
      quotesCount: 1,
      nextBooking: {
        id: '7b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a88',
        reference: 'LF-2026-0001',
        startsAt: '2026-10-02T09:00:00.000Z',
        endsAt: '2026-10-02T12:00:00.000Z',
        status: 'confirmed',
        chefName: 'Awa Diallo',
      },
    },
  })
  @ApiClerkAuthResponses()
  meDashboard(@CurrentClerkUser() user: ClerkUser) {
    return this.stats.getMyDashboard(user.userId);
  }

  @Get('me/stats')
  @ApiTags(TAGS.dashboards)
  @ApiOperation({
    summary: 'My totals',
    description:
      'Everything the client booked, cancelled bookings left out (`totals`: number of ' +
      'bookings, `amountTtc` and `amountAfterTax` in cents), and their quotes counted ' +
      'by status (`quotesByStatus`, only the statuses they have).',
  })
  @ApiOkResponse({
    description: 'The totals.',
    example: {
      totals: { bookings: 3, amountTtc: 29700, amountAfterTax: 14850 },
      quotesByStatus: { quoted: 1, submitted: 2 },
    },
  })
  @ApiClerkAuthResponses()
  meStats(@CurrentClerkUser() user: ClerkUser) {
    return this.stats.getMyStats(user.userId);
  }

  @Get('admin/attention')
  @ApiTags(TAGS.adminDashboard)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'What waits for the team',
    description:
      'Counts only, for the bell of the console: problems reported on a prestation, ' +
      'custom requests without a batch cooker, contested grocery lines, bank disputes on ' +
      'groceries, prestations URSSAF refused and still owed, registrations URSSAF ' +
      'refused, and CESU whose receipt nobody confirmed.',
  })
  @ApiOkResponse({
    description: 'One number per queue.',
    example: {
      openIssues: 1,
      quotesNeedingChef: 2,
      contestedGroceryLines: 1,
      groceryDisputes: 0,
      urssafRefused: 1,
      urssafRegistrationsFailed: 0,
      cesuToConfirm: 3,
    },
  })
  @ApiAdminAuthResponses()
  adminAttention() {
    return this.attention.read();
  }

  @Get('admin/dashboard')
  @ApiTags(TAGS.adminDashboard)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Back-office figures',
    description:
      '`revenue`, in cents: `amountTtc`, `amountHt` and `amountVat` are the money received ' +
      'for prestations and late cancellations, refunds off, per VAT rate in `vat`; ' +
      '`priceCents` and `amountAfterTax` sum the bookings agreed. ' +
      '`sessionsByStatus` (bookings per status), `serviceOfferSplit` (bookings per batch ' +
      'cooker offer, custom prestations together, most booked first) ' +
      'and `topMeals` (the 5 meals with the most portions booked).',
  })
  @ApiOkResponse({
    description: 'The figures.',
    example: {
      revenue: {
        amountTtc: 594000,
        amountHt: 540000,
        amountVat: 54000,
        vat: [{ rateBps: 1000, amountTtc: 594000, amountHt: 540000, amountVat: 54000 }],
        amountAfterTax: 320000,
        priceCents: 640000,
      },
      sessionsByStatus: [
        { status: 'confirmed', _count: { _all: 42 } },
        { status: 'completed', _count: { _all: 18 } },
      ],
      serviceOfferSplit: [
        {
          serviceOfferId: '9c3ebc99-9c0b-4ef8-bb6d-6bb9bd380a99',
          name: 'Session 3 h',
          chef: {
            id: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
            displayName: 'Chef Marie D.',
          },
          custom: false,
          count: 30,
        },
        {
          serviceOfferId: null,
          name: 'Prestation sur-mesure',
          chef: null,
          custom: true,
          count: 4,
        },
      ],
      topMeals: [
        { mealId: 'd3eebc99-9c0b-4ef8-bb6d-6bb9bd380a44', _sum: { portions: 120 } },
      ],
    },
  })
  @ApiAdminAuthResponses()
  adminDashboard() {
    return this.stats.getAdminDashboard();
  }
}
