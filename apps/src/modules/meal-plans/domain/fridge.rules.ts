import { scale } from '../../dishes/domain/recipes.rules';
import { displayQuantity, UNITS } from '../../dishes/domain/units.rules';
import type { PlanDish } from './dish.rules';
import { convert, type PantryItem } from './pantry.rules';
import type { FridgeItem } from './request.rules';
import { sameProduct, stem, tokens } from './words.rules';

/**
 * « Cuisiner mon frigo »: the menu that uses what is already there, so nothing is left
 * half eaten. Artemis reads the list; what is used and what is left is counted here,
 * from the recipes scaled to the people.
 */

/** `all`: nothing left. `unknown`: used, in a measure we cannot compare. */
export type UseState = 'all' | 'part' | 'none' | 'unknown';

export interface FridgeUse {
  item: FridgeItem;
  state: UseState;
  /** What stays, in the item's unit; null when it cannot be said. */
  left: number | null;
}

interface Need {
  uses: boolean;
  /** In the item's unit; null: used, but not comparable. */
  qty: number | null;
}

function needOf(dish: PlanDish, item: FridgeItem, persons: number): Need {
  const lines = scale(dish.ingredients, dish.portions, persons).filter((line) =>
    sameProduct(item.name, line.name),
  );
  if (!lines.length) return { uses: false, qty: 0 };
  if (item.qty === null) return { uses: true, qty: null };
  let qty = 0;
  for (const line of lines) {
    const same = convert(line.qty, line.unit, item.unit ?? '');
    if (same === null) return { uses: true, qty: null };
    qty += same;
  }
  return { uses: true, qty };
}

export function fridgeUse(
  menu: PlanDish[],
  items: FridgeItem[],
  persons: number,
): FridgeUse[] {
  return items.map((item) => {
    const needs = menu.map((dish) => needOf(dish, item, persons)).filter((n) => n.uses);
    if (!needs.length) return { item, state: 'none', left: item.qty };
    // « Du riz »: no quantity said, a dish that uses it is enough.
    if (item.qty === null) return { item, state: 'all', left: null };
    if (needs.some((need) => need.qty === null)) {
      return { item, state: 'unknown', left: null };
    }
    const used = needs.reduce((sum, need) => sum + (need.qty ?? 0), 0);
    // Under a tenth left is a rounding, not a leftover.
    if (used >= item.qty * 0.9) return { item, state: 'all', left: 0 };
    return { item, state: 'part', left: item.qty - used };
  });
}

const WORTH: Record<UseState, number> = { all: 12, unknown: 9, part: 4, none: 0 };

const worth = (menu: PlanDish[], items: FridgeItem[], persons: number) =>
  fridgeUse(menu, items, persons).reduce((sum, use) => {
    const share =
      use.state === 'part' && use.item.qty ? 1 - (use.left ?? 0) / use.item.qty : 0;
    return sum + WORTH[use.state] + share * 4;
  }, 0);

/**
 * `count` dishes that use the most of it. `pool` comes best liked first: between two
 * menus that use as much, the better liked dishes win.
 */
export function fridgeMenu(
  pool: PlanDish[],
  items: FridgeItem[],
  count: number,
  persons: number,
): PlanDish[] {
  const liking = new Map(
    pool.map((dish, i) => [dish.id, (pool.length - i) / pool.length]),
  );
  const score = (menu: PlanDish[]) =>
    worth(menu, items, persons) +
    menu.reduce((sum, dish) => sum + (liking.get(dish.id) ?? 0) * 0.5, 0);
  const menu: PlanDish[] = [];
  const free = [...pool];
  const best = (options: { menu: PlanDish[]; dish: PlanDish }[]) =>
    options.reduce<{ score: number; dish: PlanDish; menu: PlanDish[] } | null>(
      (top, option) => {
        const value = score(option.menu);
        return !top || value > top.score + 1e-9 ? { ...option, score: value } : top;
      },
      null,
    );
  while (menu.length < count && free.length) {
    const next = best(free.map((dish) => ({ dish, menu: [...menu, dish] })))!;
    menu.push(next.dish);
    free.splice(free.indexOf(next.dish), 1);
  }
  // Two dishes chosen early may together do worse than another pair: try each swap.
  for (let pass = 0; pass < 3; pass += 1) {
    let moved = false;
    for (let at = 0; at < menu.length; at += 1) {
      const current = score(menu);
      const swap = best(
        free.map((dish) => ({ dish, menu: menu.map((d, i) => (i === at ? dish : d)) })),
      );
      if (!swap || swap.score <= current + 1e-9) continue;
      free.splice(free.indexOf(swap.dish), 1, menu[at]);
      menu[at] = swap.dish;
      moved = true;
    }
    if (!moved) break;
  }
  return menu;
}

