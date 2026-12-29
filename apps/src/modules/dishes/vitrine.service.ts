import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import {
  BookingStatus,
  ChefDocumentStatus,
  ChefDocumentType,
  ChefProfile,
  MealStatus,
  Prisma,
  ReviewStatus,
} from '../../generated/prisma/client';
import { buildPaginationMeta, resolvePageBounds } from '../../common/dto/pagination.dto';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import { METROPOLITAN_REGIONS } from '../chef-onboarding/domain/chef-onboarding.rules';
import { cesuAccepted } from '../payments/chef-cesu-info';
import {
  OFFER_SUPPLEMENTS_SELECT,
  offerRules,
  shownSupplements,
  supplementRulesInForce,
} from '../bookings/domain/pricing';
import { afterTaxCredit } from '../quotes/domain/quote.rules';
import { publicAverage } from '../reviews/domain/review.rules';
import { PUBLIC_DISH_SELECT, toPublicDish } from './dishes.views';
import {
  coveredDiets,
  foldText,
  InterventionZone,
  parisDay,
  parisMidnight,
  vitrineOrder,
  weekOf,
} from './domain/vitrine.rules';
import { validationFailed } from './domain/content.errors';
import {
  ChefShowcaseQueryDto,
  CoveringChefsQueryDto,
  WeekMenusQueryDto,
} from './dto/vitrine.dto';
import { CHEF_LEGAL_SELECT, publicChefLegalIdentity } from '../users/chef-legal.views';
import { ensureChefSlugs } from './chef-slugs';
import { chefCovers, chefInRegion } from './chef-area';
import {
  homeCityPage,
  onCityPage,
  pageArea,
  ZONE_PAGES,
} from './domain/city-pages.rules';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SHOWCASE_WEEKS = 26;

/** Public badges, derived from documents an admin validated (§5.2). */
const BADGE: Partial<Record<ChefDocumentType, string>> = {
  haccp: 'haccp',
  rc_pro: 'insured',
  ddpp: 'ddpp-declared',
};

/** Only these reach the public site (§5.1): approved, and online. */
const LISTED_CHEF = { isVerified: true, isActive: true };

/** A menu with its dishes in order, without their recipes. */
const PUBLIC_MENU_DISHES = {
  dishes: {
    orderBy: { position: 'asc' },
    select: { meal: { select: PUBLIC_DISH_SELECT } },
  },
} satisfies Prisma.MenuInclude;
type PublicMenu = Prisma.MenuGetPayload<{ include: typeof PUBLIC_MENU_DISHES }>;

/** What choosing and ordering the cooks of a week needs, before any card is built. */
const DIRECTORY_CHEF_FIELDS = {
  id: true,
  displayName: true,
  city: true,
  serviceRadiusKm: true,
  interventionZones: true,
} as const;

/** What the public site reads of a chef profile, and nothing more. */
const PUBLIC_CHEF_FIELDS = {
  id: true,
  displayName: true,
  publicSlug: true,
  city: true,
  // Shown beside the town (« Nice · 30 km »), as the chef sets it in « Ma vitrine ».
  serviceRadiusKm: true,
  bio: true,
  interventionZones: true,
  languages: true,
  // The profile photo is the account's; nothing else of the account is read.
  user: { select: { avatarUrl: true } },
  cesuEnabled: true,
  sapProfile: { select: { acceptsCesu: true } },
  sepaMandate: { select: { status: true } },
} as const;

type PublicChef = Pick<
  ChefProfile,
  | 'id'
  | 'displayName'
  | 'publicSlug'
  | 'city'
  | 'serviceRadiusKm'
  | 'bio'
  | 'interventionZones'
  | 'languages'
  | 'cesuEnabled'
> & {
  user: { avatarUrl: string | null };
  sapProfile: { acceptsCesu: boolean } | null;
  sepaMandate: { status: string } | null;
};

/** An offer alone, as booked: the shopping fee is billed with it when the chef shops. */
const offerClientCents = (offer: {
  priceCents: number;
  shoppingIncluded: boolean;
  shoppingFeeCents: number;
}) => offer.priceCents + (offer.shoppingIncluded ? offer.shoppingFeeCents : 0);

