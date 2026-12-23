import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { ClerkAuthGuard, ClerkUser } from '../../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../../common/swagger/auth-responses';
import { TAGS } from '../../../common/swagger/tags';
import {
  AskAssistantDto,
  ConfirmAllergyDto,
  CookFridgeDto,
  FridgePhotoDto,
} from '../dto/assistant.dto';
import { MenuAssistantService } from './menu-assistant.service';

const ANSWER =
  '`{ reply, plan }`. `reply.paragraphs` is the bubble (`**` in bold); `reply.allergy`, ' +
  '`proposal` and `menu` wait for a click. `plan` is the menu as it now stands.';

/** The menu assistant (Artemis). Every message may call a model, so rate-limited. */
@ApiTags(TAGS.mealPlans)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard, ThrottlerGuard)
@Throttle({ register: { limit: 60, ttl: 3_600_000 } })
@Controller('me/meal-plan/assistant')
export class MenuAssistantController {
  constructor(private readonly assistant: MenuAssistantService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask for a change in my menu',
    description:
      'A sentence, a pasted list of wishes, or what is in the fridge. An allergy named ' +
      'in it is never applied silently nor dropped: it comes back in `reply.allergy` to ' +
      'be confirmed, and nothing else is done before the answer (`more`: send the ' +
      'message again after). An allergy can be added here, never removed. The message is ' +
      'not stored.',
  })
  @ApiOkResponse({ description: ANSWER })
  @ApiNotFoundResponse({ description: '`MEAL_PLAN_NOT_FOUND`.' })
  @ApiTooManyRequestsResponse({ description: 'Over 60 messages in an hour.' })
  @ApiClerkAuthResponses()
  ask(@CurrentClerkUser() user: ClerkUser, @Body() body: AskAssistantDto) {
    return this.assistant.ask(user.userId, body.message);
  }

  @Post('photo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Read a photo of my fridge',
    description:
      'Returns `reply.fridge` for the client to correct; the menu only changes with ' +
      '`POST …/assistant/fridge`. The photo is read once and never stored.',
  })
  @ApiOkResponse({ description: ANSWER })
  @ApiClerkAuthResponses()
  photo(@CurrentClerkUser() user: ClerkUser, @Body() body: FridgePhotoDto) {
    return this.assistant.readPhoto(user.userId, body);
  }

  @Post('fridge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'A menu that uses what I have',
    description:
      'Proposes a menu in `reply.menu`; what is at home is ticked on the groceries. ' +
      'Taking the menu is `PUT /me/meal-plan` with its dishes.',
  })
  @ApiOkResponse({ description: ANSWER })
  @ApiClerkAuthResponses()
  fridge(@CurrentClerkUser() user: ClerkUser, @Body() body: CookFridgeDto) {
    return this.assistant.cookFridge(
      user.userId,
      body.items.map((item) => ({
        name: item.name,
        qty: item.qty ?? null,
        unit: item.unit ?? null,
      })),
    );
  }

  @Post('allergies')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm an allergy named to the assistant',
    description:
      'Added to the household’s allergies, never in place of them, under the health ' +
      'consent shown on the card. The dishes of the menu that hold it are replaced, or ' +
      'taken out when nothing can replace them.',
  })
  @ApiOkResponse({ description: ANSWER })
  @ApiUnprocessableEntityResponse({
    description: '`HEALTH_CONSENT_REQUIRED`: the consent text has changed.',
  })
  @ApiClerkAuthResponses()
  confirm(@CurrentClerkUser() user: ClerkUser, @Body() body: ConfirmAllergyDto) {
    return this.assistant.confirmAllergy(user.userId, body);
  }
}
