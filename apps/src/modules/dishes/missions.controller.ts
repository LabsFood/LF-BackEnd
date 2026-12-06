import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import { ApiClerkAuthResponses } from '../../common/swagger/auth-responses';
import { TAGS } from '../../common/swagger/tags';
import {
  PutDishNotesDto,
  PutEatBeforeDto,
  ValidateGroceriesDto,
  PatchDishPortionsDto,
  PatchShoppingRepliesDto,
  PutPantryStaplesDto,
  PutShoppingListDto,
  RecipeSheetQueryDto,
  SubmitShoppingListDto,
} from './dto/mission.dto';
import { MissionsService } from './missions.service';
import { DISH_ID, RECIPE_EXAMPLE } from './swagger-examples';

/** Recettes lot 3: one dish on the conservation sheet. */
const CONSERVATION_DISH_EXAMPLE = {
  mealId: '5b1e7c2a-8d3f-4a6b-9c0d-1e2f3a4b5c6d',
  name: 'Curry de légumes',
  storage: {
    method: 'fridge',
    days: 3,
    container: 'Boîte en verre',
    freezable: true,
    freezerMonths: 3,
    thawing: 'Une nuit au réfrigérateur.',
  },
  reheating: { modes: ['microwave'], instructions: '3 min à 800 W.', container: null },
  notes: { storage: 'Réfrigérateur, 3 jours maximum.', reheating: null },
  eatBefore: {
    date: '2026-11-23',
    proposed: '2026-11-23',
    setByChef: false,
    setAt: null,
    fridgeDays: 3,
    fridgeAlert: false,
  },
};

const CONSERVATION_EXAMPLE = {
  bookingId: 'b2f1c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
  startsAt: '2026-11-20T08:00:00.000Z',
  status: 'delivered',
  fridgeAlertDays: 4,
  dishes: [CONSERVATION_DISH_EXAMPLE],
  history: [
    {
      mealId: CONSERVATION_DISH_EXAMPLE.mealId,
      value: '2026-11-24',
      changedAt: '2026-11-20T11:30:00.000Z',
      changedBy: {
        id: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
        name: 'Chez Marie',
        role: 'chef',
      },
    },
  ],
};

const MISSION_ID = '7b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a88';

const SHOPPING_LIST_EXAMPLE = {
  missionId: MISSION_ID,
  persons: 3,
  shoppingByClient: false,
  deadline: '2026-09-24T10:00:00.000Z',
  status: 'sent',
  generatedAt: '2026-09-20T15:41:02.000Z',
  version: 1,
  sentAt: '2026-09-21T08:12:40.000Z',
  finalReceivedAt: null,
  marksUpdatedAt: '2026-09-22T19:03:11.000Z',
  pendingChanges: true,
  changesSinceSent: {
    added: [],
    removed: [],
    changed: [
      {
        before: {
          name: 'Ail',
          qty: 4,
          unit: 'gousse',
          aisle: 'fruits-legumes',
          edited: false,
        },
        after: {
          name: 'Ail',
          qty: 6,
          unit: 'gousse',
          aisle: 'fruits-legumes',
          edited: true,
        },
      },
    ],
  },
  groups: [
    {
      aisle: 'fruits-legumes',
      lines: [
        {
          name: 'Ail',
          qty: 6,
          unit: 'gousse',
          edited: true,
          providedByChef: false,
          alreadyHave: false,
          comment: null,
          haveQty: null,
          toBuyQty: 6,
          chefReply: null,
        },
        {
          name: 'Pommes de terre grenaille',
          qty: 800,
          unit: 'g',
          edited: false,
          providedByChef: false,
          alreadyHave: false,
          comment: 'Bio si possible',
          haveQty: 300,
          toBuyQty: 500,
          chefReply: {
            reply: 'Pas trouvé en bio, je prends le classique.',
            repliedAt: '2026-09-22T20:00:00.000Z',
          },
        },
      ],
    },
    {
      aisle: 'epicerie',
      lines: [
        {
          name: 'Sel fin',
          qty: 10,
          unit: 'g',
          edited: false,
          providedByChef: true,
          alreadyHave: false,
          comment: null,
          haveQty: null,
          toBuyQty: 10,
          chefReply: null,
        },
      ],
    },
  ],
};

