import {
  chefSlugBase,
  freeSlug,
  homeCityPage,
  namesOf,
  onCityPage,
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
});