/** What a change of menu would leave that was used before. */
export function newLeftovers(
  before: PlanDish[],
  after: PlanDish[],
  items: FridgeItem[],
  persons: number,
): FridgeUse[] {
  const rank: Record<UseState, number> = { all: 3, unknown: 2, part: 1, none: 0 };
  const was = fridgeUse(before, items, persons);
  return fridgeUse(after, items, persons).filter(
    (use, i) =>
      rank[use.state] < rank[was[i].state] ||
      (use.state === 'part' &&
        was[i].state === 'part' &&
        (use.left ?? 0) > (was[i].left ?? 0) + 1e-9),
  );
}

/**
 * One more swap that uses what is left, without touching the dish just chosen; null
 * when no dish does.
 */
export function rescue(
  menu: PlanDish[],
  fixed: string,
  pool: PlanDish[],
  items: FridgeItem[],
  persons: number,
): { out: PlanDish; in: PlanDish } | null {
  const now = worth(menu, items, persons);
  let top: { out: PlanDish; in: PlanDish; gain: number } | null = null;
  for (const [at, out] of menu.entries()) {
    if (out.id === fixed) continue;
    for (const dish of pool) {
      if (menu.some((m) => m.id === dish.id)) continue;
      const gain =
        worth(
          menu.map((d, i) => (i === at ? dish : d)),
          items,
          persons,
        ) - now;
      if (gain > 1 && (!top || gain > top.gain)) top = { out, in: dish, gain };
    }
  }
  return top && { out: top.out, in: top.in };
}

const COUNTED = new Set(['piece', 'pièce', '']);
const known = (unit: string) => UNITS.some((u) => u.code === unit);

/** « 2 courgettes », « poulet 400 g », « 0,5 pot de crème », « riz ». */
export function quantityOf(
  name: string,
  qty: number | null,
  unit: string | null,
): string {
  const label = name.charAt(0).toLowerCase() + name.slice(1);
  if (qty === null || unit === null) return label;
  if (COUNTED.has(unit)) {
    const n = Math.max(1, Math.round(qty));
    // The client wrote « 3 courgettes »: one left is « 1 courgette ».
    const words = label.split(' ');
    const single = words.map((word) =>
      tokens(word)[0] === stem(word) ? stem(word) : word,
    );
    return `${n} ${n > 1 ? label : single.join(' ')}`;
  }
  if (!known(unit)) return `${String(qty).replace('.', ',')} ${unit} de ${label}`;
  return `${label} ${displayQuantity(qty, unit)}`;
}

/** What one dish takes from the fridge, in words. */
export function takenBy(dish: PlanDish, items: FridgeItem[], persons: number): string[] {
  return items.flatMap((item) => {
    const need = needOf(dish, item, persons);
    if (!need.uses) return [];
    if (need.qty === null || item.qty === null)
      return [quantityOf(item.name, null, null)];
    return [quantityOf(item.name, Math.min(need.qty, item.qty), item.unit)];
  });
}

/** The fridge as the pantry keeps it, and back. */
export const toPantry = (items: FridgeItem[]): PantryItem[] =>
  items.map((item) => ({
    name: item.name,
    unit: item.unit ?? '',
    have: true,
    qty: item.qty,
    source: 'fridge',
  }));

export const fromPantry = (pantry: PantryItem[]): FridgeItem[] =>
  pantry
    .filter((item) => item.source === 'fridge' && item.have)
    .map(({ name, qty, unit }) => ({ name, qty, unit: qty === null ? null : unit }));
