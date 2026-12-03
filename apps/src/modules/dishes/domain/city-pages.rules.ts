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

const coversDepts = (zones: PageZone[], region: string, depts: string[]) =>
  zones.some(
    (zone) =>
      (zone.scope === 'region' && zone.regionCode === region) ||
      (zone.cities ?? []).some((city) => depts.includes(deptOf(city.insee))),
  );

/**
 * The three zone pages, with the towns each one covers. A batch cooker belongs
 * to the first that covers one of his zones; Monaco is served by Côte d’Azur
 * cooks, so it only becomes a home page for one who goes nowhere else.
 */
export const ZONE_PAGES: {
  slug: string;
  name: string;
  covers: (zones: PageZone[]) => boolean;
}[] = [
  {
    slug: 'batch-cooker-sur-la-cote-d-azur',
    name: 'Côte d’Azur',
    covers: (zones) => coversDepts(zones, '93', ['06', '83']),
  },
  {
    slug: 'batch-cooker-a-montpellier',
    name: 'Montpellier',
    covers: (zones) => coversDepts(zones, '76', ['34']),
  },
  {
    slug: 'batch-cooker-a-monaco',
    name: 'Monaco',
    covers: (zones) =>
      zones.some(
        (zone) =>
          (zone.scope === 'region' && zone.regionCode === '93') ||
          (zone.cities ?? []).some((city) => city.insee === MONACO_INSEE),
      ),
  },
];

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
