import {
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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { DraftsService } from './drafts.service';
import { InsightsService } from './insights.service';
import { SessionPlanService } from './session-plan.service';
import { TodayService } from './today.service';

/** Drafts call a model: 60 an hour is more than anyone answers. */
const DRAFT_LIMIT = { register: { limit: 60, ttl: 3_600_000 } };

/** Artemis on the batch cooker's side. Everything here is prepared, never done. */
@ApiTags(TAGS.chefAssistant)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@ApiForbiddenResponse({
  description: '`CHEF_NOT_VERIFIED`: approved batch cookers only.',
})
@Controller()
export class ChefAssistantController {
  constructor(
    private readonly today: TodayService,
    private readonly plans: SessionPlanService,
    private readonly drafts: DraftsService,
    private readonly insights: InsightsService,
  ) {}

  @Get('me/chef/today')
  @ApiOperation({
    summary: 'What waits for me today',
    description:
      '`tasks`, the most pressing first: `kind`, the client’s short name, what to open ' +
      '(`targetId`), `dueAt` and `urgent`. Read from the platform, never stored, never ' +
      'done in the batch cooker’s place. `session`: the next one, today or tomorrow, ' +
      'with its plan in a line.',
  })
  @ApiOkResponse({ description: '`{ tasks, session }`.' })
  @ApiClerkAuthResponses()
  mine(@CurrentClerkUser() user: ClerkUser) {
    return this.today.mine(user.userId);
  }

  @Get('chef-missions/:id/session-plan')
  @ApiOperation({
    summary: 'The plan of a session',
    description:
      'The steps of the pinned recipes put in order, with one oven and two burners, from ' +
      'the client’s kitchen when they described it. Computed from the recipes, no model. ' +
      '`overrun`: it runs past the booked slot. `impossible`: dishes that need something ' +
      'the client does not have.',
  })
  @ApiOkResponse({ description: '`{ rows, minutes, endsAt, overrun, bring, … }`.' })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  plan(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.plans.plan(user.userId, id);
  }

  @Get('chef-missions/:id/client-tastes')
  @ApiOperation({
    summary: 'What Artemis remembers of this client',
    description:
      'Only when the client agreed to it, and only while the prestation is to prepare or ' +
      'to cook; otherwise `shared: false` and no note. Never a contact detail.',
  })
  @ApiOkResponse({ description: '`{ shared, notes: [{ id, label, from }] }`.' })
  @ApiNotFoundResponse({ description: '`BOOKING_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  tastes(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.plans.tastes(user.userId, id);
  }

  @Post('me/conversations/:id/draft-reply')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle(DRAFT_LIMIT)
  @ApiOperation({
    summary: 'Prepare my answer to a client',
    description:
      'A draft to read again, change and send: nothing is sent nor stored. A message on ' +
      'an allergy or somebody’s health is answered with words written here, no model ' +
      'reads it. `reminders`: what the platform knows and the answer must respect.',
  })
  @ApiOkResponse({ description: '`{ status, text, reminders }`.' })
  @ApiNotFoundResponse({ description: 'Not one of the caller’s conversations.' })
  @ApiTooManyRequestsResponse({ description: 'Over 60 drafts in an hour.' })
  @ApiClerkAuthResponses()
  reply(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.drafts.reply(user.userId, id);
  }

  @Post('me/chef/quotes/:id/offer-draft')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle(DRAFT_LIMIT)
  @ApiOperation({
    summary: 'Prepare an offer with my dishes',
    description:
      'The caller’s published dishes that answer the request, and the wishes nothing ' +
      'answers (`express`). `withheld`: dishes asked for and kept out for an allergy. ' +
      '`allergiesUnknown`: the client has not answered the question yet. `reference`: ' +
      'the caller’s own last offer for nearly the same request, for information; the ' +
      'price is theirs to set. Sending stays `POST /me/chef/quotes/:id/offers`.',
  })
  @ApiOkResponse({
    description: '`{ dishes, express, withheld, read, allergiesUnknown, reference }`.',
  })
  @ApiNotFoundResponse({ description: 'Not a request of the caller.' })
  @ApiConflictResponse({ description: '`OFFER_ALREADY_ACTIVE` or `QUOTE_CLOSED`.' })
  @ApiTooManyRequestsResponse({ description: 'Over 60 drafts in an hour.' })
  @ApiClerkAuthResponses()
  offer(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.drafts.offer(user.userId, id);
  }

  @Get('me/chef/feedback')
  @ApiOperation({
    summary: 'What my clients say',
    description:
      'The month’s published reviews, and the messages of the clients who agreed to it, ' +
      'in a few lines with no name. `not_enough` under three texts from two clients. ' +
      'Made again at most once a day.',
  })
  @ApiOkResponse({ description: '`{ status, feedback }`.' })
  @ApiClerkAuthResponses()
  feedback(@CurrentClerkUser() user: ClerkUser) {
    return this.insights.feedback(user.userId);
  }

  @Get('me/chef/recipe-idea')
  @ApiOperation({
    summary: 'An idea for a new recipe',
    description:
      'From what clients ask for and the season, one every two weeks at most. ' +
      '`idea: null` when there is none. `allergens` are the ones its words name: the ' +
      'batch cooker verifies them on the recipe.',
  })
  @ApiOkResponse({ description: '`{ idea }`.' })
  @ApiClerkAuthResponses()
  idea(@CurrentClerkUser() user: ClerkUser) {
    return this.insights.idea(user.userId);
  }

  @Post('me/chef/recipe-idea/dismiss')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Put the idea off: the next one comes later' })
  @ApiNoContentResponse({ description: 'Not shown again.' })
  @ApiNotFoundResponse({ description: '`RECIPE_IDEA_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  dismiss(@CurrentClerkUser() user: ClerkUser) {
    return this.insights.dismissIdea(user.userId);
  }
}
