import type { ChefProfile } from '../../generated/prisma/client';
import type { Commune } from '../../common/commune.rules';
import type { GeoService } from '../../integrations/geo.service';
import { coversArea, coversCommune, type InterventionZone } from './domain/vitrine.rules';

/**
 * Where a batch cooker goes: the one answer every search and every request reads
 * (MajorD, 29/12). A commune counts when it lies within their radius around their own
 * town, or when a zone they declared covers it. City pages are the exception: they
 * name only what was declared (28/12, `domain/city-pages.rules.ts`).
 *
 * ponytail: judged in memory, a few map reads and one distance per chef. Measured
 * under 5 ms for 1 000 chefs; store the centre on the profile and filter in SQL if
 * the profiles alone ever become slow to read.
 */
type ChefArea = Pick<ChefProfile, 'city' | 'serviceRadiusKm' | 'interventionZones'>;

const zones = (chef: ChefArea): InterventionZone[] =>
  Array.isArray(chef.interventionZones)
    ? (chef.interventionZones as unknown as InterventionZone[])
    : [];

const radiusBase = (chef: ChefArea) => ({
  city: chef.city,
  serviceRadiusKm: chef.serviceRadiusKm,
  declaredTowns: zones(chef).flatMap((zone) => (zone.cities ?? []).map((c) => c.insee)),
});

export function chefCovers(
  geo: GeoService,
  chef: ChefArea,
  commune: Pick<Commune, 'code' | 'codeRegion'>,
): boolean {
  return (
    coversCommune(chef.interventionZones, commune) ||
    geo.withinRadius(radiusBase(chef), commune)
  );
}

/** A whole region: a zone they declared there, or their own town. */
export function chefInRegion(geo: GeoService, chef: ChefArea, region: string): boolean {
  return (
    coversArea(zones(chef), { region }) || geo.homeRegion(radiusBase(chef)) === region
  );
}
