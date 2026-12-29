import { CommunesCatalogService } from '../../integrations/communes-catalog.service';
import { GeoService } from '../../integrations/geo.service';
import { chefCovers, chefInRegion } from './chef-area';

/** The shipped communes and their centres: no network. */
const geo = new GeoService(new CommunesCatalogService());
const chef = (city: string | null, serviceRadiusKm: number, insee: string[] = []) => ({
  city,
  serviceRadiusKm,
  interventionZones: insee.length
    ? [
        {
          regionCode: '93',
          scope: 'cities',
          cities: insee.map((code) => ({ insee: code })),
        },
      ]
    : [],
});
const town = (insee: string) => geo.communeByInsee(insee)!;
const NICE = '06088';
const MOUGINS = '06085';
const MARSEILLE = '13055';

describe('chefCovers: the radius around the batch cooker’s own town (MajorD, 29/12)', () => {
  it('reaches a town nobody wrote down, and stops at the radius', () => {
    expect(chefCovers(geo, chef('Nice', 70, [NICE]), town(MOUGINS))).toBe(true);
    expect(chefCovers(geo, chef('Nice', 10, [NICE]), town(MOUGINS))).toBe(false);
    expect(chefCovers(geo, chef('Nice', 70, [NICE]), town(MARSEILLE))).toBe(false);
  });

  it('crosses a region, and reaches Monaco', () => {
    // Montpellier (76) to Arles (93), about 64 km.
    expect(chefCovers(geo, chef('Montpellier', 80), town('13004'))).toBe(true);
    expect(chefCovers(geo, chef('Nice', 30), town('99138'))).toBe(true);
  });

  it('keeps a town they declared beyond the radius', () => {
    expect(chefCovers(geo, chef('Nice', 10, [MARSEILLE]), town(MARSEILLE))).toBe(true);
  });

  it('always covers their own town, and reads an arrondissement as its town', () => {
    expect(chefCovers(geo, chef('nice ', 1), town(NICE))).toBe(true);
    expect(chefCovers(geo, chef('Marseille 8e', 5), town(MARSEILLE))).toBe(true);
  });

  it('falls back to the declared zones when the town cannot be placed', () => {
    for (const city of [null, '', 'Côte d’Azur']) {
      expect(chefCovers(geo, chef(city, 200, [NICE]), town(NICE))).toBe(true);
      expect(chefCovers(geo, chef(city, 200, [NICE]), town(MOUGINS))).toBe(false);
    }
  });

  it('tells namesakes apart by the towns declared, then by population', () => {
    // Saint-Denis: La Réunion (the most populated) and Seine-Saint-Denis, near Paris.
    const PARIS = '75056';
    const near = {
      ...chef('Saint-Denis', 15, ['93001']),
      interventionZones: [
        { regionCode: '11', scope: 'cities', cities: [{ insee: '93001' }] },
      ],
    };
    expect(chefCovers(geo, near, town(PARIS))).toBe(true);
    expect(chefCovers(geo, chef('Saint-Denis', 15), town(PARIS))).toBe(false);
  });

  it('places a batch cooker in the region of their own town', () => {
    expect(chefInRegion(geo, chef('Nice', 10), '93')).toBe(true);
    expect(chefInRegion(geo, chef('Nice', 10), '11')).toBe(false);
  });
});

describe('the towns a search text designates', () => {
  const names = (text: string) => geo.communesDesignatedBy(text).map((c) => c.nom);

  it('reads a full name, whole first words, or a postcode', () => {
    expect(names('mougins')).toEqual(['Mougins']);
    expect(names('la seyne')).toContain('La Seyne-sur-Mer');
    expect(names('aix')).toContain('Aix-en-Provence');
    expect(names('06250')).toEqual(['Mougins']);
  });

  it('never matches part of a word: the same box searches dishes', () => {
    expect(names('moug')).toEqual([]);
    expect(names('pho')).toEqual([]);
    expect(names('pâtes au saumon')).toEqual([]);
  });
});
