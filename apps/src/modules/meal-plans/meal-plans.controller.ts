import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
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
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import {
  AlternativesQueryDto,
  PickDishDto,
  SetPantryDto,
  StartMealPlanDto,
  SwapsDto,
  UpdateMealPlanDto,
} from './dto/meal-plans.dto';
import { MealPlansService } from './meal-plans.service';

const NO_PLAN = '`MEAL_PLAN_NOT_FOUND`: no menu is being prepared.';

/** « Votre menu de la semaine » : the signed-in client's one draft. */
@ApiTags(TAGS.mealPlans)
@ApiBearerAuth()
@UseGuards(ClerkAuthGuard)
@Controller('me/meal-plan')
export class MealPlansController {
  constructor(private readonly plans: MealPlansService) {}

  @Get()
  @ApiOperation({
    summary: 'My menu of the week',
    description:
      '`plan` is the menu being prepared, or null: `lastSession` then says whose batch ' +
      'cooker and offer to start from. Each dish says what is wrong with it (`problem`), ' +
      'and `allergies.respected` is true only when every dish was checked against the ' +
      'declared allergies.',
  })
  @ApiOkResponse({ description: '`{ plan, lastSession }`.' })
  @ApiClerkAuthResponses()
  current(@CurrentClerkUser() user: ClerkUser) {
    return this.plans.current(user.userId);
  }

  @Put()
  @ApiOperation({
    summary: 'Start a menu with an offer',
    description:
      'Replaces the menu being prepared. Filled with published dishes of the offer’s ' +
      'batch cooker that suit the household: never a dish with a declared allergen, nor ' +
      'one whose allergens are not verified. `missing` counts the dishes that could not ' +
      'be filled in.',
  })
  @ApiOkResponse({ description: 'The new menu.' })
  @ApiNotFoundResponse({ description: '`OFFER_NOT_FOUND`.' })
  @ApiUnprocessableEntityResponse({
    description:
      '`MEAL_UNAVAILABLE`, or an allergy refusal on a dish named in `mealIds` ' +
      '(`ALLERGIES_NOT_DECLARED`, `ALLERGEN_CONFLICT`, `ALLERGENS_UNVERIFIED`).',
  })
  @ApiClerkAuthResponses()
  start(@CurrentClerkUser() user: ClerkUser, @Body() body: StartMealPlanDto) {
    return this.plans.start(user.userId, body);
  }

  @Patch()
  @ApiOperation({ summary: 'Change the people, or the groceries budget' })
  @ApiOkResponse({
    description:
      'The menu, priced again. `groceriesBudget.fits` is null while the batch cooker has ' +
      'too few receipts to tell.',
  })
  @ApiNotFoundResponse({ description: NO_PLAN })
  @ApiClerkAuthResponses()
  update(@CurrentClerkUser() user: ClerkUser, @Body() body: UpdateMealPlanDto) {
    return this.plans.update(user.userId, body);
  }

  @Put('swaps')
  @ApiOperation({ summary: 'Swap several dishes at once' })
  @ApiOkResponse({ description: 'The menu.' })
  @ApiNotFoundResponse({ description: '`MEAL_PLAN_ITEM_NOT_FOUND`.' })
  @ApiUnprocessableEntityResponse({
    description: '`MEAL_UNAVAILABLE`, or an allergy refusal.',
  })
  @ApiClerkAuthResponses()
  swaps(@CurrentClerkUser() user: ClerkUser, @Body() body: SwapsDto) {
    return this.plans.swapFor(user.userId, body.swaps);
  }

  @Get('alternatives')
  @ApiOperation({
    summary: 'Other dishes that suit us',
    description: 'Of the same batch cooker, the best first, 12 at most.',
  })
  @ApiOkResponse({ description: '`{ data: dishes }`.' })
  @ApiNotFoundResponse({ description: NO_PLAN })
  @ApiClerkAuthResponses()
  alternatives(
    @CurrentClerkUser() user: ClerkUser,
    @Query() query: AlternativesQueryDto,
  ) {
    return this.plans.alternatives(user.userId, query.itemId);
  }

  @Post('items')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a dish' })
  @ApiOkResponse({ description: 'The menu.' })
  @ApiConflictResponse({
    description:
      '`MEAL_PLAN_FULL` when the offer covers no more, `NO_COMPATIBLE_DISH` when nothing ' +
      'left suits the household.',
  })
  @ApiClerkAuthResponses()
  add(@CurrentClerkUser() user: ClerkUser, @Body() body: PickDishDto) {
    return this.plans.add(user.userId, body.mealId);
  }

  @Post('items/:itemId/replace')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replace a dish' })
  @ApiOkResponse({ description: 'The menu.' })
  @ApiNotFoundResponse({ description: '`MEAL_PLAN_ITEM_NOT_FOUND`.' })
  @ApiConflictResponse({ description: '`NO_COMPATIBLE_DISH`.' })
  @ApiClerkAuthResponses()
  replace(
    @CurrentClerkUser() user: ClerkUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: PickDishDto,
  ) {
    return this.plans.replace(user.userId, itemId, body.mealId);
  }

  @Delete('items/:itemId')
  @ApiOperation({ summary: 'Take a dish out' })
  @ApiOkResponse({ description: 'The menu, `missing` counting what the offer expects.' })
  @ApiNotFoundResponse({ description: '`MEAL_PLAN_ITEM_NOT_FOUND`.' })
  @ApiClerkAuthResponses()
  remove(
    @CurrentClerkUser() user: ClerkUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.plans.remove(user.userId, itemId);
  }

  @Get('groceries')
  @ApiOperation({
    summary: 'The groceries of my menu, before booking',
    description:
      'Every dish’s ingredients added up for the people, by aisle in store order. ' +
      '`haveFrom: history` marks what past lists say is always at home. No price per ' +
      'product: the groceries are reimbursed on the receipt.',
  })
  @ApiOkResponse({ description: '`{ plan, groups, providedByChef, fromHistory }`.' })
  @ApiNotFoundResponse({ description: NO_PLAN })
  @ApiClerkAuthResponses()
  groceries(@CurrentClerkUser() user: ClerkUser) {
    return this.plans.groceries(user.userId);
  }

  @Put('pantry')
  @ApiOperation({
    summary: 'Say what is already at home',
    description:
      'Only the products sent change. They become « J’ai déjà » on the list the batch ' +
      'cooker sends once the menu is booked.',
  })
  @ApiOkResponse({ description: 'The groceries.' })
  @ApiNotFoundResponse({ description: NO_PLAN })
  @ApiClerkAuthResponses()
  pantry(@CurrentClerkUser() user: ClerkUser, @Body() body: SetPantryDto) {
    return this.plans.setPantry(
      user.userId,
      body.items.map((item) => ({ ...item, qty: item.qty ?? null, source: 'client' })),
    );
  }
}