/** A menu's published dishes: a draft or suspended one never shows (§3.4). */
const publishedDishes = (menu: PublicMenu) =>
  menu.dishes.map((d) => d.meal).filter((meal) => meal.status === MealStatus.published);

/**
 * The public site (FLOW-02 §5): the weekly page that lists cooks rather than
 * dishes, and each cook's page. Nothing here needs a token, so nothing here ever
 * returns a recipe, a draft, a suspended dish, or a chef who is not listed.
 */
/** A card's review figures: the average shows from 3 published reviews (FLOW-06). */
function reviewFigures(row?: {
  _count: { _all: number };
  _sum: { rating: number | null };
}) {
  const count = row?._count._all ?? 0;
  return { rating: publicAverage(row?._sum.rating ?? 0, count), reviewCount: count };
}

@Injectable()
export class VitrineService {
  private readonly logger = new Logger(VitrineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: AvailabilityService,
    private readonly geo: GeoService,
  ) {}

  /**
   * The chefs a client can address a custom request to, for the town of the
   * prestation: approved, online, and going there (`chefCovers`). The commune is checked against
   * the official base first, which gives its INSEE code and region. Names only, so
   * the form's list stays light.
   *
   * ponytail: filters every listed chef in memory, like `week`. Move the zone match
   * into SQL when there are thousands of chefs.
   */
  async covering(query: CoveringChefsQueryDto) {
    const commune = await this.geo.assertCommune(query.postalCode, query.city, 'city');
    if (!commune) return { data: [] };

    const chefs = await this.prisma.chefProfile.findMany({
      where: LISTED_CHEF,
      select: {
        id: true,
        displayName: true,
        city: true,
        serviceRadiusKm: true,
        interventionZones: true,
      },
    });
    const data = chefs
      .filter((chef) => chefCovers(this.geo, chef, commune))
      .map(({ id, displayName, city }) => ({ id, displayName, city }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));

    this.logger.debug({
      event: 'vitrine.covering_listed',
      listed: chefs.length,
      covering: data.length,
    });
    return { data };
  }

