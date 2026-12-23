import { allergies, DISHES, household } from '../domain/fixtures';
import { candidates, type Household } from '../domain/menu.rules';
import { preparedMenu, leftOut } from './prepared-menu.rules';
import {
  groundTastes,
  leftOutSentence,
  likedFirst,
  mayBeRead,
  readMemo,
  refusedBy,
  sourceLabel,
  type Taste,
  type TasteEntry,
  tasteLabel,
} from './taste.rules';
import { parseTastes } from './taste-reader.service';
import { unknownAllergy } from './taste-memory.service';

const KNOWN = [DISHES.dal, DISHES.poulet, DISHES.chili, DISHES.saumon];

const taste = (over: Partial<Taste>): Taste => ({
  id: 'note',
  source: 'memo',
  kind: 'like',
  label: 'Note',
  mealId: null,
  phrase: null,
  rating: null,
  notedOn: new Date('2026-12-15T00:00:00Z'),
  dishName: null,
  chefName: 'Amina B.',
  ...over,
});

const entry = (text: string, over: Partial<TasteEntry> = {}): TasteEntry => ({
  source: 'messages',
  text,
  on: new Date('2026-12-15T10:00:00Z'),
  rating: null,
  memoId: null,
  chefProfileId: 'chef',
  ...over,
});

describe('what a memo says, read without a model', () => {
  const kinds = (text: string) =>
    readMemo(text, KNOWN).map((t) => [t.kind, t.mealId ?? t.phrase, t.label]);

  it.each([
    [
      'Les enfants ont adoré le dal',
      [['like', DISHES.dal.id, 'Les enfants aiment : Dal de lentilles corail']],
    ],
    ['Trop épicé la dernière fois', [['mild', null, 'Moins épicé']]],
    [
      'On n’a pas aimé le saumon',
      [['dislike', DISHES.saumon.id, 'Pas aimé : Saumon, riz et brocoli']],
    ],
    ['Pas de coriandre s’il vous plaît', [['dislike', 'coriandre', 'Pas de coriandre']]],
    ['Plus de légumes', [['like', 'legume', 'Plus de légumes']]],
  ])('%s', (text, expected) => {
    expect(kinds(text)).toEqual(expected);
  });

  it('does not guess: « plus de coriandre » and practical notes teach nothing', () => {
    expect(kinds('Plus de coriandre')).toEqual([]);
    expect(kinds('Le code de l’immeuble a changé')).toEqual([]);
    expect(kinds('Prévoir six boîtes')).toEqual([]);
  });
});

describe('what a model read is checked against the text', () => {
  const raw = (over: object) => ({
    entry: 1,
    kind: 'like',
    label: 'Aime le dal',
    dish: null,
    words: null,
    ...over,
  });

  it('keeps a dish named in the text, and words written in it', () => {
    const entries = [entry('Le dal était super, mais trop de coriandre pour nous')];
    expect(
      groundTastes(
        [
          raw({ dish: DISHES.dal.name }),
          raw({ kind: 'dislike', label: 'pas de coriandre', words: 'coriandre' }),
        ],
        entries,
        KNOWN,
      ).map((t) => [t.kind, t.mealId, t.phrase, t.label]),
    ).toEqual([
      ['like', DISHES.dal.id, null, 'Aime le dal'],
      ['dislike', null, 'coriandre', 'Pas de coriandre'],
    ]);
  });

  it('drops what the text does not say, and an entry that does not exist', () => {
    const entries = [entry('Merci pour hier, à bientôt')];
    const invented = [
      raw({ dish: DISHES.dal.name }),
      raw({ kind: 'dislike', label: 'Pas de poisson', words: 'poisson' }),
      raw({ kind: 'mild', label: 'Moins épicé' }),
      raw({ entry: 7, dish: DISHES.dal.name }),
    ];
    expect(groundTastes(invented, entries, KNOWN)).toEqual([]);
  });

  it('never keeps health, faith or contact details', () => {
    const entries = [entry('Mon mari est diabétique et allergique au poisson, halal')];
    for (const label of [
      'Mari diabétique',
      'Allergique au poisson',
      'Mange halal',
      'Tél. 0612345678',
    ]) {
      expect(
        groundTastes([raw({ kind: 'dislike', label, words: 'poisson' })], entries, KNOWN),
      ).toEqual([]);
    }
  });

  it('refuses an answer that is not the expected JSON, without quoting it', () => {
    expect(() => parseTastes('Sophie aime le dal')).toThrow('Réponse illisible.');
    expect(parseTastes('{"tastes":[{"entry":"1","kind":"like","label":"x"}]}')).toEqual(
      [],
    );
  });
});

describe('an allergy said in passing', () => {
  it('is told apart from the ones the profile already has', () => {
    expect(unknownAllergy('Ma fille est allergique aux arachides', allergies())).toBe(
      true,
    );
    expect(
      unknownAllergy(
        'Ma fille est allergique aux arachides',
        allergies({ allergies: ['peanuts'], allergiesNone: false }),
      ),
    ).toBe(false);
    expect(unknownAllergy('Pas de crevettes, on n’aime pas', allergies())).toBe(false);
  });
});

