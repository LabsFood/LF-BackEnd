import {
  allergensToCheck,
  checkIdea,
  entriesText,
  groundPoints,
  mostAsked,
  readable,
  type Said,
} from './insights.rules';

const said = (clientId: string, text: string, over: Partial<Said> = {}): Said => ({
  source: 'message',
  clientId,
  text,
  on: new Date('2026-12-10'),
  rating: null,
  ...over,
});

describe('what the clients say', () => {
  const texts = [
    said('a', 'Le dal était parfait', { source: 'review', rating: 5 }),
    said('a', 'Encore du dal svp'),
    said('b', 'Dal excellent, un peu plus de sauce', { source: 'review', rating: 4 }),
  ];

  it('counts the clients, not the messages, and never trusts a number of the model', () => {
    const points = groundPoints(
      [
        { kind: 'loved', label: 'Le dal de lentilles', entries: [1, 2, 3, 9] },
        { kind: 'improve', label: 'Plus de sauce avec le dal.', entries: [3] },
        { kind: 'asked', label: 'Un plat inventé', entries: [12] },
        { kind: 'nonsense', label: 'Rien', entries: [1] },
      ],
      texts,
      [],
    );
    expect(points).toEqual({
      loved: [{ label: 'Le dal de lentilles', clients: 2 }],
      improve: [{ label: 'Plus de sauce avec le dal', clients: 1 }],
      asked: [],
    });
  });

  it('names nobody and nothing of their health', () => {
    const points = groundPoints(
      [
        { kind: 'loved', label: 'Claire adore le dal', entries: [1] },
        { kind: 'asked', label: 'Des plats sans lactose, allergie', entries: [2] },
      ],
      texts,
      ['Claire'],
    );
    expect(points).toEqual({ loved: [], improve: [], asked: [] });
    expect(readable(said('a', 'Ma fille est allergique aux noix'))).toBe(false);
    expect(readable(said('a', 'Le riz était un peu collant'))).toBe(true);
    expect(entriesText(texts)).toMatch(/^\[1\] Avis, 5 sur 5 : Le dal/);
  });
});

describe('a new recipe', () => {
  it('starts from what several clients ask for', () => {
    const asked = [
      said('a', 'Vous faites du poisson ?'),
      said('b', 'Un plat avec du saumon la prochaine fois'),
      said('b', 'Encore du cabillaud !'),
      said('c', 'Pas de poisson pour nous'),
      said('c', 'Une soupe ce serait bien'),
    ];
    expect(mostAsked(asked, ['Dal de lentilles'])).toMatchObject({
      theme: { key: 'poisson' },
      clients: 2,
    });
    expect(mostAsked(asked.slice(3), [])).toBeNull();
  });

  it('is not a dish already cooked', () => {
    expect(
      checkIdea({ name: 'Dal de lentilles', pitch: '' }, ['Dal aux lentilles']),
    ).toBe(null);
    expect(checkIdea({ name: 'Parmentier de saumon.', pitch: 'Doux' }, [])).toEqual({
      name: 'Parmentier de saumon',
      pitch: 'Doux',
    });
  });

  it('names the allergens to check, even those its words hide', () => {
    expect(
      allergensToCheck('Parmentier de cabillaud, purée au beurre et poireaux').sort(),
    ).toEqual(['fish', 'milk']);
    expect(allergensToCheck('Curry de légumes au lait de coco')).toEqual([]);
  });
});

describe('what one client wrote in a message', () => {
  it('is not repeated as what « clients » say, unless another says it too', () => {
    const message = (clientId: string, text: string): Said => ({
      ...said(clientId, text),
      source: 'message',
    });
    const one = [message('a', 'Un peu plus de sauce svp')];
    const raw = [{ kind: 'improve', label: 'Plus de sauce', entries: [1, 2] }];
    expect(groundPoints(raw, one, []).improve).toEqual([]);
    expect(
      groundPoints(raw, [...one, message('b', 'La sauce manquait')], []).improve,
    ).toEqual([{ label: 'Plus de sauce', clients: 2 }]);
  });
});