/** The same list as the client reads it: version 1 as sent, the salt set apart. */
const CLIENT_SHOPPING_LIST_EXAMPLE = {
  missionId: MISSION_ID,
  persons: 3,
  shoppingByClient: false,
  deadline: '2026-09-24T10:00:00.000Z',
  status: 'sent',
  generatedAt: '2026-09-20T15:41:02.000Z',
  version: 1,
  sentAt: '2026-09-21T08:12:40.000Z',
  finalReceivedAt: null,
  marksUpdatedAt: '2026-09-22T19:03:11.000Z',
  groups: [
    {
      aisle: 'fruits-legumes',
      lines: [
        {
          name: 'Ail',
          qty: 4,
          unit: 'gousse',
          edited: false,
          alreadyHave: true,
          comment: null,
          haveQty: null,
          toBuyQty: 0,
          chefReply: null,
        },
        {
          name: 'Pommes de terre grenaille',
          qty: 800,
          unit: 'g',
          edited: false,
          alreadyHave: false,
          comment: 'Bio si possible',
          haveQty: 300,
          toBuyQty: 500,
          chefReply: {
            reply: 'Pas trouvé en bio, je prends le classique.',
            repliedAt: '2026-09-22T20:00:00.000Z',
          },
        },
      ],
    },
  ],
  providedByChef: [
    {
      name: 'Sel fin',
      qty: 10,
      unit: 'g',
      aisle: 'epicerie',
      edited: false,
      providedByChef: true,
    },
  ],
};

const LIST_FIELDS =
  '\n\n**The exchange with the client** (Recettes §10.7, when the batch cooker shops): ' +
  '`status` is `preparing` (not sent yet), `sent`, `update_sent` (sent again since the ' +
  "client's last answer), `final_received`, `final_sent` (the batch cooker sent the " +
  'final version, `finalSentAt`: frozen for both) or `frozen` (from `deadline`: noon, ' +
  'Paris time, the day before). `version` counts the sends. Each line carries ' +
  '`fromDishes`, the dishes that ask for it.' +
  '\n\n**What each side reads.** The client reads only what was sent: `groups: []` ' +
  'until the first send, then the version sent (a snapshot), never the corrections ' +
  'made since; the lines the batch cooker brings come apart in `providedByChef`, ' +
  'without checkbox. The batch cooker and admins read the list as it is now, each ' +
  'line with `providedByChef`, plus `pendingChanges` (it differs from the version ' +
  'sent: added, removed or changed lines) and `changesSinceSent` (`null` before the ' +
  'first send).' +
  "\n\n**The client's answer**, on each line, for both sides as soon as it answers " +
  'the version sent (`marksUpdatedAt`: the last tick): `alreadyHave`, `comment`, ' +
  '`haveQty` (a part they have), `toBuyQty` (what is left to buy: `0` if they have ' +
  'it, `qty − haveQty`, or `qty`), and `chefReply` (`{ reply, repliedAt }`, shown only ' +
  'while the comment it answers is unchanged). A mark falls when a new version ' +
  'changes the quantity of its line.' +
  '\n\n**Realtime**: the WebSocket `/ws` pushes `{"event":"shopping_list.changed",' +
  '"data":{"bookingId","version","marksUpdatedAt"}}` to the batch cooker after a ' +
  'tick or a final list, and to the client after a send, a reply and the freeze: ' +
  'fetch the list again.';

const NOT_FOUND = {
  description:
    'No such prestation for you (only its batch cooker, admins and its client).',
};

const CHEF_ONLY = {
  description:
    '`CONTENT_NOT_OWNED`: only the batch cooker of this prestation can change it.',
};

