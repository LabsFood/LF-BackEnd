import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { PUBLIC_SHORT_CACHE } from '../../common/http/cache-headers';
import { ApiGeoResponses } from '../../common/swagger/geo-responses';
import { TAGS } from '../../common/swagger/tags';
import { browseTracker } from '../../common/throttling/caller-tracker';
import { CacheService, stableKey } from '../../redis/cache.service';
import { VITRINE_CACHE_PREFIX } from '../../redis/invalidate-vitrine.interceptor';
import {
  ChefShowcaseQueryDto,
  CoveringChefsQueryDto,
  WeekMenusQueryDto,
} from './dto/vitrine.dto';
import { MENU_ID, PUBLIC_DISH_EXAMPLE } from './swagger-examples';
import { VitrineService } from './vitrine.service';

/** How long a public read stays in Redis. */
const VITRINE_TTL_SECONDS = 300;

const CHEF_ID = 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';

const CARD_DISH = {
  ...PUBLIC_DISH_EXAMPLE,
  name: 'Pho Bo',
  description: 'Bouillon de bœuf parfumé, nouilles de riz et herbes fraîches.',
  continent: 'asia',
  country: 'VN',
  portions: 4,
  allergens: ['gluten', 'soy'],
  customAllergens: [],
};

const CHEF_CARD = {
  id: CHEF_ID,
  displayName: 'Ivy Siyaptze',
  city: 'Nice',
  serviceRadiusKm: 30,
  regionCode: '93',
  zones: [
    {
      regionCode: '93',
      regionLabel: "Provence-Alpes-Côte d'Azur",
      scope: 'cities',
      cities: [{ name: 'Nice', insee: '06088' }],
    },
  ],
  badges: ['haccp', 'insured'],
  sessionsDone: 30,
  newcomer: false,
  avatarUrl: `https://photos.labsfood.fr/users/a0eebc99…/avatar/ph_9f2a1c4e7b30d85a61c2e4f7.jpg`,
  acceptsCesu: true,
  rating: 4.8,
  reviewCount: 9,
  languages: ['fr', 'en'],
};

const WEEK_EXAMPLE = {
  week: { start: '2026-09-21', end: '2026-09-27' },
  data: [
    {
      menuId: MENU_ID,
      hasMenu: true,
      chef: CHEF_CARD,
      title: 'Tour du monde en sept plats',
      pitch:
        'Une semaine qui voyage : Vietnam, Sénégal, Tunisie, puis retour en Provence.',
      coveredDiets: ['lactose-free'],
      shoppingIncluded: true,
      sessionFromCents: 15000,
      afterTaxCreditCents: 7500,
      slotsLeft: 2,
      dishes: [CARD_DISH],
    },
  ],
  meta: {
    page: 1,
    limit: 20,
    total: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  },
};

const PUBLIC_MENU = {
  id: MENU_ID,
  title: 'Tour du monde en sept plats',
  pitch: 'Une semaine qui voyage.',
  period: 'week',
  shoppingIncluded: true,
  coveredDiets: ['lactose-free'],
  dishes: [CARD_DISH],
};

const ApiChefIdParam = () =>
  ApiParam({
    name: 'id',
    description: 'The batch cooker id (chef profile).',
    example: CHEF_ID,
  });

/**
 * The public site (FLOW-02 §5). No token: nothing here ever shows a recipe, a
 * draft, a suspended dish, or a batch cooker who is not approved and online.
 */
@Controller()
// Public, so rate-limited per route, and per account or IP. The app's throttler is sized
// for sign-ups (5 an hour): its limits are raised here. As loose as the global limit: one
// visitor going through the weeks was refused (95 times in production, 1-23/12), and
// these reads come from the Redis cache.
@UseGuards(ThrottlerGuard)
@Throttle({ register: { limit: 300, ttl: 60_000, getTracker: browseTracker } })
// `ThrottlerGuard` applies every named limit: without this, `payments` (20 a minute) wins.
@SkipThrottle({ payments: true })
export class PublicVitrineController {
  constructor(
    private readonly vitrine: VitrineService,
    private readonly cache: CacheService,
  ) {}

