import { readPreferences, suitsDiet } from './diets.rules';
import { ALL_DISHES, allergies, dish, DISHES, household } from './fixtures';
import { dishHas, isHot } from './dish.rules';
import {
  byKeeping,
  candidates,
  dayOf,
  fillMenu,
  mainIngredients,
  positionOf,
  safeFor,
} from './menu.rules';

const names = (dishes: { name: string }[]) => dishes.map((d) => d.name).sort();

describe('safeFor: an allergen never slips into a menu', () => {
  it('proposes nothing until the client answered the allergy question', () => {
    expect(candidates(ALL_DISHES, household({ allergies: null }))).toEqual([]);
    expect(
      candidates(
        ALL_DISHES,
        household({ allergies: allergies({ allergiesDeclaredAt: null }) }),
      ),
    ).toEqual([]);
  });

  it('keeps out every dish holding a declared allergen', () => {
    const home = household({
      allergies: allergies({ allergies: ['peanuts', 'fish'], allergiesNone: false }),
    });
    const found = names(candidates(ALL_DISHES, home));
    expect(found).not.toContain('Poulet satay');
    expect(found).not.toContain('Saumon, riz et brocoli');
    expect(found).toContain('Poulet basquaise');
  });

  it('keeps out a dish whose allergens are not verified, allergy or not', () => {
    expect(safeFor(DISHES.unverified, household())).toBe(false);
  });

  it('reads an allergy the 14 do not cover in the dish’s own words', () => {
    const home = household({
      allergies: allergies({ customAllergies: ['épinards'], allergiesNone: false }),
    });
    expect(safeFor(DISHES.dal, home)).toBe(false);
    expect(safeFor(DISHES.poulet, home)).toBe(true);
  });

  it('counts « Lait » typed as free text as the milk allergen', () => {
    const home = household({
      allergies: allergies({ customAllergies: ['lait'], allergiesNone: false }),
    });
    expect(safeFor(DISHES.gratin, home)).toBe(false);
  });
});

describe('diets', () => {
  it('sorts the profile’s words: diets, words to avoid, the rest reported', () => {
    expect(
      readPreferences(['Végétarien', 'Sans-porc', 'Sans-bœuf', 'Crudivore']),
    ).toEqual({
      diets: ['vegetarian', 'no-pork'],
      avoid: ['boeuf'],
      unchecked: ['Crudivore'],
    });
  });

  it('a vegan dish suits a vegetarian; an unknown one suits nobody’s diet', () => {
    expect(suitsDiet(DISHES.chili, 'vegetarian')).toBe(true);
    expect(suitsDiet(DISHES.poulet, 'vegetarian')).toBe(false);
  });

  it('gluten in the dish breaks « sans gluten », whatever the tag says', () => {
    const claimed = dish({
      name: 'x',
      dietaryTags: ['gluten-free'],
      allergens: ['gluten'],
    });
    expect(suitsDiet(claimed, 'gluten-free')).toBe(false);
  });
});

describe('candidates', () => {
  it('leaves out dislikes and, for a mild household, hot dishes', () => {
    const found = names(
      candidates(ALL_DISHES, household({ avoid: ['brocoli'], spiceLevel: 1 })),
    );
    expect(found).not.toContain('Saumon, riz et brocoli');
    expect(found).not.toContain('Chili sin carne');
  });

  it('answers a wish: vegetarian, fast, with a word or a family', () => {
    expect(
      names(
        candidates(ALL_DISHES, household(), { diets: ['vegetarian'], maxMinutes: 30 }),
      ),
    ).toEqual(['Dal de lentilles corail']);
    expect(names(candidates(ALL_DISHES, household(), { include: ['poisson'] }))).toEqual([
      'Saumon, riz et brocoli',
    ]);
    expect(dishHas(DISHES.dal, 'lentille')).toBe(true);
    expect(isHot(DISHES.chili)).toBe(true);
  });
});

describe('fillMenu', () => {
  const pool = candidates(ALL_DISHES, household());

  it('fills to the count, never twice the same dish, the same way every time', () => {
    const once = fillMenu(pool, 4);
    expect(once).toHaveLength(4);
    expect(new Set(once.map((p) => p.dish.id)).size).toBe(4);
    expect(fillMenu(pool, 4)).toEqual(once);
  });

  it('varies the main ingredient while it can', () => {
    const picked = fillMenu([DISHES.poulet, DISHES.satay, DISHES.dal], 2);
    expect(names(picked.map((p) => p.dish))).not.toEqual([
      'Poulet basquaise',
      'Poulet satay',
    ]);
  });

  it('keeps what the client chose and stops when nothing is left', () => {
    expect(
      fillMenu([DISHES.poulet, DISHES.dal], 5, { kept: [DISHES.poulet] }).map(
        (p) => p.dish.name,
      ),
    ).toEqual(['Dal de lentilles corail']);
  });

  it('says why a favourite is there, and puts last week’s dish last', () => {
    const [first] = fillMenu(pool, 1, { favorites: ['saumon'] });
    expect(first).toMatchObject({ reason: 'Vous aimez : saumon' });
    const all = fillMenu([DISHES.poulet, DISHES.dal], 2, {
      recent: new Set([DISHES.dal.id]),
    });
    expect(all[0].dish.name).toBe('Poulet basquaise');
  });

  it('eats first what keeps the least', () => {
    const order = byKeeping(
      [DISHES.dal, DISHES.saumon, DISHES.poulet].map((d) => ({ dish: d })),
    );
    expect(order.map((o) => o.dish.name)).toEqual([
      'Saumon, riz et brocoli',
      'Poulet basquaise',
      'Dal de lentilles corail',
    ]);
  });
});

describe('days and ingredients shown', () => {
  it('spreads four dishes over the week and finds the one of a day', () => {
    expect([0, 1, 2, 3].map((p) => dayOf(p, 4))).toEqual([
      'lundi',
      'mercredi',
      'jeudi',
      'vendredi',
    ]);
    expect(positionOf('Mercredi', 4)).toBe(1);
    expect(positionOf('mardi', 4)).toBeNull();
    expect(dayOf(0, 9)).toBeNull();
  });

  it('names three ingredients at most, no quantity, none the batch cooker hides', () => {
    expect(mainIngredients(DISHES.poulet)).toEqual(['Poulet', 'Poivrons', 'Tomates']);
    expect(
      mainIngredients({
        ingredients: [
          { name: 'Ingrédient secret', qty: 1, unit: 'g', hiddenFromClient: true },
          { name: 'Sel', qty: 1, unit: 'g' },
          { name: 'Courge', qty: 1, unit: 'kg' },
        ],
      }),
    ).toEqual(['Courge']);
  });
});
