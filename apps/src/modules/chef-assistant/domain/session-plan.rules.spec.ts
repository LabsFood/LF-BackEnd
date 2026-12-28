import { kitchenView } from '../../users/domain/kitchen.rules';
import { blocksOf, type SessionDish, sessionPlan } from './session-plan.rules';

const dish = (over: Partial<SessionDish>): SessionDish => ({
  id: 'd1',
  name: 'Dal de lentilles',
  steps: [],
  prepTime: 15,
  cookTime: 30,
  equipment: [],
  portions: 4,
  ...over,
});
const step = (text: string, type: string | null, durationMinutes: number | null) => ({
  text,
  type,
  durationMinutes,
});
const gratin = dish({
  id: 'gratin',
  name: 'Gratin de courge',
  equipment: ['Mixeur plongeant', 'Plat à gratin'],
  steps: [
    step('Éplucher la courge', 'preparation', 15),
    step('Enfourner à 180 °C', 'cuisson', 45),
    step('Mettre en boîte', 'mise_en_boite', 5),
  ],
});
const dal = dish({
  id: 'dal',
  steps: [
    step('Émincer les oignons', 'preparation', 10),
    step('Faire revenir', 'cuisson', 5),
    step('Laisser mijoter', 'cuisson', 30),
  ],
});
const booking = {
  startsAt: new Date('2026-12-24T08:00:00Z'),
  endsAt: new Date('2026-12-24T12:00:00Z'),
};
const minuteOf = (at: Date) => (at.getTime() - booking.startsAt.getTime()) / 60_000;

describe('session plan', () => {
  it('makes one block of the steps the hands do, one of each cooking', () => {
    expect(blocksOf(dal).map(({ kind, minutes }) => [kind, minutes])).toEqual([
      ['prep', 15],
      ['hob', 30],
    ]);
  });

  it('starts what takes longest first and cooks one while preparing the other', () => {
    const plan = sessionPlan([dal, gratin], booking, null);
    expect(plan.rows.map((r) => [minuteOf(r.at), r.kind, r.dishId])).toEqual([
      [0, 'prep', 'gratin'],
      [5, 'preheat', null],
      [15, 'oven', 'gratin'],
      [15, 'prep', 'dal'],
      [30, 'hob', 'dal'],
      [60, 'boxes', null],
    ]);
    expect(plan.rows[1].temperature).toBe(180);
    expect(plan).toMatchObject({
      minutes: 80,
      usesOven: true,
      burners: 1,
      overrun: false,
    });
  });

  it('never has the hands on two dishes, nor two heats in the oven', () => {
    const cake = dish({
      id: 'cake',
      name: 'Cake',
      steps: [
        step('Mélanger', 'preparation', 10),
        step('Cuire au four à 160 °C', 'cuisson', 40),
      ],
    });
    const { rows } = sessionPlan([gratin, cake, dal], booking, null);
    const spans = (kind: string) =>
      rows
        .filter((r) => r.kind === kind)
        .map((r) => [minuteOf(r.at), minuteOf(r.at) + r.minutes])
        .sort((a, b) => a[0] - b[0]);
    for (const kind of ['prep', 'oven']) {
      const list = spans(kind);
      list
        .slice(1)
        .forEach(([from], i) => expect(from).toBeGreaterThanOrEqual(list[i][1]));
    }
  });

  it('uses the times of the recipe when its steps give none', () => {
    const plain = dish({
      steps: ['Couper les légumes', 'Laisser mijoter à feu doux'],
      prepTime: 20,
      cookTime: 40,
    });
    expect(blocksOf(plain).map(({ kind, minutes }) => [kind, minutes])).toEqual([
      ['prep', 20],
      ['hob', 40],
    ]);
    expect(blocksOf(dish({ steps: [] })).map((b) => b.minutes)).toEqual([15, 30]);
  });

  it('says what to bring, from what the client has', () => {
    const kitchen = kitchenView({
      kitchenEquipment: ['oven', 'hob'],
      kitchenEquipmentAt: new Date(),
    });
    expect(sessionPlan([gratin, dal], booking, kitchen).bring).toEqual([
      { label: 'Mixeur', why: 'missing' },
      { label: 'Plat à gratin', why: 'unknown' },
      { label: '4 boîtes', why: 'missing' },
      { label: 'Étiquettes', why: 'always' },
    ]);
    const full = kitchenView({
      kitchenEquipment: ['oven', 'hob', 'blender', 'containers'],
      kitchenEquipmentAt: new Date(),
    });
    expect(sessionPlan([gratin], booking, full).bring.map((b) => b.label)).toEqual([
      'Plat à gratin',
      'Étiquettes',
    ]);
  });

  it('warns when the client has no oven, never when they did not say', () => {
    const none = kitchenView({
      kitchenEquipment: ['hob'],
      kitchenEquipmentAt: new Date(),
    });
    expect(sessionPlan([gratin, dal], booking, none).impossible).toEqual([
      { code: 'oven', dishes: ['Gratin de courge'] },
    ]);
    expect(sessionPlan([gratin], booking, null).impossible).toEqual([]);
  });

  it('says when it runs past the slot, and holds with no dish', () => {
    const short = { ...booking, endsAt: new Date('2026-12-24T09:00:00Z') };
    expect(sessionPlan([gratin, dal], short, null).overrun).toBe(true);
    expect(sessionPlan([], booking, null)).toMatchObject({ rows: [], minutes: 0 });
  });
});