  /**
   * §5.1. Chefs who cover the area and are not fully booked, then filtered by
   * diets, shopping and text; those with a menu this week first, each group in
   * the month's rotation (PRD). Paginated after ordering, so pages are stable.
   *
   * In two reads (MajorD, 29/12, for 1 000 chefs): what chooses and orders the cooks,
   * light, for everyone; then the whole cards, for the page shown only.
   */
  /**
   * `only` (`?chef=`): one listed chef, kept even when fully booked: his showcase
   * (`GET /chefs/by-slug/{slug}`) shows his card whatever the week holds.
   */
  async week(query: WeekMenusQueryDto, only = query.chef) {
    const week = weekOf(query.week ?? parisDay(new Date()));
    // The showcase is keyed by a DATE; slots are instants, bounded by Paris midnights.
    const start = toDate(week.start);
    const slotsFrom = parisMidnight(week.start);
    const slotsTo = parisMidnight(toDay(new Date(start.getTime() + 7 * DAY_MS)));

    // The town asked for, with its region: the official base knows it.
    const town = query.city
      ? {
          code: query.city,
          codeRegion: this.geo.communeByInsee(query.city)?.codeRegion ?? query.region,
        }
      : null;
    const chefs = (
      await this.prisma.chefProfile.findMany({
        where: { ...LISTED_CHEF, ...(only && { id: only }) },
        select: DIRECTORY_CHEF_FIELDS,
      })
    ).filter(
      (chef) =>
        (!query.region || Boolean(town) || chefInRegion(this.geo, chef, query.region)) &&
        (!town || chefCovers(this.geo, chef, town)) &&
        (!query.cityPage ||
          onCityPage(query.cityPage, { city: chef.city, zones: zonesOf(chef) })),
    );
    const ids = chefs.map((chef) => chef.id);
    const ofChefs = { chefProfileId: { in: ids } };
    const q = foldText(query.q ?? '');
    const diets = query.diets ?? [];
    // The dishes choose the cooks only when a text or a diet is asked for.
    const byDish = Boolean(q) || diets.length > 0;
    const DISH_WORDS = {
      chefProfileId: true,
      status: true,
      name: true,
      dietaryTags: true,
    } as const;

    const started = Date.now();
    const [slotsLeft, showcase, dishWords, shoppers] = await Promise.all([
      // From the agenda: whole free sessions this week (FLOW-02 §5.1).
      this.availability.slotsLeftFor(ids, slotsFrom, slotsTo),
      this.prisma.chefShowcaseWeek.findMany({
        where: { ...ofChefs, weekStart: start },
        select: {
          chefProfileId: true,
          menu: {
            select: {
              status: true,
              title: true,
              shoppingIncluded: true,
              dishes: {
                select: { meal: { select: DISH_WORDS } },
                ...(!byDish && { take: 0 }),
              },
            },
          },
        },
      }),
      byDish
        ? this.prisma.meal.findMany({
            where: { ...ofChefs, status: MealStatus.published },
            select: DISH_WORDS,
          })
        : [],
      query.shoppingIncluded
        ? this.prisma.serviceOffer.findMany({
            where: { ...ofChefs, isActive: true, shoppingIncluded: true },
            select: { chefProfileId: true },
          })
        : [],
    ]);
    const liveMenus = new Map(
      showcase.flatMap((row) =>
        row.menu?.status === MealStatus.published ? [[row.chefProfileId, row.menu]] : [],
      ),
    );
    const ownDishes = groupByChef(dishWords);
    const doesShopping = new Set(shoppers.map((row) => row.chefProfileId));
    // A town within a radius counts too, although nobody wrote its name (29/12).
    const towns = q ? this.geo.communesDesignatedBy(q) : [];

    const wanted = chefs.filter((chef) => {
      // Fully booked drops out; no hours or no offer stays, "on request" (PRD).
      if (slotsLeft.get(chef.id) === 0 && !only) return false;
      const menu = liveMenus.get(chef.id);
      // The week's menu, or one of the chef's offers: the client can book the
      // shopping done either way, and the filter must find this chef.
      if (
        query.shoppingIncluded &&
        !menu?.shoppingIncluded &&
        !doesShopping.has(chef.id)
      ) {
        return false;
      }
      if (!byDish) return true;
      const shown = menu
        ? menu.dishes
            .map((d) => d.meal)
            .filter((meal) => meal.status === MealStatus.published)
        : (ownDishes.get(chef.id) ?? []);
      const covered = coveredDiets(shown.map((dish) => ({ diets: dish.dietaryTags })));
      if (!diets.every((diet) => covered.includes(diet))) return false;
      if (!q) return true;
      // Feedback of 26/11: « Cannes » must find the chef whose zones list Cannes, and
      // « frejus » find Fréjus. The towns and regions of the zones are searched too.
      return (
        [
          chef.displayName,
          chef.city,
          menu?.title,
          ...zoneTexts(zonesOf(chef)),
          ...shown.map((dish) => dish.name),
        ].some((text) => text && foldText(text).includes(q)) ||
        towns.some((commune) => chefCovers(this.geo, chef, commune))
      );
    });
    const ordered = vitrineOrder(
      wanted.map((chef) => ({ chefId: chef.id, hasMenu: liveMenus.has(chef.id) })),
      week.start,
    );
    const bounds = resolvePageBounds(query);
    const page = ordered
      .slice(bounds.skip, bounds.skip + bounds.take)
      .map((card) => card.chefId);
    const data = await this.weekCards(page, start, slotsLeft);

    this.logger.debug({
      event: 'vitrine.week_listed',
      chefs: ids.length,
      shown: page.length,
      ms: Date.now() - started,
    });
    return { week, data, meta: buildPaginationMeta(bounds, ordered.length) };
  }

