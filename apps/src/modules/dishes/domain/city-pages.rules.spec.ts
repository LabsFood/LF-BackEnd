import {
  chefSlugBase,
  freeSlug,
  homeCityPage,
  namesOf,
  onCityPage,
  pageArea,
  slugify,
} from './city-pages.rules';

const towns = (...insee: string[]) => [
  {
    regionCode: 'x',
    scope: 'cities' as const,
    cities: insee.map((code) => ({ insee: code })),
  },
];

describe('city pages', () => {
  it('slugifies French names', () => {
    expect(slugify('Léa Côté-d’Or')).toBe('lea-cote-d-or');
  });

  it('builds the showcase slug from the first name and a trigram', () => {
    expect(chefSlugBase('Camille', 'Roux')).toBe('camille-rou');
    expect(chefSlugBase('Jean-Pierre', 'Le Gall')).toBe('jean-leg');
    expect(chefSlugBase('Ivy', null)).toBe('ivy');
    expect(chefSlugBase('Éloïse', 'Ö')).toBe('eloise-o');
  });

  it('numbers a taken slug', () => {
    expect(freeSlug('camille-rou', new Set())).toBe('camille-rou');
    expect(freeSlug('camille-rou', new Set(['camille-rou', 'camille-rou-2']))).toBe(
      'camille-rou-3',
    );
  });

  it('splits a display name', () => {
    expect(namesOf('Camille Roux')).toEqual({ first: 'Camille', last: 'Roux' });
    expect(namesOf('Shaïna')).toEqual({ first: 'Shaïna', last: null });
  });

  it('files a cook under the zone page that covers her towns', () => {
    expect(homeCityPage({ city: 'Nice', zones: towns('06088') })).toBe(
      'batch-cooker-sur-la-cote-d-azur',
    );
    expect(homeCityPage({ city: 'Lattes', zones: towns('34129') })).toBe(
      'batch-cooker-a-montpellier',
    );
    expect(homeCityPage({ city: 'Monaco', zones: towns('99138') })).toBe(
      'batch-cooker-a-monaco',
    );
    expect(
      homeCityPage({ city: 'Nice', zones: [{ regionCode: '93', scope: 'region' }] }),
    ).toBe('batch-cooker-sur-la-cote-d-azur');
  });

  it('gives a town of its own outside the zones', () => {
    expect(homeCityPage({ city: 'Saint-Étienne', zones: towns('42218') })).toBe(
      'batch-cooker-a-saint-etienne',
    );
    expect(homeCityPage({ city: null, zones: [] })).toBeNull();
  });

  it('lists Côte d’Azur cooks who go to Monaco on the Monaco page', () => {
    const chef = { city: 'Nice', zones: towns('06088', '99138') };
    expect(onCityPage('batch-cooker-a-monaco', chef)).toBe(true);
    expect(onCityPage('batch-cooker-sur-la-cote-d-azur', chef)).toBe(true);
    expect(onCityPage('batch-cooker-a-montpellier', chef)).toBe(false);
  });

  it('matches a town page on the home town', () => {
    const chef = { city: 'Lyon', zones: towns('69123') };
    expect(onCityPage('batch-cooker-a-lyon', chef)).toBe(true);
    expect(onCityPage('batch-cooker-a-paris', chef)).toBe(false);
  });

  describe('the area of a page', () => {
    const chef = (
      city: string,
      regionCode: string,
      cities: [string, string][],
      serviceRadiusKm: number | null = null,
    ) => ({
      city,
      serviceRadiusKm,
      zones: [
        {
          regionCode,
          scope: 'cities' as const,
          cities: cities.map(([insee, name]) => ({ insee, name })),
        },
      ],
    });
    const ivy = chef('Nice', '93', [
      ['06004', 'Antibes'],
      ['83061', 'Fréjus'],
      ['99138', 'Monaco'],
      ['06088', 'Nice'],
    ]);
    const sarah = chef('Fréjus', '93', [
      ['83061', 'Fréjus'],
      ['83118', 'Saint-Raphaël'],
    ]);

    it('lists the declared towns once, the ones they live in first', () => {
      const page = { slug: 'batch-cooker-sur-la-cote-d-azur', name: 'Côte d’Azur' };
      expect(pageArea(page, [ivy, sarah])).toEqual({
        regionCode: '93',
        regionLabel: "Provence-Alpes-Côte d'Azur",
        wholeRegion: false,
        cities: ['Fréjus', 'Nice', 'Antibes', 'Saint-Raphaël'],
        radiusKm: null,
      });
    });

    it('keeps Monaco out of the French regions', () => {
      const page = { slug: 'batch-cooker-a-monaco', name: 'Monaco' };
      expect(pageArea(page, [ivy])).toMatchObject({
        regionCode: null,
        regionLabel: null,
        cities: ['Monaco'],
      });
    });

    it('gives the widest radius of those based in the town', () => {
      const page = { slug: 'batch-cooker-a-bordeaux', name: 'Bordeaux' };
      const bordeaux: [string, string][] = [['33063', 'Bordeaux']];
      expect(
        pageArea(page, [
          chef('Bordeaux', '75', bordeaux, 20),
          chef('BORDEAUX', '75', bordeaux, 35),
          chef('Pau', '75', bordeaux, 200),
        ]),
      ).toMatchObject({ regionCode: '75', cities: ['Bordeaux'], radiusKm: 35 });
    });

    it('says when one of them covers the whole region', () => {
      const page = { slug: 'batch-cooker-a-lyon', name: 'Lyon' };
      const lyon = {
        city: 'Lyon',
        serviceRadiusKm: null,
        zones: [{ regionCode: '84', scope: 'region' as const, cities: [] }],
      };
      expect(pageArea(page, [lyon])).toMatchObject({
        regionLabel: 'Auvergne-Rhône-Alpes',
        wholeRegion: true,
        cities: [],
      });
    });
  });
});