const ApiMissionIdParam = () =>
  ApiParam({
    name: 'id',
    description: 'The prestation (booking) id.',
    example: MISSION_ID,
  });

/**
 * A prestation's documents (FLOW-02 §7): the fiche recette and the shopping list,
 * both from the recipe versions the prestation cooks from. Plus the client's
 * culinary map (§5.3).
 */
@ApiBearerAuth()
@Controller()
@UseGuards(ClerkAuthGuard)
export class MissionsController {
  constructor(private readonly missions: MissionsService) {}

  @Get('chef-missions/:id/dishes/:dishId/recipe-sheet')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Get the recipe sheet of a dish of a prestation',
    description:
      'The standard fiche: dish, allergens, ingredients **scaled** to `portions` (by ' +
      'default those booked), steps, reheating, storage. The page renders it.\n\n' +
      'It shows the recipe version the prestation cooks from. When the batch cooker ' +
      'has changed the recipe since, `version.newerAvailable` is `true`, with both ' +
      'version numbers.\n\n' +
      'The batch cooker and admins read it at any time; the client once the ' +
      'prestation is done (`403 NOT_YET_AVAILABLE` before).',
  })
  @ApiMissionIdParam()
  @ApiParam({
    name: 'dishId',
    description: 'A dish of the prestation.',
    example: DISH_ID,
  })
  @ApiOkResponse({
    description: 'The fiche.',
    example: {
      missionId: MISSION_ID,
      dish: {
        id: DISH_ID,
        name: 'Poulet rôti aux herbes',
        country: 'FR',
        category: 'main',
        diets: ['lactose-free'],
        customDiets: [],
        allergens: ['celery'],
        allergensNone: false,
        customAllergens: [],
      },
      portions: 4,
      recipe: RECIPE_EXAMPLE,
      version: { pinned: 2, current: 3, newerAvailable: true },
    },
  })
  @ApiForbiddenResponse({
    description: '`NOT_YET_AVAILABLE`: for the client, before the prestation.',
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  recipeSheet(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('dishId', ParseUUIDPipe) dishId: string,
    @Query() query: RecipeSheetQueryDto,
  ) {
    return this.missions.recipeSheet(user.userId, id, dishId, query.portions);
  }

  @Put('chef-missions/:id/dishes/:dishId/notes')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Write the reheating and storage notes of a dish of a prestation',
    description:
      'Your own words on this dish as cooked in this prestation: how to reheat it, ' +
      'how to keep it. They belong to the prestation, **not** to the recipe, whose ' +
      'advice is unchanged; the fiche shows both (`notes` beside `recipe`). Open ' +
      'from `cooking` on (`409 PRESTATION_NOT_STARTED` before). A field left out ' +
      'stays; a blank or null one is cleared. The client reads them on the fiche ' +
      'once the prestation is done.',
  })
  @ApiMissionIdParam()
  @ApiParam({
    name: 'dishId',
    description: 'A dish of the prestation.',
    example: DISH_ID,
  })
  @ApiOkResponse({
    description: 'The notes as saved.',
    example: {
      reheatingNote: 'Four à 160 °C pendant 15 min, film retiré.',
      storageNote: 'Réfrigérateur, 3 jours maximum.',
    },
  })
  @ApiConflictResponse({ description: '`PRESTATION_NOT_STARTED`.' })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  setDishNotes(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('dishId', ParseUUIDPipe) dishId: string,
    @Body() payload: PutDishNotesDto,
  ) {
    return this.missions.setDishNotes(user.userId, id, dishId, payload);
  }

  @Put('chef-missions/:id/dishes/:dishId/eat-before')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Set the « à manger avant » date of a dish of a prestation',
    description:
      'Recettes lot 3 (LF-0270). The platform proposes the prestation day plus the ' +
      'fridge days of the recipe pinned for it; set your own date, or `null` to go ' +
      'back to the proposed one. Open until 24 hours after the prestation ends ' +
      '(`409 EAT_BEFORE_CLOSED` after). Every change is kept: who, when, which value. ' +
      'Past the fridge alert threshold (4 days by default) the date shows ' +
      '`fridgeAlert: true`, never a refusal. `422 VALIDATION_FAILED` for a day before ' +
      'the prestation or more than 366 days after.',
  })
  @ApiMissionIdParam()
  @ApiParam({
    name: 'dishId',
    description: 'A dish of the prestation.',
    example: DISH_ID,
  })
  @ApiOkResponse({
    description: 'The dish on the conservation sheet.',
    example: CONSERVATION_DISH_EXAMPLE,
  })
  @ApiConflictResponse({ description: '`EAT_BEFORE_CLOSED`.' })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  setEatBefore(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('dishId', ParseUUIDPipe) dishId: string,
    @Body() payload: PutEatBeforeDto,
  ) {
    return this.missions.setEatBefore(user.userId, id, dishId, payload);
  }

  @Get('chef-missions/:id/conservation')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Get the conservation sheet of a prestation',
    description:
      'Recettes lot 3 (LF-0272, §11). Per dish, how to keep it and until when: the ' +
      'storage and reheating advice of the recipe version pinned for this prestation, ' +
      'the chef’s notes, and `eatBefore` (`date`, `proposed`, `setByChef`, ' +
      '`fridgeDays`, `fridgeAlert`). Never quantities nor steps. Shortest date first. ' +
      'For the batch cooker and admins at any time, with `history` (each date set: ' +
      'when, which value, and `changedBy`: name, id and role for an admin, the role ' +
      'only for the batch cooker); for the client once the dishes are ' +
      '`delivered` (`409 CONSERVATION_NOT_READY` before), without `history`.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The sheet.', example: CONSERVATION_EXAMPLE })
  @ApiConflictResponse({ description: '`CONSERVATION_NOT_READY` (client).' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  conservation(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.missions.conservation(user.userId, id);
  }

  @Get('chef-missions/:id/conservation.pdf')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Download the conservation sheet of a prestation',
    description:
      'Recettes lot 3 (LF-0272): the sheet as a PDF/A, one panel per dish, shortest ' +
      'date first: until when, how to keep it, how to reheat it, the chef’s word. ' +
      'Never quantities nor steps. Same access as the JSON sheet: the client once ' +
      '`delivered` (`409 CONSERVATION_NOT_READY` before).',
  })
  @ApiMissionIdParam()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'The PDF, as an attachment.',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiConflictResponse({ description: '`CONSERVATION_NOT_READY` (client).' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  async conservationPdf(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { filename, body } = await this.missions.conservationPdf(user.userId, id);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Cache-Control', 'private, no-store');
    return body;
  }

  @Get('chef-missions/:id/shopping-list')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Get the shopping list of a prestation',
    description:
      'Computed from the recipes of the prestation: scaled to the portions booked, ' +
      'the same ingredient in the same unit added up, grouped by aisle. `edited: true` ' +
      'marks a line the batch cooker changed or added. For the batch cooker, admins ' +
      'and the client.' +
      LIST_FIELDS,
  })
  @ApiMissionIdParam()
  @ApiOkResponse({
    description:
      'The list: the `chef` example for the batch cooker and admins, the `client` one for the client.',
    content: {
      'application/json': {
        examples: {
          chef: { summary: 'Batch cooker, admin', value: SHOPPING_LIST_EXAMPLE },
          client: { summary: 'Client', value: CLIENT_SHOPPING_LIST_EXAMPLE },
        },
      },
    },
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  shoppingList(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.missions.shoppingList(user.userId, id);
  }

  @Get('chef-missions/:id/shopping-list.pdf')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Download the shopping list of a prestation',
    description:
      'MajorD 06/12, in place of the text export: the list each side reads ' +
      '(`GET …/shopping-list`) as a PDF to print and tick in store. One block per ' +
      'aisle in store order, a box per line with what is left to buy, the client’s ' +
      'remark and the batch cooker’s answer under it; what the client already has and ' +
      'what the batch cooker brings set apart; the Budget Courses when the batch cooker ' +
      'shops. Same access as the list.',
  })
  @ApiMissionIdParam()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'The PDF, as an attachment.',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  async shoppingListPdf(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { filename, body } = await this.missions.shoppingListPdf(user.userId, id);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Cache-Control', 'private, no-store');
    return body;
  }

  @Put('chef-missions/:id/shopping-list')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Correct the shopping list of a prestation',
    description:
      'Send the whole list as you want it. What differs from the recipes is kept as ' +
      'your correction and **survives every recalculation**; a computed line you ' +
      'leave out is struck out. `POST …/shopping-list/reset` drops every correction. ' +
      '`providedByChef` (optional per line) marks what you bring. The client sees ' +
      'none of it until you send again (`pendingChanges`).',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The corrected list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  correct(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: PutShoppingListDto,
  ) {
    return this.missions.correctShoppingList(user.userId, id, payload.lines);
  }

  @Post('chef-missions/:id/shopping-list/reset')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Go back to the computed shopping list',
    description: 'Drops every correction: the list is again the one the recipes give.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The computed list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  reset(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.missions.resetShoppingList(user.userId, id);
  }

  @Post('chef-missions/:id/shopping-list/send')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send the shopping list to the client',
    description:
      'The client gets the list as it is now, marks what they already have, comments ' +
      'a line and sends their final list back. Send again after a change you want ' +
      'them to see: they are told, and must answer the new version. Until noon, ' +
      'Paris time, the day before the prestation.' +
      LIST_FIELDS,
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The list as sent.', example: SHOPPING_LIST_EXAMPLE })
  @ApiConflictResponse({
    description:
      '`SHOPPING_LIST_FROZEN` after the deadline; `SHOPPING_BY_CLIENT` when the client ' +
      'does the shopping.',
  })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  send(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.missions.sendShoppingList(user.userId, id);
  }

  @Post('chef-missions/:id/shopping-list/finalize')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send the final version of the shopping list',
    description:
      'Once both sides have ticked: the list as it is now goes to the client (a new ' +
      'version if it changed) and is **frozen** for both, whoever does the shopping. ' +
      'The client is told (`shopping_list.final_sent`). Every later change answers ' +
      '`409 SHOPPING_LIST_FINAL`.' +
      LIST_FIELDS,
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The final list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiConflictResponse({ description: '`SHOPPING_LIST_FINAL`: already sent.' })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  finalize(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.missions.finalizeShoppingList(user.userId, id);
  }

  @Patch('chef-missions/:id/dish-portions')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Cook one dish for another number of portions',
    description:
      'MajorD, 01/12: the client books persons (1 person = 1 portion of each dish); ' +
      'the batch cooker may cook a dish for more or fewer portions (a whole cake of 7 ' +
      'for 5 persons). The shopping list is recomputed pro rata, corrections kept; ' +
      "the price does not move. `dishes` in the list answer gives each dish's " +
      'portions and those its recipe is written for.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiConflictResponse({
    description: '`SHOPPING_LIST_FINAL`: the final version is sent.',
  })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  dishPortions(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: PatchDishPortionsDto,
  ) {
    return this.missions.setDishPortions(
      user.userId,
      id,
      payload.mealId,
      payload.portions,
    );
  }

  @Post('chef-missions/:id/groceries/validate')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm the groceries of a prestation are done',
    description:
      'Recettes lot 4 (LF-0284): « Courses faites ». Optionally with the receipt ' +
      'total (`amountCents`), shown to the client and the admins for information: no ' +
      'payment is taken before lot 6. Confirming again replaces the amount. Stops the ' +
      'reminder of the day before. `409 SHOPPING_BY_CLIENT` when the client shops; ' +
      '`409 GROCERIES_NOT_OPEN` unless the prestation is `confirmed`, `shopping` or ' +
      '`cooking`. The shopping list answers carry `groceries` too.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({
    description: 'The step as saved.',
    example: {
      missionId: 'b2f1c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
      groceries: { validatedAt: '2026-11-19T15:00:00.000Z', amountCents: 6480 },
    },
  })
  @ApiConflictResponse({ description: '`SHOPPING_BY_CLIENT` or `GROCERIES_NOT_OPEN`.' })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  validateGroceries(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: ValidateGroceriesDto,
  ) {
    return this.missions.validateGroceries(user.userId, id, payload);
  }

  @Post('me/bookings/:id/shopping-list/submit')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send my final shopping list to the batch cooker',
    description:
      '« I am done »: your marks replace those saved, and the batch cooker is told ' +
      '(`shopping_list.final_received`). Not needed for them to see your ticks: ' +
      '`PATCH …/shopping-list/marks` saves them as you go. Send it again as often as ' +
      'you like until noon, Paris time, the day before; after that, the list is ' +
      'frozen. With no answer, the batch cooker buys the whole list.' +
      LIST_FIELDS,
  })
  @ApiMissionIdParam()
  @ApiOkResponse({
    description: 'The list with your answer.',
    example: SHOPPING_LIST_EXAMPLE,
  })
  @ApiConflictResponse({
    description:
      '`SHOPPING_LIST_NOT_SENT`, `SHOPPING_LIST_FROZEN` (`frozenSince`), ' +
      '`SHOPPING_LIST_UPDATED` (`version`: reload), `SHOPPING_BY_CLIENT`.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`VALIDATION_FAILED`: a line that is not on the list, or answered twice.',
  })
  @ApiForbiddenResponse({
    description: '`CONTENT_NOT_OWNED`: only the client of this prestation answers.',
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  submit(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SubmitShoppingListDto,
  ) {
    return this.missions.submitShoppingList(user.userId, id, payload);
  }

  @Patch('me/bookings/:id/shopping-list/marks')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Save my ticks on the shopping list as I make them',
    description:
      'Each tick, part (`haveQty`) or comment is saved at once and seen by the batch ' +
      'cooker on their next read (and pushed over `/ws`): no final list needed. The ' +
      'marks sent are merged into yours, by line: a mark with `alreadyHave: false`, ' +
      'no `haveQty` and no comment **removes** it; the lines not sent keep theirs. ' +
      'Idempotent: made to be called on every tick (group them, ~500 ms). `version` ' +
      'is the one on screen. The batch cooker is told once per quiet spell (15 min), ' +
      'not on every tick. `POST …/submit` still says « I am done ».' +
      LIST_FIELDS,
  })
  @ApiMissionIdParam()
  @ApiOkResponse({
    description: 'The list as you read it, with your marks.',
    example: CLIENT_SHOPPING_LIST_EXAMPLE,
  })
  @ApiConflictResponse({
    description:
      '`SHOPPING_LIST_NOT_SENT`, `SHOPPING_LIST_FROZEN` (`frozenSince`), ' +
      '`SHOPPING_LIST_UPDATED` (`version`: reload), `SHOPPING_BY_CLIENT`.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`VALIDATION_FAILED`: a line not on the version sent, answered twice, brought ' +
      'by the batch cooker, or a `haveQty` out of bounds.',
  })
  @ApiForbiddenResponse({
    description: '`CONTENT_NOT_OWNED`: only the client of this prestation answers.',
  })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  saveMarks(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: SubmitShoppingListDto,
  ) {
    return this.missions.saveShoppingMarks(user.userId, id, payload);
  }

  @Patch('chef-missions/:id/shopping-list/replies')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: "Answer the client's comments on the shopping list",
    description:
      'One reply per line (280 characters), on a line of the version sent that the ' +
      'client commented. `reply: null` clears it; lines not sent keep theirs. A reply ' +
      'shows only while the comment it answers is unchanged. The client is told once ' +
      'per quiet spell (`shopping_list.reply`) and pushed `shopping_list.changed`.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiConflictResponse({
    description:
      '`SHOPPING_LIST_FROZEN` after the deadline; `SHOPPING_BY_CLIENT` when the client ' +
      'does the shopping.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`VALIDATION_FAILED`: a line not on the version sent, or without comment.',
  })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  reply(
    @CurrentClerkUser() user: ClerkUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: PatchShoppingRepliesDto,
  ) {
    return this.missions.replyToShoppingComments(user.userId, id, payload.replies);
  }

  @Get('me/chef/pantry-staples')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'What I always bring to a prestation',
    description:
      'Salt, oil, basic spices…: a shopping line with one of these names (case and ' +
      'accents aside) is marked `providedByChef` when a list is computed. The client ' +
      'does not buy it.',
  })
  @ApiOkResponse({ example: { staples: ['Sel fin', 'Poivre', 'Huile d’olive'] } })
  @ApiNotFoundResponse({ description: '`CHEF_NOT_FOUND`: not a batch cooker account.' })
  @ApiClerkAuthResponses()
  pantryStaples(@CurrentClerkUser() user: ClerkUser) {
    return this.missions.pantryStaples(user.userId);
  }

  @Put('me/chef/pantry-staples')
  @ApiTags(TAGS.missions)
  @ApiOperation({
    summary: 'Set what I always bring to a prestation',
    description:
      'Replaces the list, each name once (case and accents aside). Applies to the ' +
      'next calculation of a list; the lines already marked or unmarked by hand keep ' +
      'what you chose.',
  })
  @ApiOkResponse({ example: { staples: ['Sel fin', 'Poivre', 'Huile d’olive'] } })
  @ApiNotFoundResponse({ description: '`CHEF_NOT_FOUND`: not a batch cooker account.' })
  @ApiClerkAuthResponses()
  setPantryStaples(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: PutPantryStaplesDto,
  ) {
    return this.missions.setPantryStaples(user.userId, payload.staples);
  }

  @Post('chef-missions/:id/recipes/repin')
  @ApiTags(TAGS.missions)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Move a prestation to my current recipes',
    description:
      'A prestation cooks from the recipe versions of when it was booked. Before it ' +
      'starts, you may move it to your current recipes: deliberately, recorded, and ' +
      'the shopping list is recomputed (your corrections stay). Recettes lot 3: refused ' +
      'from 72 hours before the start (`MENU_FROZEN`, with `frozenSince`), and when a ' +
      'current recipe holds one of the client’s allergies (`ALLERGEN_CONFLICT`, ' +
      '`ALLERGENS_UNVERIFIED`): the versions and allergens pinned when the menu was ' +
      'written stay.',
  })
  @ApiMissionIdParam()
  @ApiOkResponse({ description: 'The recomputed list.', example: SHOPPING_LIST_EXAMPLE })
  @ApiConflictResponse({ description: '`PRESTATION_STARTED` or `MENU_FROZEN`.' })
  @ApiForbiddenResponse(CHEF_ONLY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiClerkAuthResponses()
  repin(@CurrentClerkUser() user: ClerkUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.missions.repin(user.userId, id);
  }

  @Get('me/culinary-map')
  @ApiTags(TAGS.dashboards)
  @ApiOperation({
    summary: 'See the countries I have tasted',
    description:
      'Every country one of my `delivered` or `completed` prestations served a dish from, for the ' +
      'world map: `iso3166Numeric` is the key the map uses, `code` the ISO letters. ' +
      'Cancelled or upcoming prestations colour nothing. `total` is the number of ' +
      'countries on the map.',
  })
  @ApiOkResponse({
    description: 'The map.',
    example: {
      total: 195,
      explored: [
        {
          code: 'FR',
          iso3166Numeric: '250',
          name: 'France',
          firstTastedAt: '2026-05-24T09:00:00.000Z',
          dishes: ['Poulet rôti aux herbes', 'Bœuf bourguignon'],
        },
      ],
    },
  })
  @ApiClerkAuthResponses()
  culinaryMap(@CurrentClerkUser() user: ClerkUser) {
    return this.missions.culinaryMap(user.userId);
  }
}