describe('the tastes in a menu', () => {
  it('says why a dish is there, the memo before the fridge', () => {
    const boost = likedFirst([
      taste({
        source: 'fridge',
        mealId: DISHES.dal.id,
        label: 'Mangé à temps 3 fois sur 3',
      }),
      taste({ mealId: DISHES.dal.id, label: 'Les enfants ont adoré' }),
    ]);
    expect(boost(DISHES.dal).reason).toBe('« les enfants ont adoré », votre mémo');
    expect(boost(DISHES.poulet).points).toBe(0);
    expect(
      likedFirst([taste({ source: 'review', rating: 5, mealId: DISHES.poulet.id })])(
        DISHES.poulet,
      ).reason,
    ).toBe('noté 5 sur 5 dans votre avis');
  });

  it('refuses hot dishes to someone who found one too hot, and says it', () => {
    const mild = taste({ kind: 'mild', source: 'messages', label: 'Moins épicé' });
    expect(refusedBy(DISHES.chili, [mild])).toBe(mild);
    expect(refusedBy(DISHES.dal, [mild])).toBeUndefined();
    expect(leftOutSentence(DISHES.chili.name, mild)).toBe(
      'J’ai écarté Chili sin carne : « moins épicé », dans vos messages avec Amina.',
    );
    expect(sourceLabel(mild)).toBe('Messages avec Amina');
  });
});

describe('the menu prepared on Sunday', () => {
  const now = new Date('2026-12-20T07:00:00Z');
  const pool = [DISHES.poulet, DISHES.dal, DISHES.chili, DISHES.gratin, DISHES.satay].map(
    (dish) => ({
      ...dish,
      publishedAt: new Date(
        dish === DISHES.gratin ? '2026-12-10T09:00:00Z' : '2026-06-01T09:00:00Z',
      ),
    }),
  );
  const cooked = new Set([DISHES.poulet.id, DISHES.dal.id, DISHES.chili.id]);
  const context = { recent: new Set<string>(), cooked, chefName: 'Amina B.', now };

  it('starts with what was liked and ends with a new dish, a reason on each', () => {
    const menu = preparedMenu(pool, 3, {
      ...context,
      household: household({
        tastes: [taste({ mealId: DISHES.dal.id, label: 'Les enfants ont adoré' })],
      }),
    });
    expect(menu).toHaveLength(3);
    expect(menu.map((m) => m.dish.id)).toContain(DISHES.dal.id);
    expect(menu[2].dish.id).toBe(DISHES.gratin.id);
    expect(menu[2].reason).toBe('nouveauté d’Amina');
    expect(menu.every((m) => m.reason)).toBe(true);
  });

  it('never proposes an allergen, whatever was liked', () => {
    const eater: Household = household({
      allergies: allergies({ allergies: ['peanuts'], allergiesNone: false }),
      tastes: [taste({ mealId: DISHES.satay.id, label: 'Adoré' })],
    });
    const safe = candidates(pool, eater) as typeof pool;
    const menu = preparedMenu(safe, 5, { ...context, household: eater });
    expect(menu).toHaveLength(4);
    expect(menu.map((m) => m.dish.id)).not.toContain(DISHES.satay.id);
  });

  it('says which past dish it left out, and stays silent on the others', () => {
    const tastes = [taste({ kind: 'mild', label: 'Moins épicé' })];
    expect(leftOut(pool, household({ tastes }), cooked)).toEqual([
      'J’ai écarté Chili sin carne : « moins épicé », dans votre mémo.',
    ]);
    expect(leftOut(pool, household({ tastes }), new Set())).toEqual([]);
  });
});

describe('tasteLabel', () => {
  const note = {
    label: 'A aimé',
    rating: null,
    source: 'memo' as const,
    dishName: null as string | null,
  };

  it('names the dish the note is about', () => {
    expect(tasteLabel({ ...note, label: 'Pas de coriandre' })).toBe('Pas de coriandre');
    const dal = { ...note, dishName: 'Dal de lentilles' };
    expect(tasteLabel({ ...dal, source: 'fridge' })).toBe(
      'Dal de lentilles : toujours mangé à temps',
    );
    expect(tasteLabel({ ...dal, source: 'review', rating: 5 })).toBe(
      'Dal de lentilles : 5 sur 5',
    );
    expect(tasteLabel({ ...dal, label: 'Les enfants aiment le dal' })).toBe(
      'Les enfants aiment le dal',
    );
  });
});

describe('mayBeRead', () => {
  it('keeps from the model an allergy, health, faith and an address', () => {
    for (const text of [
      'Au fait je suis allergique aux noix de cajou',
      'Ma fille ne supporte pas le lactose',
      'Je suis enceinte, rien de cru',
      'Rien de casher cette fois',
      'Ma nouvelle adresse est rue des Lilas',
    ]) {
      expect(mayBeRead(text)).toBe(false);
    }
  });

  it('lets a taste through', () => {
    expect(mayBeRead('Le dal était parfait, les enfants en redemandent')).toBe(true);
    expect(mayBeRead('Un peu trop épicé pour nous')).toBe(true);
    expect(mayBeRead('Pas de coriandre la prochaine fois')).toBe(true);
  });
});
