import { METROPOLITAN_REGIONS } from '../../chef-onboarding/domain/chef-onboarding.rules';
import { type InterventionZone } from './vitrine.rules';

/** Monaco's INSEE country code, as `common/commune.rules.ts` stores it. */
const MONACO_INSEE = '99138';

/**
 * Public showcases and city pages (MajorD, 02/12): each listed batch cooker has
 * a page at `/menu/<city page>/<slug>` on the client site, and each city page
 * lists the batch cookers who go there. Pure rules: names in, slugs out.
 */

/** A stored zone as the vitrine reads it: towns carry their INSEE code. */
export type PageZone = Omit<InterventionZone, 'cities'> & {
  cities?: { insee: string; name?: string }[];
};

/** Lower case, no accents, words joined by single hyphens. */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '-')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A batch cooker's showcase slug: first name, a hyphen, the first three letters
 * of the last name (« Camille Roux » → `camille-rou`). Decision of 02/12. A
 * missing last name leaves the first name alone. Taken once, never changed: a
 * link a batch cooker posted must keep working.
 */
export function chefSlugBase(firstName: string, lastName: string | null): string {
  const first = slugify(firstName).split('-')[0] || 'batch-cooker';
  const tri = slugify(lastName ?? '')
    .replace(/-/g, '')
    .slice(0, 3);
  return tri ? `${first}-${tri}` : first;
}

/** The first free slug: the base, then `-2`, `-3`… */
export function freeSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Splits a display name when the candidature is gone: first and last word. */
export function namesOf(displayName: string): { first: string; last: string | null } {
  const words = displayName.trim().split(/\s+/);
  return {
    first: words[0] ?? '',
    last: words.length > 1 ? words[words.length - 1] : null,
  };
}

/** The département of a town, from its INSEE code (`06088` → `06`, Corsica `2A`). */
const deptOf = (insee: string) => insee.slice(0, 2);

/** One zone page: the region a whole-region batch cooker brings in, and its towns. */
interface ZonePage {
  slug: string;
  name: string;
  /** Whole-region zones that reach the page. Not always the page's own region: Monaco. */
  servedFrom: string;
  /** The region the page is filed under; `null` for Monaco, which is not in France. */
  regionCode: string | null;
  hasTown: (insee: string) => boolean;
}

/**
 * The three zone pages, with the towns each one covers. A batch cooker belongs
 * to the first that covers one of his zones; Monaco is served by Côte d’Azur
 * cooks, so it only becomes a home page for one who goes nowhere else.
 */
export const ZONE_PAGES: (ZonePage & { covers: (zones: PageZone[]) => boolean })[] = (
  [
    {
      slug: 'batch-cooker-sur-la-cote-d-azur',
      name: 'Côte d’Azur',
      servedFrom: '93',
      regionCode: '93',
      hasTown: (insee) => ['06', '83'].includes(deptOf(insee)),
    },
    {
      slug: 'batch-cooker-a-montpellier',
      name: 'Montpellier',
      servedFrom: '76',
      regionCode: '76',
      hasTown: (insee) => deptOf(insee) === '34',
    },
    {
      slug: 'batch-cooker-a-monaco',
      name: 'Monaco',
      servedFrom: '93',
      regionCode: null,
      hasTown: (insee) => insee === MONACO_INSEE,
    },
  ] satisfies ZonePage[]
).map((page) => ({
  ...page,
  covers: (zones) =>
    zones.some(
      (zone) =>
        (zone.scope === 'region' && zone.regionCode === page.servedFrom) ||
        (zone.cities ?? []).some((city) => page.hasTown(city.insee)),
    ),
}));

/**
 * The city page a batch cooker's showcase sits under. Outside the three zones,
 * his own town gets a page (decision of 02/12): `batch-cooker-a-lyon`. `null`
 * when nothing names a town.
 */
export function homeCityPage(chef: {
  city: string | null;
  zones: PageZone[];
}): string | null {
  const zone = ZONE_PAGES.find((page) => page.covers(chef.zones));
  if (zone) return zone.slug;
  const town =
    chef.city?.trim() ||
    chef.zones.flatMap((z) => z.cities ?? []).find((c) => c.name)?.name ||
    '';
  const slug = slugify(town);
  return slug ? `batch-cooker-a-${slug}` : null;
}

/** Whether a batch cooker shows on a city page. */
export function onCityPage(
  slug: string,
  chef: { city: string | null; zones: PageZone[] },
): boolean {
  const zone = ZONE_PAGES.find((page) => page.slug === slug);
  return zone ? zone.covers(chef.zones) : homeCityPage(chef) === slug;
}

/** Where the batch cookers of a page go, as the site says it under the town's name. */
export interface PageArea {
  regionCode: string | null;
  regionLabel: string | null;
  /** One of them covers the whole region: the list of towns is then not a limit. */
  wholeRegion: boolean;
  /** The towns they declared: those they live in first, then the most served. */
  cities: string[];
  /** The widest radius around the page's own town; `null` when none is based there. */
  radiusKm: number | null;
}

/**
 * The area of a city page, from the zones its batch cookers declared (MajorD,
 * 28/12). Never a town guessed from a radius: only what they wrote.
 */
export function pageArea(
  page: { slug: string; name: string },
  chefs: { city: string | null; zones: PageZone[]; serviceRadiusKm: number | null }[],
): PageArea {
  const zonePage = ZONE_PAGES.find((row) => row.slug === page.slug);
  const isBasedIn = (chef: { city: string | null }, town: string) =>
    slugify(chef.city ?? '') === slugify(town);

  // A town outside the zone pages is filed under the region that lists it, else
  // under the first region its batch cookers go to.
  const zones = chefs.flatMap((chef) => chef.zones);
  const ownZone =
    zones.find((zone) =>
      (zone.cities ?? []).some((city) => slugify(city.name ?? '') === slugify(page.name)),
    ) ?? zones[0];
  const regionCode = zonePage ? zonePage.regionCode : (ownZone?.regionCode ?? null);
  const servedFrom = zonePage ? zonePage.servedFrom : regionCode;

  const served = new Map<string, number>();
  for (const chef of chefs) {
    const names = chef.zones
      .flatMap((zone) => zone.cities ?? [])
      .filter((city) => !zonePage || zonePage.hasTown(city.insee))
      .flatMap((city) => (city.name ? [city.name] : []));
    for (const name of new Set(names)) served.set(name, (served.get(name) ?? 0) + 1);
  }
  const lived = (town: string) => (chefs.some((chef) => isBasedIn(chef, town)) ? 1 : 0);
  const cities = [...served.keys()].sort(
    (a, b) =>
      lived(b) - lived(a) || served.get(b)! - served.get(a)! || a.localeCompare(b, 'fr'),
  );

  const radii = chefs
    .filter((chef) => isBasedIn(chef, page.name))
    .map((chef) => chef.serviceRadiusKm ?? 0);
  return {
    regionCode,
    regionLabel:
      METROPOLITAN_REGIONS.find((region) => region.code === regionCode)?.label ?? null,
    wholeRegion: zones.some(
      (zone) => zone.scope === 'region' && zone.regionCode === servedFrom,
    ),
    cities,
    radiusKm: Math.max(0, ...radii) || null,
  };
}
