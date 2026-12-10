import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import {
  ApiAdminAuthResponses,
  ApiClerkAuthResponses,
} from '../../common/swagger/auth-responses';
import { AdminGuard } from '../../auth/admin.guard';
import { ClerkAuthGuard, ClerkUser } from '../../auth/clerk-auth.guard';
import { CurrentClerkUser } from '../../auth/current-clerk-user.decorator';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PaginationQueryDto,
} from '../../common/dto/pagination.dto';
import { ApiGeoResponses } from '../../common/swagger/geo-responses';
import { TAGS } from '../../common/swagger/tags';
import { UserRole } from '../../generated/prisma/client';
import { ListAdminClientsQueryDto } from './dto/admin-client.dto';
import { CreateAdminUserDto, UpdateUserRoleDto } from './dto/admin-user.dto';
import { ChefLegalDto, UpdateChefLegalDto } from './dto/chef-legal.dto';
import { UpdateChefZonesDto } from './dto/admin-chefs.dto';
import { UpdateMeChefProfileDto } from './dto/chef-profile.dto';
import {
  SapProfileDto,
  UpdateMeSapProfileDto,
  UpdateChefPaymentMethodsDto,
  ChefPaymentMethodsDto,
  UpdateSapExternalStatusDto,
} from './dto/sap-profile.dto';
import { UpdateAdminClientDto, UpdateMeProfileDto } from './dto/profile.dto';
import { UpdateChefVerificationDto } from './dto/admin-chef.dto';
import {
  AdminClientDto,
  ChefProfileDto,
  ClerkJwtClaimsDto,
  ClientProfileDto,
  CurrentUserDto,
  MeResponseDto,
  PaginatedAdminClientsDto,
  PaginatedAdminUsersDto,
  UserWithProfileDto,
} from './dto/user-response.dto';
import { UsersService } from './users.service';

