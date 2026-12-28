import type { Line } from '../../dishes/domain/recipes.rules';
import {
  addMissingMarks,
  convert,
  mergePantry,
  type PantryItem,
  pantryMarks,
  readPantry,
  usuallyAtHome,
  withPantry,
} from './pantry.rules';
import { sameProduct } from './words.rules';

const line = (
  name: string,
  qty: number,
  unit: string,
  over: Partial<Line> = {},
): Line => ({
  name,
  qty,
  unit,
  aisle: 'fruits-legumes',
  ...over,
});
const item = (over: Partial<PantryItem> & { name: string }): PantryItem => ({
  unit: '',
  have: true,
  qty: null,
  source: 'client',
  ...over,
});

describe('usuallyAtHome', () => {
  const list = (asked: string[], had: string[]) => ({
    lines: asked.map((name) => ({ name })),
    marks: had.map((name) => ({ name, alreadyHave: true })),
  });

  it('needs two « j’ai déjà », on more than half of the lists that asked', () => {
    expect(
      usuallyAtHome([
        list(['Riz basmati', 'Citron', 'Poulet'], ['Riz basmati', 'Citron']),
        list(['riz basmati', 'Citron'], ['riz basmati']),
        list(['Citron', 'Poulet'], ['Poulet']),
      ]),
    ).toEqual(['Riz basmati']);
  });
});

describe('withPantry', () => {
  it('ticks from the past lists, and the client can untick', () => {
    const lines = [line('Riz basmati', 450, 'g')];
    expect(withPantry(lines, [], ['riz basmati'])[0]).toMatchObject({
      alreadyHave: true,
      toBuyQty: 0,
      haveFrom: 'history',
    });
    expect(
      withPantry(lines, [item({ name: 'Riz basmati', have: false })], ['riz basmati'])[0],
    ).toMatchObject({ alreadyHave: false, toBuyQty: 450, haveFrom: null });
  });

  it('counts a part of it, across units of the same kind only', () => {
    const [part] = withPantry(
      [line('Tomates', 1, 'kg')],
      [item({ name: 'Tomates', qty: 400, unit: 'g', source: 'fridge' })],
    );
    expect(part).toMatchObject({ alreadyHave: false, haveQty: 0.4, toBuyQty: 0.6 });
    // Three pieces against grams: nobody can say it is enough.
    const [unknown] = withPantry(
      [line('Tomates', 400, 'g')],
      [item({ name: 'Tomates', qty: 3, unit: 'piece', source: 'fridge' })],
    );
    expect(unknown).toMatchObject({ alreadyHave: false, haveQty: null, toBuyQty: 400 });
  });

  it('never ticks what the batch cooker brings', () => {
    const [salt] = withPantry(
      [line('Sel', 5, 'g', { providedByChef: true })],
      [item({ name: 'Sel' })],
    );
    expect(salt).toMatchObject({ alreadyHave: false, toBuyQty: 0 });
  });

  it('matches the fridge loosely, never one product for another', () => {
    expect(sameProduct('riz', 'Riz basmati')).toBe(true);
    expect(sameProduct('tomate', 'Tomates')).toBe(true);
    expect(sameProduct('lait', 'Lait de coco')).toBe(false);
    expect(sameProduct('tomate', 'Sauce tomate')).toBe(false);
    expect(sameProduct('pommes', 'Pommes de terre')).toBe(false);
  });
});

describe('from the plan to the list the batch cooker sends', () => {
  it('becomes ordinary marks, which never replace the client’s own', () => {
    const lines = [line('Citron', 2, 'piece'), line('Tomates', 1, 'kg')];
    const prepared = pantryMarks(lines, [
      item({ name: 'Citron' }),
      item({ name: 'Tomates', qty: 400, unit: 'g' }),
    ]);
    expect(prepared).toEqual([
      expect.objectContaining({ name: 'Citron', alreadyHave: true, haveQty: null }),
      expect.objectContaining({ name: 'Tomates', alreadyHave: false, haveQty: 0.4 }),
    ]);
    const own = { ...prepared[0], alreadyHave: false, comment: 'Des bio' };
    expect(addMissingMarks([own], prepared)).toEqual([own, prepared[1]]);
  });

  it('reads back what it stored, skips the rest, and keeps the last answer', () => {
    expect(
      readPantry([{ name: 'Riz', unit: 'g', have: true }, null, { unit: 'g' }]),
    ).toEqual([item({ name: 'Riz', unit: 'g' })]);
    expect(
      mergePantry([item({ name: 'Riz' })], [item({ name: 'riz', have: false })]),
    ).toEqual([item({ name: 'riz', have: false })]);
  });

  it('converts weights and volumes', () => {
    expect(convert(1, 'kg', 'g')).toBe(1000);
    expect(convert(50, 'cl', 'l')).toBe(0.5);
    expect(convert(1, 'piece', 'g')).toBeNull();
  });
});