  /** The full cards of one page, in the order given: the only place dishes are read whole. */
  private async weekCards(
    ids: string[],
    weekStart: Date,
    slotsLeft: Map<string, number | null>,
  ) {
    if (ids.length === 0) return [];
    const [rows, showcase, dishes, extras] = await Promise.all([
      this.prisma.chefProfile.findMany({
        where: { ...LISTED_CHEF, id: { in: ids } },
        select: PUBLIC_CHEF_FIELDS,
      }),
      this.prisma.chefShowcaseWeek.findMany({
        where: { chefProfileId: { in: ids }, weekStart },
        include: { menu: { include: PUBLIC_MENU_DISHES } },
      }),
      this.prisma.meal.findMany({
        where: { chefProfileId: { in: ids }, status: MealStatus.published },
        orderBy: { publishedAt: 'desc' },
        select: PUBLIC_DISH_SELECT,
      }),
      this.cardExtras(ids),
    ]);
    // A listed chef always has a showcase: the first listing names it.
    await ensureChefSlugs(this.prisma, rows);
    const chefs = new Map(rows.map((chef) => [chef.id, chef]));
    const menus = new Map(showcase.map((row) => [row.chefProfileId, row.menu]));
    const ownDishes = groupByChef(dishes);

    return ids.flatMap((id) => {
      const chef = chefs.get(id);
      if (!chef) return [];
      const menu = menus.get(id);
      const live = menu?.status === MealStatus.published ? menu : null;
      const shown = live ? publishedDishes(live) : (ownDishes.get(id) ?? []);
      return [
        {
          menuId: live?.id ?? null,
          hasMenu: Boolean(live),
          chef: extras.chefCard(chef),
          title: live?.title ?? null,
          pitch: live?.pitch ?? null,
          imageUrl: live?.imageUrl ?? null,
          coveredDiets: coveredDiets(shown.map((dish) => ({ diets: dish.dietaryTags }))),
          shoppingIncluded: Boolean(live?.shoppingIncluded) || extras.offersShopping(id),
          ...extras.price(id),
          slotsLeft: slotsLeft.get(id) ?? null,
          dishes: shown.map(toPublicDish),
        },
      ];
    });
  }

