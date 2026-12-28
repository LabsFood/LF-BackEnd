import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { ClerkAuthGuard, ClerkUser } from '../../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../../common/swagger/auth-responses';
import { TAGS } from '../../../common/swagger/tags';
import { TasteConsentDto } from '../dto/taste-memory.dto';
import { TasteMemoryService } from './taste-memory.service';

const VIEW =
  '`enabled`: reviews and messages are used. `consent`: the text to accept and its ' +
  'version. `notes`: each taste, with where it comes from (`from`).';

/** « Ce qu'Artemis retient »: what the client sees, turns off and erases. */
@ApiTags(TAGS.mealPlans)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/taste-memory')
export class TasteMemoryController {
  constructor(private readonly memory: TasteMemoryService) {}

  @Get()
  @ApiOperation({ summary: 'Read what Artemis remembers of my tastes' })
  @ApiOkResponse({ description: VIEW })
  @ApiClerkAuthResponses()
  mine(@CurrentClerkUser() user: ClerkUser) {
    return this.memory.mine(user.userId);
  }

  @Put('consent')
  @ApiOperation({
    summary: 'Let Artemis use my reviews and messages, or stop it',
    description:
      'Off by default. Turned off, the notes that came from reviews and messages are ' +
      'erased at once; those from the memos and the fridge stay.',
  })
  @ApiOkResponse({ description: VIEW })
  @ApiUnprocessableEntityResponse({
    description: '`CONSENT_REQUIRED`, with the current `consentVersion`.',
  })
  @ApiClerkAuthResponses()
  consent(@CurrentClerkUser() user: ClerkUser, @Body() body: TasteConsentDto) {
    return this.memory.setConsent(user.userId, body);
  }

  @Delete('notes/:id')
  @ApiOperation({ summary: 'Make Artemis forget one taste' })
  @ApiOkResponse({ description: VIEW })
  @ApiNotFoundResponse({ description: '`TASTE_NOTE_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  forget(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.memory.forget(user.userId, id);
  }
}
