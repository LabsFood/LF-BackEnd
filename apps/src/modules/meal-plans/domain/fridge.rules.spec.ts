import { DISHES, dish } from './fixtures';
import {
  fridgeMenu,
  fridgeUse,
  newLeftovers,
  quantityOf,
  rescue,
  takenBy,
} from './fridge.rules';
import type { FridgeItem } from './request.rules';

const item = (
  name: string,
  qty: number | null,
  unit: string | null = 'piece',
): FridgeItem => ({
  name,
  qty,
  unit: qty === null ? null : unit,
});
const line = (name: string, qty: number, unit = 'piece') => ({
  name,
  qty,
  unit,
  aisle: 'x',
});

const tian = dish({
  name: 'Tian de courgettes',
  ingredients: [line('Courgettes', 3), line('Tomates', 400, 'g')],
});
const gratin = dish({
  name: 'Gratin courgettes et œufs',
  ingredients: [line('Courgettes', 1), line('Œufs', 6)],
});
const frittata = dish({
  name: 'Frittata aux courgettes',
  ingredients: [line('Courgettes', 1), line('Œufs', 6)],
});
const curry = dish({
  name: 'Curry de poulet',
  ingredients: [line('Poulet', 400, 'g'), line('Crème', 200, 'ml')],
});
const salade = dish({ name: 'Salade verte', ingredients: [line('Laitue', 1)] });

const FRIDGE = [item('Courgettes', 4), item('Œufs', 6), item('Poulet', 400, 'g')];

describe('fridgeUse', () => {
  it('counts what the scaled recipes take', () => {
    const [courgettes, oeufs, poulet] = fridgeUse([tian], FRIDGE, 4);
    expect(courgettes).toMatchObject({ state: 'part', left: 1 });
    expect(oeufs).toMatchObject({ state: 'none', left: 6 });
    expect(poulet.state).toBe('none');
  });

  it('scales to the people', () => {
    expect(fridgeUse([tian], [item('Courgettes', 6)], 8)[0].state).toBe('all');
  });

  it('compares kilos with grams', () => {
    expect(fridgeUse([curry], [item('Poulet', 0.4, 'kg')], 4)[0].state).toBe('all');
  });

  it('says it does not know rather than guess', () => {
    expect(fridgeUse([curry], [item('Crème', 1, 'pot')], 4)[0].state).toBe('unknown');
  });

  it('is happy with a dish that uses it when no quantity was given', () => {
    expect(fridgeUse([DISHES.poulet], [item('Riz', null)], 4)[0].state).toBe('all');
  });
});

describe('fridgeMenu', () => {
  it('finds the menu that leaves nothing', () => {
    const menu = fridgeMenu([salade, curry, frittata, tian, DISHES.dal], FRIDGE, 3, 4);
    expect(fridgeUse(menu, FRIDGE, 4).every((use) => use.state === 'all')).toBe(true);
  });

  it('gives the same menu twice', () => {
    const pool = [salade, curry, frittata, tian, gratin];
    const names = () => fridgeMenu(pool, FRIDGE, 3, 4).map((d) => d.name);
    expect(names()).toEqual(names());
  });

  it('holds with an empty kitchen of dishes', () => {
    expect(fridgeMenu([], FRIDGE, 4, 4)).toEqual([]);
  });
});

describe('newLeftovers and rescue', () => {
  it('names what a change would leave, and the dish that saves it', () => {
    const before = [frittata, tian, curry];
    const after = [salade, tian, curry];
    const left = newLeftovers(before, after, FRIDGE, 4);
    expect(left.map((u) => [u.item.name, u.left])).toEqual([
      ['Courgettes', 1],
      ['Œufs', 6],
    ]);
    const pair = rescue(after, salade.id, [gratin, frittata, DISHES.dal], FRIDGE, 4);
    expect(pair?.out.name).not.toBe('Salade verte');
    expect(pair?.in.name).toBe('Gratin courgettes et œufs');
  });

  it('is silent when nothing is lost', () => {
    expect(newLeftovers([frittata, tian], [gratin, tian], FRIDGE, 4)).toEqual([]);
  });
});

describe('words', () => {
  it('writes quantities the way people do', () => {
    expect(quantityOf('Courgettes', 1, 'piece')).toBe('1 courgette');
    expect(quantityOf('Courgettes', 2, 'piece')).toBe('2 courgettes');
    expect(quantityOf('Poulet', 400, 'g')).toBe('poulet 400 g');
    expect(quantityOf('Riz', null, null)).toBe('riz');
  });

  it('never says a dish takes more than there is', () => {
    expect(takenBy(tian, [item('Courgettes', 2)], 4)).toEqual(['2 courgettes']);
  });
});