  /**
   * A listed chef's showcase by its slug: the public page plus the card of this
   * week, the same `/menus/week` would show, so the site lays out the same menu.
   */
  async bySlug(slug: string) {
    const row = await this.prisma.chefProfile.findFirst({
      where: { ...LISTED_CHEF, publicSlug: slug },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('No batch cooker has this page.');
    const [page, week] = await Promise.all([
      this.chef(row.id),
      this.week({} as WeekMenusQueryDto, row.id),
    ]);
    return { ...page, weekCard: week.data[0] ?? null };
  }

  /**
   * The city pages: the three zone pages, then each town a batch cooker outside
   * them lives in, sorted as the site shows them; and every showcase address.
   */
  async cityPages() {
    const rows = await this.prisma.chefProfile.findMany({
      where: LISTED_CHEF,
      select: {
        id: true,
        displayName: true,
        publicSlug: true,
        city: true,
        interventionZones: true,
        serviceRadiusKm: true,
      },
    });
    const slugs = await ensureChefSlugs(this.prisma, rows);
    const chefs = rows.map((chef) => ({
      slug: slugs.get(chef.id) ?? null,
      displayName: chef.displayName,
      city: chef.city,
      zones: zonesOf(chef),
      serviceRadiusKm: chef.serviceRadiusKm,
    }));
    // Each cook's own page, worked out once: there are as many town pages as towns.
    const homes = new Map(chefs.map((chef) => [chef, homeCityPage(chef)]));
    const isOn = (page: { slug: string; zone: boolean }, chef: (typeof chefs)[number]) =>
      page.zone ? onCityPage(page.slug, chef) : homes.get(chef) === page.slug;
    const towns = new Map<string, string>();
    for (const chef of chefs) {
      const slug = homes.get(chef);
      if (!slug || towns.has(slug) || ZONE_PAGES.some((page) => page.slug === slug)) {
        continue;
      }
      towns.set(slug, chef.city?.trim() || slug.replace(/^batch-cooker-a-/, ''));
    }
    const pages = [
      ...ZONE_PAGES.map(({ slug, name }) => ({ slug, name, zone: true })),
      ...[...towns]
        .map(([slug, name]) => ({ slug, name, zone: false }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    ];
    return {
      data: pages.map((page) => {
        const here = chefs.filter((chef) => isOn(page, chef));
        return { ...page, chefCount: here.length, ...pageArea(page, here) };
      }),
      // Every showcase address, for the site's sitemap, and the pages that list it.
      showcases: chefs.flatMap((chef) => {
        const citySlug = homes.get(chef);
        if (!chef.slug || !citySlug) return [];
        return [
          {
            slug: chef.slug,
            citySlug,
            displayName: chef.displayName,
            cityPages: pages.filter((page) => isOn(page, chef)).map((page) => page.slug),
          },
        ];
      }),
    };
  }

  /** §5.2: a listed chef's public page, with published content only. */
  async chef(id: string) {
    const chef = await this.listedChef(id);
    const week = weekOf(parisDay(new Date()));
    const platform = await supplementRulesInForce(this.prisma);
    const [extras, dishes, menus, slotsLeft, serviceOffers, legal] = await Promise.all([
      this.cardExtras([chef.id]),
      this.prisma.meal.findMany({
        where: { chefProfileId: chef.id, status: MealStatus.published },
        orderBy: { publishedAt: 'desc' },
        select: PUBLIC_DISH_SELECT,
      }),
      this.prisma.menu.findMany({
        where: { chefProfileId: chef.id, status: MealStatus.published },
        include: PUBLIC_MENU_DISHES,
        orderBy: { publishedAt: 'desc' },
      }),
      this.availability.slotsLeftFor(
        [chef.id],
        parisMidnight(week.start),
        parisMidnight(toDay(new Date(toDate(week.start).getTime() + 7 * DAY_MS))),
      ),
      this.prisma.serviceOffer.findMany({
        where: { chefProfileId: chef.id, isActive: true },
        orderBy: [{ priceCents: 'asc' }, { durationMinutes: 'asc' }],
        select: {
          id: true,
          name: true,
          description: true,
          durationMinutes: true,
          priceCents: true,
          shoppingIncluded: true,
          shoppingFeeCents: true,
          mealsIncluded: true,
          ...OFFER_SUPPLEMENTS_SELECT,
        },
      }),
      this.prisma.chefProfile.findUnique({
        where: { id: chef.id },
        select: CHEF_LEGAL_SELECT,
      }),
    ]);
    return {
      ...extras.chefCard(chef),
      // CGV art. 3.2: who the client contracts with, read before booking.
      legalIdentity: legal ? publicChefLegalIdentity(legal) : null,
      slotsLeft: slotsLeft.get(chef.id) ?? null,
      bio: chef.bio,
      ...extras.price(chef.id),
      // The amounts the client reads before booking, signed in or not. The
      // formule alone comes first (MajorD, 02/12): the shopping fee is an option
      // the client can decline, so it gets its own amounts. The tax credit covers
      // both; `clientPriceCents` keeps the total, fee included.
      serviceOffers: serviceOffers.map((offer) => {
        const clientPriceCents = offerClientCents(offer);
        const {
          includedPersons,
          extraPersonCents,
          includedPortions,
          extraPortionCents,
          ...shown
        } = offer;
        return {
          ...shown,
          // What applies, the batch cooker's own or the platform's: never to be merged.
          supplements: shownSupplements(
            offerRules(
              { includedPersons, extraPersonCents, includedPortions, extraPortionCents },
              platform,
            ),
          ),
          clientPriceCents,
          afterTaxCreditCents: afterTaxCredit(clientPriceCents),
          formulaAfterTaxCreditCents: afterTaxCredit(offer.priceCents),
          shoppingFeeAfterTaxCreditCents: offer.shoppingIncluded
            ? afterTaxCredit(offer.shoppingFeeCents)
            : 0,
        };
      }),
      dishes: dishes.map(toPublicDish),
      menus: menus.map(toPublicMenu),
    };
  }

  /** §3.5's public side: the menu a listed chef shows each week, when published. */
  async showcase(id: string, range: ChefShowcaseQueryDto) {
    const chef = await this.listedChef(id);
    const from = weekOf(range.from ?? parisDay(new Date())).start;
    const to = range.to ?? toDay(new Date(toDate(from).getTime() + 7 * 7 * DAY_MS));
    const span = toDate(to).getTime() - toDate(from).getTime();
    if (span < 0) throw validationFailed('`to` is before `from`.');
    if (span > MAX_SHOWCASE_WEEKS * 7 * DAY_MS) {
      throw validationFailed(`Ask for ${MAX_SHOWCASE_WEEKS} weeks at most.`);
    }

    const rows = await this.prisma.chefShowcaseWeek.findMany({
      where: {
        chefProfileId: chef.id,
        weekStart: { gte: toDate(from), lte: toDate(to) },
      },
      include: { menu: { include: PUBLIC_MENU_DISHES } },
      orderBy: { weekStart: 'asc' },
    });
    return {
      from,
      to,
      weeks: rows.map((row) => ({
        weekStart: toDay(row.weekStart),
        menu:
          row.menu && row.menu.status === MealStatus.published
            ? toPublicMenu(row.menu)
            : null,
      })),
    };
  }

  private async listedChef(id: string): Promise<PublicChef> {
    const chef = await this.prisma.chefProfile.findFirst({
      where: { id, ...LISTED_CHEF },
      select: PUBLIC_CHEF_FIELDS,
    });
    if (!chef) throw new NotFoundException('No such batch cooker.');
    return chef;
  }

  /**
   * What a card says about the cook beyond their menu: badges from validated
   * documents, prestations delivered, and the lowest price. Fetched once for all
   * the chefs on the page.
   */
  private async cardExtras(ids: string[]) {
    const [documents, sessions, offers, reviews] = await Promise.all([
      this.prisma.chefDocument.findMany({
        where: {
          chefProfileId: { in: ids },
          type: { in: Object.keys(BADGE) as ChefDocumentType[] },
        },
        orderBy: { version: 'desc' },
        select: { chefProfileId: true, type: true, status: true },
      }),
      this.prisma.booking.groupBy({
        by: ['chefProfileId'],
        where: { chefProfileId: { in: ids }, status: BookingStatus.completed },
        _count: { _all: true },
      }),
      // The internal custom offer is never active, so it never shows here.
      this.prisma.serviceOffer.findMany({
        where: { chefProfileId: { in: ids }, isActive: true },
        select: {
          chefProfileId: true,
          priceCents: true,
          shoppingIncluded: true,
          shoppingFeeCents: true,
        },
      }),
      // Published reviews only: a hidden one leaves the average (CGU art. 9).
      this.prisma.review.groupBy({
        by: ['chefProfileId'],
        where: { chefProfileId: { in: ids }, status: ReviewStatus.published },
        _count: { _all: true },
        _sum: { rating: true },
      }),
    ]);

    // Only the latest version of each document counts, as in the dossier.
    const latest = new Map<string, ChefDocumentStatus>();
    for (const doc of documents) {
      const key = `${doc.chefProfileId}:${doc.type}`;
      if (!latest.has(key)) latest.set(key, doc.status);
    }
    const valid = new Set<ChefDocumentStatus>([
      ChefDocumentStatus.valid,
      ChefDocumentStatus.expiring,
    ]);

    return {
      chefCard: (chef: PublicChef) => {
        const sessionsDone =
          sessions.find((row) => row.chefProfileId === chef.id)?._count._all ?? 0;
        return {
          id: chef.id,
          // The public showcase: `/menu/<citySlug>/<slug>` on the client site.
          slug: chef.publicSlug,
          citySlug: homeCityPage({ city: chef.city, zones: zonesOf(chef) }),
          displayName: chef.displayName,
          city: chef.city,
          serviceRadiusKm: chef.serviceRadiusKm,
          regionCode: zonesOf(chef)[0]?.regionCode ?? null,
          // Every zone, so a card can name them all (03/12): `regionCode` is the first one only.
          zones: publicZones(chef),
          badges: (Object.entries(BADGE) as [ChefDocumentType, string][])
            .filter(([type]) => valid.has(latest.get(`${chef.id}:${type}`)!))
            .map(([, badge]) => badge),
          sessionsDone,
          newcomer: sessionsDone === 0,
          avatarUrl: chef.user.avatarUrl,
          // The NAN itself is on `GET /chefs/{id}/cesu-info`, read before paying.
          acceptsCesu: cesuAccepted(chef.sapProfile, chef.sepaMandate, chef),
          ...reviewFigures(reviews.find((row) => row.chefProfileId === chef.id)),
          languages: chef.languages,
        };
      },
      /** A chef does the shopping in at least one active offer. */
      offersShopping: (chefId: string) =>
        offers.some((row) => row.chefProfileId === chefId && row.shoppingIncluded),
      /**
       * ponytail: the cheapest active service offer, without its shopping fee. The spec wants the
       * client price (chef's net plus commission); the commission lives on the
       * payments branch. Add it here when that lands.
       */
      price: (chefId: string) => {
        // The formule alone (MajorD, 02/12): the shopping fee is an option the
        // client can decline at booking, so a "from" price never carries it.
        const totals = offers
          .filter((row) => row.chefProfileId === chefId)
          .map((row) => row.priceCents);
        const from = totals.length > 0 ? Math.min(...totals) : null;
        return {
          sessionFromCents: from,
          // "Services à la personne": half comes back as a tax credit.
          afterTaxCreditCents: from === null ? null : afterTaxCredit(from),
        };
      },
    };
  }
}

function toPublicMenu(menu: PublicMenu) {
  const dishes = publishedDishes(menu);
  return {
    id: menu.id,
    title: menu.title,
    pitch: menu.pitch,
    imageUrl: menu.imageUrl,
    period: menu.period,
    shoppingIncluded: menu.shoppingIncluded,
    coveredDiets: coveredDiets(dishes.map((dish) => ({ diets: dish.dietaryTags }))),
    dishes: dishes.map(toPublicDish),
  };
}

/** Rows by their chef, each group in the order the rows came. */
function groupByChef<T extends { chefProfileId: string | null }>(rows: readonly T[]) {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) {
    const group = groups.get(row.chefProfileId);
    if (group) group.push(row);
    else groups.set(row.chefProfileId, [row]);
  }
  return groups;
}

/** `chef_profiles.intervention_zones`, as FLOW-01 copies it from the candidature. */
type StoredZone = Omit<InterventionZone, 'cities'> & {
  regionLabel?: string;
  cities?: { insee: string; name?: string }[];
};

function zonesOf(chef: Pick<ChefProfile, 'interventionZones'>): StoredZone[] {
  return Array.isArray(chef.interventionZones)
    ? (chef.interventionZones as unknown as StoredZone[])
    : [];
}

/** A chef's zones as the public reads them, regions and towns in alphabetical order. */
const publicZones = (chef: Pick<ChefProfile, 'interventionZones'>) =>
  zonesOf(chef)
    .map((zone) => ({
      regionCode: zone.regionCode,
      regionLabel: zone.regionLabel ?? null,
      scope: zone.scope,
      cities: (zone.cities ?? [])
        .map((city) => ({ name: city.name, insee: city.insee }))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'fr')),
    }))
    .sort((a, b) =>
      (a.regionLabel ?? a.regionCode).localeCompare(b.regionLabel ?? b.regionCode, 'fr'),
    );

/** The region and the towns of each zone, as the search reads them. */
function zoneTexts(zones: StoredZone[]): string[] {
  return zones
    .flatMap((zone) => [
      zone.regionLabel ??
        METROPOLITAN_REGIONS.find((region) => region.code === zone.regionCode)?.label,
      ...(zone.cities ?? []).map((city) => city.name),
    ])
    .filter((text): text is string => Boolean(text));
}

const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);