@ApiBearerAuth()
@Controller()
@UseGuards(ClerkAuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  private toUserResponse(user: {
    id: string;
    clerkUserId: string;
    email: string;
    fullName: string | null;
    role: UserRole;
  }): {
    id: string;
    clerkUserId: string;
    email: string;
    fullName: string | null;
    role: string;
  } {
    return {
      id: user.id,
      clerkUserId: user.clerkUserId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    };
  }

  @Get('thisUser')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Show what the token says (debugging)',
    description:
      'Decodes the Bearer token and echoes the Clerk ids it carries. Reads nothing from ' +
      'the database, so it is only useful to check that a token is accepted. The app ' +
      'itself should call `GET /me`.',
  })
  @ApiOkResponse({
    type: ClerkJwtClaimsDto,
    description: 'The ids found in the token.',
  })
  @ApiClerkAuthResponses()
  thisUser(@CurrentClerkUser() user: ClerkUser): ClerkJwtClaimsDto {
    return {
      user_id: user.userId,
      session_id: user.sessionId,
      email: user.email,
    };
  }

  @Get('me')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Who am I, and which space do I open?',
    description:
      'Call this right after sign-in. `role` says which space to open: `client`, `chef` ' +
      'or `admin`. For a batch cooker, `chefProfile.isVerified` says whether the space ' +
      'is fully usable (`true`) or browse-only while the candidature is reviewed ' +
      '(`false`). `hasPassword: false` means the account has no password yet (a batch ' +
      'cooker who came in through the emailed link): ask them to choose one.\n\n' +
      'The first call for a new Clerk account also creates its record here, as a client.',
  })
  @ApiOkResponse({
    type: MeResponseDto,
    description: 'The signed-in person.',
  })
  @ApiClerkAuthResponses()
  async me(@CurrentClerkUser() user: ClerkUser): Promise<MeResponseDto> {
    return this.users.currentUser(user.userId, user.email);
  }

  @Get('me/onboarding')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'My getting-started checklist',
    description:
      'LF-0221: the steps a client is invited to take after creating the account, in ' +
      'order — `contact_details`, `address`, `allergies`, `tastes`, `urssaf_dossier`, ' +
      '`first_booking` — each `done` as soon as the data exists. Nothing here blocks: ' +
      '`requiredFor: "menu_validation"` on `allergies` says a menu cannot be validated ' +
      'before it (the fail-closed rule of `PUT /me/profile/allergies`). ' +
      '`urssaf_dossier` (`PUT /me/urssaf-dossier`) is listed only while the immediate ' +
      'advance is offered, with `requiredFor: "immediate_advance"`. The fronts word each step.',
  })
  @ApiOkResponse({
    description: '`completed` out of `total`, and each step.',
    schema: {
      example: {
        steps: [
          { code: 'contact_details', done: true },
          { code: 'address', done: true },
          { code: 'allergies', done: false, requiredFor: 'menu_validation' },
          { code: 'tastes', done: false },
          { code: 'first_booking', done: false },
        ],
        completed: 3,
        total: 6,
        allDone: false,
      },
    },
  })
  @ApiClerkAuthResponses()
  onboarding(@CurrentClerkUser() user: ClerkUser) {
    return this.users.clientOnboarding(user.userId);
  }

  @Get('me/chef-onboarding')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'My batch cooker getting-started checklist',
    description:
      'The steps a batch cooker is invited to take once the dossier is approved, so ' +
      'clients can find and book them, in order — `showcase` (photo and bio), ' +
      '`payouts` (Stripe charges and payouts enabled), `bank_account` (a RIB of the ' +
      'business deposited, being checked or verified; a refused one is to send again), ' +
      '`service_offer` (an active ' +
      'formule), `availability` (weekly hours or an upcoming extra opening), ' +
      '`first_menu` (a published menu) — each `done` as soon as the data exists. ' +
      'Nothing here blocks or publishes: `online` mirrors `isVerified && isActive`, ' +
      'which stays an admin decision. 404 `NOT_A_CHEF` for an account without a ' +
      'batch cooker page. The fronts word each step.',
  })
  @ApiOkResponse({
    description: '`completed` out of `total`, each step, and whether the chef is online.',
    schema: {
      example: {
        steps: [
          { code: 'showcase', done: true },
          { code: 'payouts', done: true },
          { code: 'bank_account', done: true },
          { code: 'service_offer', done: false },
          { code: 'availability', done: false },
          { code: 'first_menu', done: false },
        ],
        completed: 2,
        total: 5,
        allDone: false,
        verified: true,
        online: false,
      },
    },
  })
  @ApiClerkAuthResponses()
  chefOnboarding(@CurrentClerkUser() user: ClerkUser) {
    return this.users.chefOnboarding(user.userId);
  }

  @Get('me/profile')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Get my profile',
    description:
      'The person plus their profile. `profileType` tells which kind `profile` is: ' +
      '`client` (tastes, address, household), `chef` (public batch cooker page), or ' +
      '`none` with `profile: null` for a client who has not filled in the profile yet.\n\n' +
      '`notificationPreferences` is `{ "email": true, "sms": false }` for everyone and ' +
      'cannot be changed: every email is transactional, and SMS does not exist yet.',
  })
  @ApiExtraModels(ClientProfileDto, ChefProfileDto)
  @ApiOkResponse({
    type: UserWithProfileDto,
    description: 'The person and their profile, if any.',
  })
  @ApiClerkAuthResponses()
  meProfile(@CurrentClerkUser() user: ClerkUser): Promise<UserWithProfileDto> {
    return this.users.getProfileByClerkUserId(user.userId);
  }

  @Patch('me/profile')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Fill in or update my client profile',
    description:
      'Saves the client profile: tastes, kitchen notes, address, household; allergies go through ' +
      '`PUT /me/profile/allergies`, with consent. ' +
      'The first call creates it; later calls change only the fields sent. ' +
      '`firstName`, `lastName` and `phone` go to the account itself (and to Clerk for ' +
      'the names). Never changes the role.\n\n' +
      'Example: `{ "dislikes": ["coriandre"], "householdAdults": 2 }` updates those two ' +
      'fields and leaves the rest as it was.',
  })
  @ApiOkResponse({
    type: ClientProfileDto,
    description: 'The saved client profile.',
  })
  @ApiConflictResponse({
    description:
      'This account is a batch cooker. One account holds one kind of profile for now.',
  })
  @ApiGeoResponses()
  @ApiClerkAuthResponses()
  patchMeProfile(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: UpdateMeProfileDto,
  ) {
    return this.users.updateProfileByClerkUserId(user.userId, payload);
  }

  @Get('me/export')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Download my data',
    description:
      'Everything the person gave the platform, for the right of access and portability ' +
      '(RGPD art. 15 and 20): their account, client profile (`null` if never filled in), ' +
      'bookings, quotes and the messages they wrote. Internal ids and payment references ' +
      'are left out. Each export is audited.',
  })
  @ApiOkResponse({
    description: 'The data, newest first except messages, which read in order.',
    example: {
      exportedAt: '2026-10-26T10:00:00.000Z',
      account: {
        email: 'marie@example.com',
        fullName: 'Marie Dupont',
        phone: '+33612345678',
        createdAt: '2026-09-01T08:00:00.000Z',
      },
      clientProfile: {
        allergies: ['peanuts'],
        customAllergies: [],
        addressCity: 'Paris',
        status: 'active',
      },
      bookings: [
        {
          reference: 'LF-2026-0001',
          startsAt: '2026-10-02T09:00:00.000Z',
          status: 'completed',
          amountTtc: 29700,
          chefProfile: { displayName: 'Awa Diallo' },
        },
      ],
      quotes: [
        { reference: 'LF-DEV-2026-0003', title: 'Anniversaire', status: 'quoted' },
      ],
      messages: [
        {
          body: 'Bonjour, à quelle heure arrivez-vous ?',
          createdAt: '2026-10-01T18:00:00.000Z',
        },
      ],
    },
  })
  @ApiClerkAuthResponses()
  exportMyData(@CurrentClerkUser() user: ClerkUser) {
    return this.users.exportMyData(user.userId);
  }

  @Patch('me/chef-profile')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Update my batch cooker page',
    description:
      'Changes what clients see on the batch cooker page: `displayName`, `bio`, `city`, ' +
      '`serviceRadiusKm`, `languages`, plus `firstName`, `lastName` and `phone` on the ' +
      'account. Send ' +
      'only the fields to change.\n\n' +
      'Only for an approved batch cooker: while the candidature is reviewed the account ' +
      'is browse-only. The visibility flags and the SAP route are set at approval and ' +
      'cannot be sent here; the zones have their own route, `PATCH /me/chef-profile/zones`.',
  })
  @ApiOkResponse({
    type: ChefProfileDto,
    description: 'The updated batch cooker page.',
  })
  @ApiForbiddenResponse({
    description: '`CHEF_NOT_VERIFIED`: the candidature is not approved yet.',
  })
  @ApiNotFoundResponse({
    description:
      'This account is not a batch cooker. Becoming one goes through `POST /chef-applications`.',
  })
  @ApiClerkAuthResponses()
  patchMeChefProfile(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: UpdateMeChefProfileDto,
  ) {
    return this.users.updateOwnChefProfile(user.userId, payload);
  }

  @Patch('me/chef-profile/zones')
  @ApiTags(TAGS.me)
  @ApiOperation({
    summary: 'Change my intervention zones',
    description:
      'Replaces every zone, in the shape and with the rules of the candidature’s ' +
      '`interventionZones`: at least one, metropolitan regions only, a `cities` zone ' +
      'names its towns. Journaled. Read them back in `GET /me`, `chefProfile.interventionZones`.\n\n' +
      'Only for an approved batch cooker: until then the zones are the candidature’s.',
  })
  @ApiOkResponse({ description: 'The new zones: `{ interventionZones }`.' })
  @ApiForbiddenResponse({
    description: '`CHEF_NOT_VERIFIED`: the candidature is not approved yet.',
  })
  @ApiNotFoundResponse({ description: 'This account is not a batch cooker.' })
  @ApiUnprocessableEntityResponse({
    description:
      '`VALIDATION_FAILED`: a region outside metropolitan France, or a `cities` zone ' +
      'without a city. `ZONE_CITY_UNKNOWN`: a town is not the commune its INSEE code ' +
      'names in that region (geo.api.gouv.fr).',
  })
  @ApiGeoResponses()
  @ApiClerkAuthResponses()
  patchMeChefZones(
    @CurrentClerkUser() user: ClerkUser,
    @Body() body: UpdateChefZonesDto,
  ) {
    return this.users.updateOwnChefZones(user.userId, body.interventionZones);
  }

  @Get('me/chef-profile/cesu-fee')
  @ApiOperation({
    summary: 'Get the CESU processing fee I would bear',
    description:
      '« Frais de traitement et d’encaissement des CESU », in basis points (`1000` = ' +
      '10 %), at the batch cooker’s tier. Borne by the batch cooker, never by the ' +
      'client, on what is paid in CESU, computed on what is left after the commission. ' +
      'Shown before they accept CESU.',
  })
  @ApiOkResponse({ description: 'The rate.', schema: { example: { feeBps: 1000 } } })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  getMeCesuFee(@CurrentClerkUser() user: ClerkUser) {
    return this.users.getOwnCesuFee(user.userId);
  }

  @Get('me/chef-profile/payment-methods')
  @ApiOperation({
    summary: 'Get the means of payment I take',
    description:
      'Besides the card, always taken once the payout account is ready (`cardReady`), ' +
      'the batch cooker chooses whether they take prefinanced CESU and the immediate ' +
      'advance. A client only sees the methods taken. On by default.',
  })
  @ApiOkResponse({ type: ChefPaymentMethodsDto })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  getMePaymentMethods(@CurrentClerkUser() user: ClerkUser) {
    return this.users.getOwnPaymentMethods(user.userId);
  }

  @Patch('me/chef-profile/payment-methods')
  @ApiOperation({
    summary: 'Choose the means of payment I take',
    description:
      'Turns prefinanced CESU or the immediate advance on or off. Fields omitted are ' +
      'left as they are. A method turned off is no longer offered, on bookings ' +
      'still to pay too. Audited (`chef.payment_methods_changed`).',
  })
  @ApiOkResponse({ type: ChefPaymentMethodsDto })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  patchMePaymentMethods(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: UpdateChefPaymentMethodsDto,
  ) {
    return this.users.updateOwnPaymentMethods(user.userId, payload);
  }

  @Get('me/chef-profile/sap')
  @ApiOperation({
    summary: 'Get my "service à la personne" declaration',
    description:
      "Returns the authenticated chef's `sap_profiles` row, or `null` when they have " +
      'not declared yet. Requires an existing chef profile.',
  })
  @ApiOkResponse({
    type: SapProfileDto,
    description: 'The chef SAP declaration, or `null` when not declared yet.',
  })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  getMeSapProfile(@CurrentClerkUser() user: ClerkUser) {
    return this.users.getSapProfileByClerkUserId(user.userId);
  }

  @Patch('me/chef-profile/sap')
  @ApiOperation({
    summary: 'Declare my "service à la personne" route',
    description:
      'Upserts `sap_profiles` for the authenticated chef. `type_a_nova` requires ' +
      '`novaCode`; `type_b_cooperative` requires `cooperativeName` and ' +
      '`cooperativeMembershipProof`. Fields of the other type are cleared on switch. ' +
      'The URSSAF and CRCESU status fields are not accepted here — they stay ' +
      '`not_started` until those integrations exist, mirroring `isActive`/`isVerified` ' +
      'on the chef profile.',
  })
  @ApiOkResponse({ type: SapProfileDto, description: 'Saved SAP declaration.' })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  patchMeSapProfile(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: UpdateMeSapProfileDto,
  ) {
    return this.users.updateSapProfileByClerkUserId(user.userId, payload);
  }

  @Get('me/chef-profile/legal')
  @ApiOperation({
    summary: 'Get my legal identity',
    description:
      'What clients read about me before booking (CGV art. 3.2), as entered, with ' +
      '`missing`: what they cannot see yet. Nothing blocks a booking meanwhile.',
  })
  @ApiOkResponse({ type: ChefLegalDto })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiClerkAuthResponses()
  getMeChefLegal(@CurrentClerkUser() user: ClerkUser) {
    return this.users.getChefLegal(user.userId);
  }

  @Patch('me/chef-profile/legal')
  @ApiOperation({
    summary: 'Fill in my legal identity',
    description:
      'Name or company name, legal status, SIREN, professional address, VAT regime, ' +
      'insurance and consumer mediator, shown to clients on my page, in the booking ' +
      'recap and in the contract they receive. A field absent is kept, `null` clears it.',
  })
  @ApiOkResponse({ type: ChefLegalDto })
  @ApiConflictResponse({
    description: 'No chef profile yet — complete `PATCH /me/chef-profile` first.',
  })
  @ApiUnprocessableEntityResponse({
    description: '`VALIDATION_FAILED`: the SIREN fails its Luhn key.',
  })
  @ApiClerkAuthResponses()
  patchMeChefLegal(
    @CurrentClerkUser() user: ClerkUser,
    @Body() payload: UpdateChefLegalDto,
  ) {
    return this.users.updateChefLegal(user.userId, payload);
  }

  @Get('admin/users')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'List accounts',
    description:
      'Every role, admins included, newest first, one page at a time: ' +
      `\`?page=2&limit=50\`, ${DEFAULT_PAGE_SIZE} per page by default, ${MAX_PAGE_SIZE} at ` +
      'most. Accounts deleted in Clerk are left out. Each row carries the profile id its ' +
      'admin page expects, `clientProfileId` or `chefProfileId`.',
  })
  @ApiOkResponse({ type: PaginatedAdminUsersDto, description: 'One page of accounts.' })
  @ApiAdminAuthResponses()
  listUsers(@Query() query: PaginationQueryDto) {
    return this.users.listUsers(query);
  }

  @Post('admin/users')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Create an account for someone',
    description:
      'Creates the account with the chosen role, for example a new admin. Without a ' +
      '`password` the account has none, and the person signs in with whatever else Clerk ' +
      'allows, such as an email code. The email is treated as verified.\n\n' +
      'Do not use this to make a batch cooker: they apply through `POST /chef-applications`, ' +
      'which checks their documents.',
  })
  @ApiCreatedResponse({
    type: CurrentUserDto,
    description: 'The new account.',
  })
  @ApiConflictResponse({ description: 'This email already has an account.' })
  @ApiAdminAuthResponses()
  @ApiServiceUnavailableResponse({
    description: 'The server has no Clerk key, so it cannot create accounts.',
  })
  createAdminUser(@Body() payload: CreateAdminUserDto) {
    return this.users.provisionAdminUser({
      email: payload.email,
      password: payload.password,
      firstName: payload.firstName,
      lastName: payload.lastName,
      role: payload.role ? this.users.toUserRole(payload.role) : undefined,
    });
  }

  @Patch('admin/users/:id/role')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: "Change someone's role",
    description:
      'Sets the role to `client`, `chef` or `admin`. The change applies on the next ' +
      'request: roles are read from this API, not from the token. `{id}` is the id ' +
      'returned by `GET /me` (not the Clerk `user_…` id).\n\n' +
      'Setting `chef` does not create a batch cooker page or verify anyone; that is ' +
      'what a candidature does.',
  })
  @ApiParam({
    name: 'id',
    description: 'The account id (`users.id`).',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @ApiOkResponse({
    type: CurrentUserDto,
    description: 'The account with its new role.',
  })
  @ApiNotFoundResponse({ description: 'No account with this id.' })
  @ApiAdminAuthResponses()
  updateUserRole(@Param('id') id: string, @Body() payload: UpdateUserRoleDto) {
    return this.users.updateRole(id, this.users.toUserRole(payload.role));
  }

  @Patch('admin/chefs/:id/verification')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Put a batch cooker online or offline',
    description:
      '`isActive` decides whether clients can book this batch cooker; `isVerified` ' +
      'whether the platform vouches for them.\n\n' +
      '- Taking someone offline (`{ "isActive": false }`) always works.\n' +
      '- Putting someone online needs them verified, else `409 CHEF_NOT_VERIFIED`.\n' +
      '- Verifying someone who applied is done by approving the candidature, where the ' +
      'documents are checked. Here it answers `409 APPLICATION_NOT_APPROVED` until then.\n' +
      '- Withdrawing verification from someone online: send `isActive: false` too.\n\n' +
      '`{id}` is the batch cooker page id (`chefProfile.id`), not the account id.',
  })
  @ApiParam({
    name: 'id',
    description: 'The batch cooker page id (`chefProfile.id` in `GET /me`).',
    example: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
  })
  @ApiOkResponse({
    type: ChefProfileDto,
    description: 'The batch cooker page with its new flags.',
  })
  @ApiConflictResponse({
    description:
      '`APPLICATION_NOT_APPROVED`: approve the candidature instead. ' +
      '`CHEF_NOT_VERIFIED`: an unverified batch cooker cannot go online.',
  })
  @ApiNotFoundResponse({ description: 'No batch cooker page with this id.' })
  @ApiAdminAuthResponses()
  updateChefVerification(
    @Param('id') id: string,
    @Body() payload: UpdateChefVerificationDto,
  ) {
    return this.users.setChefVerification(id, payload);
  }

  @Patch('admin/chefs/:id/sap-external-status')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Admin: set a chef external SAP statuses',
    description:
      'Writes `urssaf_tiers_prestation_status` on the ' +
      "chef's `sap_profiles` row. Same split as `is_verified` / `is_active`: the chef " +
      'declares, an admin habilitates — no self-habilitation. Batch cookers hold no ' +
      'CRCESU affiliation any more: CESU is paid to the platform. `:id` is the chef ' +
      'profile uuid (`chef_profiles.id`); the chef must already have declared a SAP ' +
      'route. Audited, with the status before and after. ' +
      '`GET /admin/chefs/{id}` reads them back.',
  })
  @ApiParam({
    name: 'id',
    description: 'Chef profile uuid (`chef_profiles.id`).',
    example: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
  })
  @ApiOkResponse({ type: SapProfileDto, description: 'SAP profile after the update.' })
  @ApiNotFoundResponse({
    description:
      '`SAP_PROFILE_NOT_FOUND`: no batch cooker with this id, or no SAP route ' +
      'declared yet.',
  })
  @ApiAdminAuthResponses()
  updateSapExternalStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: UpdateSapExternalStatusDto,
    @CurrentClerkUser() user: ClerkUser,
  ) {
    return this.users.setSapExternalStatus(id, payload, user.userId);
  }

  @Get('admin/clients')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'List clients',
    description:
      'Newest first, one page at a time: `?page=2&limit=50`. ' +
      `Pages hold ${DEFAULT_PAGE_SIZE} clients unless \`limit\` says otherwise, ` +
      `${MAX_PAGE_SIZE} at most. \`?activity=dormant\` keeps the clients to win back, ` +
      '`?search=` looks in names and emails. Each row says how many sessions the client ' +
      'had and when the latest was. `meta` says how many match and whether another page ' +
      'follows; `counts` says how many each `activity` would find. `?status=` (CRM status ' +
      'typed by hand) still works but the console no longer shows it.',
  })
  @ApiOkResponse({
    type: PaginatedAdminClientsDto,
    description: 'One page of clients, each with their account.',
  })
  @ApiAdminAuthResponses()
  listClients(@Query() query: ListAdminClientsQueryDto) {
    return this.users.listClients(query);
  }

  @Get('admin/clients/:id')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'Get one client',
    description:
      'The client profile with its account. `{id}` is the client profile id, as listed ' +
      'by `GET /admin/clients`, or the account id a booking gives (`client.id`). Opening an archived (deleted) ' +
      'account is audited.',
  })
  @ApiParam({
    name: 'id',
    description: 'The client profile id.',
    example: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
  })
  @ApiOkResponse({ type: AdminClientDto, description: 'The client.' })
  @ApiNotFoundResponse({
    description: '`CLIENT_NOT_FOUND`: no client profile with this id.',
  })
  @ApiAdminAuthResponses()
  getClient(@Param('id', ParseUUIDPipe) id: string, @CurrentClerkUser() user: ClerkUser) {
    return this.users.getClientById(id, user.userId);
  }

  @Patch('admin/clients/:id')
  @ApiTags(TAGS.adminUsers)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: "Update a client's profile",
    description:
      'Changes tastes, diets, kitchen notes or the CRM `status`, never allergies (for example ' +
      '`{ "status": "vip" }`). Send only the fields to change: a list sent replaces the ' +
      'whole list. `{id}` is the client profile id. Every change is audited with its ' +
      'before and after values.',
  })
  @ApiParam({
    name: 'id',
    description: 'The client profile id.',
    example: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
  })
  @ApiOkResponse({
    type: AdminClientDto,
    description: 'The updated client.',
  })
  @ApiNotFoundResponse({
    description: '`CLIENT_NOT_FOUND`: no client profile with this id.',
  })
  @ApiConflictResponse({
    description: '`ACCOUNT_ARCHIVED`: the account was deleted; its archive is read-only.',
  })
  @ApiAdminAuthResponses()
  updateClient(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() payload: UpdateAdminClientDto,
    @CurrentClerkUser() user: ClerkUser,
  ) {
    return this.users.updateClientById(id, payload, user.userId);
  }
}