  /**
   * The same answer for every visitor, so cached five minutes in Redis (a minute in
   * the browser): see docs/caching.md. A write by a batch cooker or an admin drops it
   * (`InvalidateVitrineInterceptor`); a booking is caught by the TTL, and the
   * booking itself always checks the slot again in Postgres.
   */
  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    return this.cache.wrap(VITRINE_CACHE_PREFIX + key, VITRINE_TTL_SECONDS, load);
  }

  @Get('menus/week')
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'List the week’s cooks and their menus',
    description:
      'The `/menu` page: one card per batch cooker for the week, rather than an ' +
      'anonymous list of dishes. Public: no token needed.\n\n' +
      '- Only approved batch cookers who are online, cover the area and are not fully ' +
      'booked. `slotsLeft` is the whole sessions still free that week, from their ' +
      'agenda, at the length of their shortest active offer; `null` means no working ' +
      'hours or no active offer: available on request.\n' +
      '- `hasMenu: false` marks a cook with no menu this week: shown last, with their ' +
      'published dishes.\n' +
      '- `coveredDiets` is what **every** dish satisfies, and `diets` filters on it.\n' +
      '- The order rotates once a month, the same for everyone, so the same cooks are ' +
      'not always first.\n' +
      '- Never a recipe: no ingredients, no steps. No prep or cook time and no ' +
      'calories either; `portions` stays.\n\n' +
      '`avatarUrl` is the profile photo, `null` until the batch cooker adds one. ' +
      '`reviewCount` counts published reviews; `rating` is their average, null below 3 ' +
      '(details on `GET /chefs/{id}/reviews`). `languages` are codes ' +
      'from `GET /referentials/languages`, `[]` until the batch cooker sets them. ' +
      '`acceptsCesu`: the cook takes prefinanced CESU (details on ' +
      '`GET /chefs/{id}/cesu-info`). ' +
      '`sessionFromCents` is the cheapest service offer alone, before commission and ' +
      'without its shopping fee (an option the client can decline at booking).\n\n' +
      'Example: `?week=2026-09-21&region=93&diets=vegetarian&shoppingIncluded=true`.',
  })
  @ApiOkResponse({ description: 'The week and its cards.', example: WEEK_EXAMPLE })
  getWeek(@Query() query: WeekMenusQueryDto) {
    return this.cached(`week:${stableKey(query)}`, () => this.vitrine.week(query));
  }

  @Get('chefs')
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'List the batch cookers who cover a town',
    description:
      'For the custom request form: the client gives the town of the prestation ' +
      'first, then picks among the batch cookers who work there. Approved and online ' +
      'only, going to the commune: it lies within their radius around their own town ' +
      '(as the crow flies), or a zone they declared lists it or its whole region. Names only, sorted by name; a chef fully booked this week is still ' +
      'listed, a request is for any date. Public.\n\n' +
      'The commune is checked against the official base (geo.api.gouv.fr): a town ' +
      'the postcode does not serve is refused, `ADDRESS_CITY_MISMATCH`.\n\n' +
      'Example: `?postalCode=77127&city=Lieusaint`.',
  })
  @ApiOkResponse({
    description: 'The batch cookers covering the town, possibly none.',
    example: { data: [{ id: CHEF_ID, displayName: 'Ivy Siyaptze', city: 'Nice' }] },
  })
  @ApiUnprocessableEntityResponse({
    description:
      '`ADDRESS_CITY_MISMATCH`: the town is not a commune of the postcode; `communes` ' +
      'names those it serves.',
  })
  @ApiGeoResponses()
  listCovering(@Query() query: CoveringChefsQueryDto) {
    return this.vitrine.covering(query);
  }

  @Get('chefs/by-slug/:slug')
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'Get a batch cooker’s showcase by its public address',
    description:
      'The page the site serves at `/menu/{citySlug}/{slug}`, the address a batch ' +
      'cooker shares on their social networks: the public page of `GET /chefs/{id}` ' +
      'plus `weekCard`, the card `GET /menus/week` shows for them this week (null when ' +
      'they have no menu this week). A fully booked batch cooker keeps their page. ' +
      'The slug is the first name and the first three letters of the last name ' +
      '(`camille-rou`), given once and kept. Public.',
  })
  @ApiParam({ name: 'slug', example: 'camille-rou' })
  @ApiOkResponse({
    description: 'The showcase.',
    example: {
      ...CHEF_CARD,
      slug: 'camille-rou',
      citySlug: 'batch-cooker-sur-la-cote-d-azur',
      weekCard: null,
    },
  })
  @ApiNotFoundResponse({
    description: 'No approved, online batch cooker has this address.',
  })
  getBySlug(@Param('slug') slug: string) {
    return this.cached(`slug:${slug}`, () => this.vitrine.bySlug(slug));
  }

  @Get('city-pages')
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'List the city pages',
    description:
      'The pages the site serves at `/menu/{slug}`: the three zone pages (Côte d’Azur, ' +
      'Monaco, Montpellier) always, then one page per town where a batch cooker outside ' +
      'those zones lives. `chefCount` counts the approved, online batch cookers. Filter ' +
      'the week with `GET /menus/week?cityPage={slug}`. `showcases` gives every ' +
      'batch cooker’s address, `/menu/{citySlug}/{slug}`, for the sitemap, and in ' +
      '`cityPages` every page that lists them. `cities` are the towns they declared ' +
      '(not a limit when `wholeRegion`), `radiusKm` the widest radius around the ' +
      'page’s own town, `regionCode` is null for Monaco. Public.',
  })
  @ApiOkResponse({
    description: 'The city pages.',
    example: {
      data: [
        {
          slug: 'batch-cooker-sur-la-cote-d-azur',
          name: 'Côte d’Azur',
          zone: true,
          chefCount: 4,
          regionCode: '93',
          regionLabel: "Provence-Alpes-Côte d'Azur",
          wholeRegion: false,
          cities: ['Nice', 'Antibes', 'Cannes'],
          radiusKm: null,
        },
        {
          slug: 'batch-cooker-a-lyon',
          name: 'Lyon',
          zone: false,
          chefCount: 1,
          regionCode: '84',
          regionLabel: 'Auvergne-Rhône-Alpes',
          wholeRegion: false,
          cities: ['Lyon', 'Villeurbanne'],
          radiusKm: 20,
        },
      ],
      showcases: [
        {
          slug: 'camille-rou',
          citySlug: 'batch-cooker-sur-la-cote-d-azur',
          displayName: 'Camille Roux',
          cityPages: ['batch-cooker-sur-la-cote-d-azur', 'batch-cooker-a-monaco'],
        },
      ],
    },
  })
  listCityPages() {
    return this.cached('city-pages', () => this.vitrine.cityPages());
  }

  @Get('chefs/:id')
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'Get a batch cooker’s public page',
    description:
      'Profile, badges from the documents Lab’s Food validated, the areas covered, ' +
      'the active service offers (book one with `serviceOfferId`), and published ' +
      'dishes and menus. Never a draft, a suspended dish or a recipe. ' +
      '`slotsLeft` counts this week as on the week’s cards. Public.',
  })
  @ApiChefIdParam()
  @ApiOkResponse({
    description: 'The public page.',
    example: {
      ...CHEF_CARD,
      bio: 'Cuisinière depuis douze ans, surtout méditerranéen.',
      slotsLeft: 2,
      sessionFromCents: 15000,
      afterTaxCreditCents: 7500,
      serviceOffers: [
        {
          id: '9c3ebc99-9c0b-4ef8-bb6d-6bb9bd380a99',
          name: 'Session 4 heures',
          description: 'Trois plats de saison, cuisinés chez vous.',
          durationMinutes: 240,
          priceCents: 18000,
          shoppingIncluded: true,
          shoppingFeeCents: 1500,
          mealsIncluded: 3,
          supplements: {
            includedPersons: 2,
            extraPersonCents: 1800,
            includedPortions: 4,
            extraPortionCents: 300,
          },
          clientPriceCents: 19500,
          afterTaxCreditCents: 9750,
          formulaAfterTaxCreditCents: 9000,
          shoppingFeeAfterTaxCreditCents: 750,
        },
      ],
      dishes: [CARD_DISH],
      menus: [PUBLIC_MENU],
    },
  })
  @ApiNotFoundResponse({ description: 'No approved, online batch cooker with this id.' })
  getChef(@Param('id', ParseUUIDPipe) id: string) {
    return this.cached(`chef:${id}`, () => this.vitrine.chef(id));
  }

  @Get('chefs/:id/showcase')
  @ApiTags(TAGS.catalog)
  @ApiOperation({
    summary: 'See which menu a batch cooker shows each week',
    description:
      'Their "Vitrine du mois", for the public page. A week whose menu is not ' +
      'published shows `menu: null`. By default eight weeks from this one; 26 at ' +
      'most. Public.',
  })
  @ApiChefIdParam()
  @ApiOkResponse({
    description: 'The weeks.',
    example: {
      from: '2026-09-28',
      to: '2026-11-16',
      weeks: [
        { weekStart: '2026-09-28', menu: PUBLIC_MENU },
        { weekStart: '2026-10-05', menu: null },
      ],
    },
  })
  @ApiUnprocessableEntityResponse({
    description: '`to` before `from`, or over 26 weeks.',
  })
  @ApiNotFoundResponse({ description: 'No approved, online batch cooker with this id.' })
  getShowcase(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() range: ChefShowcaseQueryDto,
  ) {
    return this.vitrine.showcase(id, range);
  }
}
