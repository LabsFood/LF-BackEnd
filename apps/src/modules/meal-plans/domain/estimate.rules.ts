/**
 * What the groceries of a menu usually cost, from the batch cooker's own past receipts.
 * A range, never a price per product, and nothing at all without enough sessions: the
 * groceries stay reimbursed on the real receipt.
 */

export interface PastRun {
  receiptsCents: number;
  /** Portions cooked in that session, all dishes together. */
  portions: number;
  mealIds: string[];
}

export interface Estimate {
  lowCents: number;
  highCents: number;
  /** How many real sessions it is drawn from. */
  sessions: number;
}

export const MIN_SESSIONS = 3;

const quantile = (sorted: number[], q: number) => {
  const at = (sorted.length - 1) * q;
  const [low, high] = [Math.floor(at), Math.ceil(at)];
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
};

const usable = (runs: PastRun[]) =>
  runs.filter((run) => run.receiptsCents > 0 && run.portions > 0);

const range = (runs: PastRun[], portions: number): Estimate => {
  const costs = runs.map((run) => run.receiptsCents / run.portions).sort((a, b) => a - b);
  const low = Math.floor((quantile(costs, 0.25) * portions) / 100) * 100;
  const high = Math.ceil((quantile(costs, 0.75) * portions) / 100) * 100;
  return { lowCents: low, highCents: Math.max(high, low + 100), sessions: runs.length };
};

/** A dish: the sessions that cooked it when there are enough, else all of them. */
export function dishEstimate(
  runs: PastRun[],
  mealId: string,
  portions: number,
): Estimate | null {
  const all = usable(runs);
  if (all.length < MIN_SESSIONS || portions <= 0) return null;
  const own = all.filter((run) => run.mealIds.includes(mealId));
  return range(own.length >= MIN_SESSIONS ? own : all, portions);
}

/** The whole menu, at `persons` portions a dish. */
export function menuEstimate(
  runs: PastRun[],
  mealIds: string[],
  persons: number,
): Estimate | null {
  const dishes = mealIds.map((id) => dishEstimate(runs, id, persons));
  if (!dishes.length || dishes.some((d) => d === null)) return null;
  const known = dishes as Estimate[];
  return {
    lowCents: known.reduce((sum, d) => sum + d.lowCents, 0),
    highCents: known.reduce((sum, d) => sum + d.highCents, 0),
    sessions: usable(runs).length,
  };
}

/** The menu holds in the budget: its usual high end does. Unknown: null. */
export const withinBudget = (estimate: Estimate | null, budgetCents: number) =>
  estimate ? estimate.highCents <= budgetCents : null;

/**
 * The fewest swaps that bring the menu under the budget: the dish that costs the most
 * for one that costs less, until it holds. Null without an estimate; `fits` false when
 * the batch cooker's dishes cannot hold in it.
 */
export function swapsForBudget<T extends { id: string }>(
  runs: PastRun[],
  menu: T[],
  pool: T[],
  persons: number,
  budgetCents: number,
): { swaps: { out: T; in: T }[]; fits: boolean } | null {
  const high = (id: string) => dishEstimate(runs, id, persons)?.highCents ?? null;
  if (menu.some((dish) => high(dish.id) === null)) return null;
  const now = menu.map((dish) => ({ out: dish, dish, cost: high(dish.id)! }));
  const free = pool
    .filter((dish) => !menu.some((m) => m.id === dish.id))
    .map((dish) => ({ dish, cost: high(dish.id)! }));
  const total = () => now.reduce((sum, row) => sum + row.cost, 0);
  for (let turn = 0; turn < menu.length && total() > budgetCents; turn += 1) {
    const dearest = now
      .filter((row) => row.out === row.dish)
      .sort((a, b) => b.cost - a.cost)[0];
    if (!dearest) break;
    const over = total() - budgetCents;
    // The best-liked dish that is cheap enough, else the cheapest of all.
    const enough = free.find((row) => dearest.cost - row.cost >= over);
    const next = enough ?? [...free].sort((a, b) => a.cost - b.cost)[0];
    if (!next || next.cost >= dearest.cost) break;
    dearest.dish = next.dish;
    dearest.cost = next.cost;
    free.splice(free.indexOf(next), 1);
  }
  return {
    swaps: now
      .filter((row) => row.dish !== row.out)
      .map((r) => ({ out: r.out, in: r.dish })),
    fits: total() <= budgetCents,
  };
}
