import {
  asksToRemoveAllergy,
  findAllergens,
  isEmptyRequest,
  parseRequest,
  quickRequest,
  readFridge,
  withModelAllergies,
} from './request.rules';

describe('findAllergens: an allergen named is never lost', () => {
  it.each([
    ['Sans arachide', ['peanuts']],
    ['Enlève tout ce qui contient des arachides', ['peanuts']],
    ['Mon fils est allergique aux noisettes et aux œufs', ['eggs', 'nuts']],
    ['intolérante au lactose', ['milk']],
    ['Je suis cœliaque', ['gluten']],
    ['Mes allergies :\nlait\ncéleri', ['milk', 'celery']],
    ['pas de crevettes, on ne supporte pas', ['crustaceans']],
    ['Retire tout ce qui contient du poisson', ['fish']],
    ['Allergique aux œufs, et lundi je voudrais du poisson', ['eggs']],
    ['Je voudrais du poisson et mon fils est allergique aux œufs', ['eggs']],
    ['Le lait et les œufs, il est allergique', ['eggs', 'milk']],
    ['Mes allergies : lait, céleri. Je voudrais du poisson', ['milk', 'celery']],
    [
      'Je voudrais un menu sans lait, sans noix et sans gluten',
      ['gluten', 'milk', 'nuts'],
    ],
  ])('%s', (message, codes) => {
    expect(findAllergens(message).codes.sort()).toEqual([...codes].sort());
  });

  it('does not take what comes after for an allergy', () => {
    const found = findAllergens('Allergique au kiwi, et lundi je voudrais du végétarien');
    expect(found).toMatchObject({ codes: [], custom: ['kiwi'] });
  });

  it('takes an allergy the 14 do not cover in the client’s words', () => {
    expect(findAllergens('Ma fille est allergique au kiwi')).toEqual({
      codes: [],
      custom: ['kiwi'],
      tasteOnly: [],
    });
  });

  it('tells a taste from an allergy, and says so', () => {
    expect(findAllergens('pas de poisson cette semaine')).toEqual({
      codes: [],
      custom: [],
      tasteOnly: ['fish'],
    });
  });

  it('does not read an allergy where there is none', () => {
    for (const message of [
      'quelque chose avec du lait de coco',
      'un curry sans lait de coco',
      'le dal contient du lait ?',
      'du poisson une fois',
      'Mercredi végétarien',
      'une laitue sans tomate',
    ]) {
      expect(findAllergens(message)).toEqual({ codes: [], custom: [], tasteOnly: [] });
    }
  });

  it('adds what the model read to what the words gave, never less', () => {
    const found = findAllergens('allergique aux arachides');
    expect(withModelAllergies(found, []).codes).toEqual(['peanuts']);
    expect(withModelAllergies(found, ['sésame', 'fraise'])).toEqual({
      codes: ['peanuts', 'sesame'],
      custom: ['fraise'],
      tasteOnly: [],
    });
  });

  it('hears a request to take an allergy away: only the profile does it', () => {
    expect(asksToRemoveAllergy('Je ne suis plus allergique aux arachides')).toBe(true);
    expect(asksToRemoveAllergy('enlève mon allergie au lait')).toBe(true);
    expect(asksToRemoveAllergy('Enlève tout ce qui contient des arachides')).toBe(false);
  });
});

describe('quickRequest: the suggestions need no model', () => {
  it('reads a day and a diet', () => {
    expect(quickRequest('Mercredi végétarien')?.changes).toEqual([
      { action: 'replace', day: 'mercredi', dish: null, want: { diets: ['vegetarian'] } },
    ]);
  });
  it('reads « plus rapide », people and a groceries budget', () => {
    expect(quickRequest('Plus rapide')?.changes[0].want).toEqual({ maxMinutes: -1 });
    expect(quickRequest('4 personnes')?.persons).toBe(4);
    expect(quickRequest('Courses ≤ 45 €')?.groceriesBudgetCents).toBe(4500);
  });
  it('leaves the rest to the model', () => {
    expect(quickRequest('un truc sympa pour mercredi')).toBeNull();
    expect(quickRequest('Sans gluten')).toBeNull();
  });
});

describe('parseRequest', () => {
  const want = {
    diets: [],
    include: [],
    exclude: [],
    maxMinutes: null,
    mild: false,
    forKids: false,
  };
  const answer = (over: object) =>
    JSON.stringify({
      changes: [],
      wishes: [],
      wholeText: null,
      whole: want,
      fridge: [],
      persons: null,
      groceriesBudgetEuros: null,
      faster: false,
      allergies: [],
      ...over,
    });

  it('keeps only what it knows, within bounds', () => {
    const { request } = parseRequest(
      answer({
        changes: [
          { action: 'delete_everything', day: null, dish: null, want },
          {
            action: 'replace',
            day: 'lundi',
            dish: null,
            want: { ...want, diets: ['x'] },
          },
        ],
        persons: 5000,
      }),
    );
    expect(request.changes).toHaveLength(1);
    expect(request.changes[0].want.diets).toEqual([]);
    expect(request.persons).toBeNull();
  });

  it('an unreadable answer never quotes what the client wrote', () => {
    expect(() => parseRequest('allergique aux arachides')).toThrow('Réponse illisible.');
    expect(isEmptyRequest(parseRequest(answer({})).request)).toBe(true);
  });

  it('reads a fridge once per product, with a unit when there is a quantity', () => {
    expect(
      readFridge([
        { name: 'Courgettes', qty: 2, unit: null },
        { name: 'courgette', qty: 1, unit: 'piece' },
        { name: 'Feta', qty: null, unit: 'g' },
        { name: '' },
      ]),
    ).toEqual([
      { name: 'Courgettes', qty: 2, unit: 'piece' },
      { name: 'Feta', qty: null, unit: null },
    ]);
  });
});
