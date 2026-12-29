import { type LatLon } from './distance';

/**
 * Postcodes and towns against the official commune base (geo.api.gouv.fr). Pure: the
 * lookup is `GeoService`, the decision is here. Shared by every address the API
 * stores — candidature, client profile, bookings, custom requests — and by the
 * candidature's zone towns.
 */

/** A commune as geo.api.gouv.fr returns it: official name, INSEE code, department. */
export interface Commune {
  nom: string;
  code: string;
  codeDepartement: string;
  /** Asked for, but not required: a fixture or an older answer may lack it. */
  codeRegion?: string;
  /** ISO 3166-1 alpha-2 country; absent means France (the official base is French). */
  country?: string;
}

/** A place served that the official base does not hold, with its postcodes. */
export interface OutsideFranceCommune extends Required<Commune> {
  codesPostaux: readonly string[];
  population: number;
  centre: LatLon;
}

/**
 * Places served that are not French communes, so neither in the official base nor in
 * its weekly refresh: added on top of both, never overwritten (MajorD, 2026-12-02).
 *
 * Monaco: 98000 is Monaco, not France. `code` is its INSEE country code (99138, no
 * French commune starts with 99), `codeDepartement` its ISO code. Attached to
 * Provence-Alpes-Côte d'Azur so a batch cooker of the region can cover it, whole
 * region or town by town.
 */
export const COMMUNES_OUTSIDE_FRANCE: readonly OutsideFranceCommune[] = [
  {
    nom: 'Monaco',
    code: '99138',
    codeDepartement: 'MC',
    codeRegion: '93',
    country: 'MC',
    codesPostaux: ['98000'],
    population: 38_367,
    centre: [43.7384, 7.4246],
  },
];

const asCommune = ({
  nom,
  code,
  codeDepartement,
  codeRegion,
  country,
}: OutsideFranceCommune): Commune => ({
  nom,
  code,
  codeDepartement,
  codeRegion,
  country,
});

/** The places outside France a postcode serves: `98000` gives Monaco, a French one none. */
export const outsideFranceByPostcode = (postcode: string): Commune[] =>
  COMMUNES_OUTSIDE_FRANCE.filter((c) => c.codesPostaux.includes(postcode.trim())).map(
    asCommune,
  );

/** The places outside France attached to a region: Monaco for `93`. */
export const outsideFranceByRegion = (regionCode: string): Commune[] =>
  COMMUNES_OUTSIDE_FRANCE.filter((c) => c.codeRegion === regionCode).map(asCommune);

/** The country of a postcode, ISO alpha-2: `MC` for 98000, `FR` otherwise. */
export const countryOfPostcode = (postcode: string | null | undefined): string =>
  (postcode && outsideFranceByPostcode(postcode)[0]?.country) || 'FR';

/** Case, accents, hyphens and apostrophes do not tell two commune names apart. */
export const communeKey = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * The commune a typed town names among those a postcode serves, or `undefined`:
 * `93100` + `Marseille` finds nothing. `communes` comes from the official base
 * (geo.api.gouv.fr), so an unknown postcode serves none.
 */
export function matchCommune(
  city: string,
  communes: readonly Commune[],
): Commune | undefined {
  const key = communeKey(city);
  return communes.find((commune) => communeKey(commune.nom) === key);
}

/** Every postcode outside France served: `98000`. */
export const POSTCODES_OUTSIDE_FRANCE: readonly string[] =
  COMMUNES_OUTSIDE_FRANCE.flatMap((c) => c.codesPostaux);

/**
 * Whether a prestation's address is outside France (Monaco). There, card only
 * (MajorD, 2026-12-02): no immediate advance, no CESU, no tax credit, which are
 * French schemes for a home in France.
 */
export const isOutsideFrance = (postcode: string | null | undefined): boolean =>
  !!postcode && POSTCODES_OUTSIDE_FRANCE.includes(postcode.trim());

/**
 * Card only at this address for this client: outside France (Monaco), unless the
 * client declared being fiscally attached to France (MajorD, 2026-12-06), which opens
 * the advance, CESU and the tax credit again.
 */
export const cardOnlyFor = (
  postcode: string | null | undefined,
  frenchTaxResident: boolean,
): boolean => isOutsideFrance(postcode) && !frenchTaxResident;

/** The 422 a non-card method meets at an address outside France. */
export const CARD_ONLY_OUTSIDE_FRANCE = {
  code: 'CARD_ONLY_OUTSIDE_FRANCE',
  message:
    'In Monaco a prestation is paid by card only, unless the client declared being fiscally attached to France (`frenchTaxResident` on PATCH /me/profile): the immediate advance, CESU and the tax credit are French schemes.',
} as const;
