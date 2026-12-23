import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import { MarkEatenDto, NewMemoDto, TickMemoDto } from './dto/household.dto';
import { FridgeService } from './fridge.service';
import { HouseholdStatsService } from './household-stats.service';
import { MemosService } from './memos.service';

const FRIDGE =
  '`left` dishes to eat, `sessions` with their dishes (soonest date first, `urgency`: ' +
  '`late`, `soon`, `ok`), and `gone`: eaten, or removed because the date was past, over ' +
  'the last 60 days.';
const MEMOS = '`memos`, newest first; `taken` with the `booking` it was passed on to.';

/** What happens at the client's between two sessions. */
@ApiTags(TAGS.household)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me')
export class HouseholdController {
  constructor(
    private readonly fridge: FridgeService,
    private readonly stats: HouseholdStatsService,
    private readonly memos: MemosService,
  ) {}

  @Get('fridge')
  @ApiOperation({
    summary: 'My fridge',
    description:
      'The dishes of my last sessions still to eat. One never marked leaves by itself ' +
      'once its date is past: at the next session, or 7 days after the date.',
  })
  @ApiOkResponse({ description: FRIDGE })
  @ApiClerkAuthResponses()
  myFridge(@CurrentClerkUser() user: ClerkUser) {
    return this.fridge.mine(user.userId);
  }

  @Put('fridge/:bookingId/:mealId')
  @ApiOperation({ summary: 'Mark a dish as eaten, or undo it' })
  @ApiOkResponse({ description: FRIDGE })
  @ApiNotFoundResponse({ description: '`FRIDGE_DISH_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  markEaten(
    @CurrentClerkUser() user: ClerkUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Param('mealId', ParseUUIDPipe) mealId: string,
    @Body() body: MarkEatenDto,
  ) {
    return this.fridge.mark(user.userId, bookingId, mealId, body.eaten);
  }

  @Get('household-stats')
  @ApiOperation({
    summary: 'My statistics: time and money, anti-waste, well-being',
    description:
      'Sessions that took place only. `mealPrice` is after the tax credit, groceries ' +
      'apart. `eatenInTime` is null while no dish was ever marked. `savedProducts`: what ' +
      'was already at home and was cooked, by weight (`grams`); products counted by ' +
      'piece are in `pieces`.',
  })
  @ApiOkResponse({ description: '`month` (this one, Paris time), `all`, and `since`.' })
  @ApiClerkAuthResponses()
  myStats(@CurrentClerkUser() user: ClerkUser) {
    return this.stats.mine(user.userId);
  }

  @Get('memos')
  @ApiOperation({ summary: 'My notes for the next session' })
  @ApiOkResponse({ description: MEMOS })
  @ApiClerkAuthResponses()
  myMemos(@CurrentClerkUser() user: ClerkUser) {
    return this.memos.mine(user.userId);
  }

  @Post('memos')
  @ApiOperation({
    summary: 'Write a note for the next session',
    description:
      'Passed on to the batch cooker with my next booking, and used for my next menu. ' +
      '`allergyToDeclare: true` when it names an allergy my profile does not have: the ' +
      'note protects nobody, the profile does.',
  })
  @ApiCreatedResponse({ description: MEMOS })
  @ApiConflictResponse({ description: '`TOO_MANY_MEMOS`.' })
  @ApiClerkAuthResponses()
  addMemo(@CurrentClerkUser() user: ClerkUser, @Body() body: NewMemoDto) {
    return this.memos.add(user.userId, body.text);
  }

  @Patch('memos/:id')
  @ApiOperation({ summary: 'Tick a note, or reopen it' })
  @ApiOkResponse({ description: MEMOS })
  @ApiNotFoundResponse({ description: '`MEMO_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  tickMemo(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TickMemoDto,
  ) {
    return this.memos.tick(user.userId, id, body.taken);
  }

  @Delete('memos/:id')
  @ApiOperation({ summary: 'Delete a note, and what Artemis kept from it' })
  @ApiOkResponse({ description: MEMOS })
  @ApiNotFoundResponse({ description: '`MEMO_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  removeMemo(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.memos.remove(user.userId, id);
  }
}
