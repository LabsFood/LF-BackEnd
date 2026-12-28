import type { ClientMark } from '../../shopping-lists/domain/shopping-list.rules';
import { fold, type Line, lineKey } from '../../dishes/domain/recipes.rules';
import {
  displayQuantity,
  roundForDisplay,
  unitFromText,
} from '../../dishes/domain/units.rules';
import { sameProduct } from './words.rules';

/**
 * What is already in the client's kitchen when they prepare a menu. Three origins:
 * ticked by hand, ticked every other week (`history`), or read from their fridge
 * (`fridge`). It becomes ordinary marks once the batch cooker sends the list.
 */
export type PantrySource = 'client' | 'history' | 'fridge';

export interface PantryItem {
  name: string;
  unit: string;
  /** False: the client unticked a product we had ticked for them. */
  have: boolean;
  /** How much, in `unit`; null: all that is needed. */
  qty: number | null;
  source: PantrySource;
}

export const MAX_PANTRY = 60;

/** Reads what is stored; anything not shaped like an item is skipped. */
export function readPantry(raw: unknown): PantryItem[] {
  return (Array.isArray(raw) ? raw : []).flatMap((item) => {
    const value = (item ?? {}) as Record<string, unknown>;
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    if (!name) return [];
    const qty = Number(value.qty);
    return [
      {
        name,
        unit: typeof value.unit === 'string' ? value.unit : '',
        have: value.have !== false,
        qty: value.qty != null && Number.isFinite(qty) && qty > 0 ? qty : null,
        source: (['client', 'history', 'fridge'] as const).includes(
          value.source as PantrySource,
        )
          ? (value.source as PantrySource)
          : 'client',
      },
    ];
  });
}

export const samePantryLine = (a: { name: string }, b: { name: string }) =>
  fold(a.name) === fold(b.name);

/** The new answers over the old ones, product by product. */
export function mergePantry(current: PantryItem[], next: PantryItem[]): PantryItem[] {
  const kept = current.filter((item) => !next.some((n) => samePantryLine(n, item)));
  return [...kept, ...next].slice(-MAX_PANTRY);
}

/** One past list: what it asked for, and what the client said they had. */
export interface PastList {
  lines: { name: string }[];
  marks: { name: string; alreadyHave: boolean }[];
}

/**
 * What the household always has: said « j'ai déjà » on two past lists at least, and on
 * more than half of those that asked for it.
 */
export function usuallyAtHome(past: PastList[]): string[] {
  const seen = new Map<string, { name: string; asked: number; had: number }>();
  for (const list of past) {
    const had = new Set(list.marks.filter((m) => m.alreadyHave).map((m) => fold(m.name)));
    for (const key of new Set(list.lines.map((line) => fold(line.name)))) {
      const name = list.lines.find((line) => fold(line.name) === key)!.name;
      const row = seen.get(key) ?? { name, asked: 0, had: 0 };
      row.asked += 1;
      if (had.has(key)) row.had += 1;
      seen.set(key, row);
    }
  }
  return [...seen.values()]
    .filter((row) => row.had >= 2 && row.had * 2 > row.asked)
    .map((row) => row.name);
}

const WEIGHT: Record<string, number> = { g: 1, kg: 1000 };
const VOLUME: Record<string, number> = { ml: 1, cl: 10, l: 1000 };

/** `qty` of `from`, in `to`; null when the two do not measure the same thing. */
export function convert(qty: number, from: string, to: string): number | null {
  const [a, b] = [unitFromText(from) ?? from, unitFromText(to) ?? to];
  if (a === b) return qty;
  for (const family of [WEIGHT, VOLUME]) {
    if (a in family && b in family) return (qty * family[a]) / family[b];
  }
  return null;
}

export type PantryLine = Line & {
  alreadyHave: boolean;
  /** What they have of it, below the need, in the line's unit. */
  haveQty: number | null;
  toBuyQty: number;
  haveFrom: PantrySource | null;
  /** « 0,5 pot chez vous »: at home, in a measure the recipe does not use. */
  haveNote: string | null;
};

/**
 * Each line of the list with what is at home. The client's own word wins over the
 * fridge, and the fridge over habits. A quantity we cannot compare (« 2 courgettes »
 * against 300 g) never counts as « all of it ».
 */
export function withPantry(
  lines: Line[],
  pantry: PantryItem[],
  usual: string[] = [],
): PantryLine[] {
  const find = (line: Line) => {
    const exact = pantry.find((item) => samePantryLine(item, line));
    if (exact) return exact;
    return pantry.find(
      (item) =>
        item.source === 'fridge' && item.have && sameProduct(item.name, line.name),
    );
  };
  return lines.map((line) => {
    const untouched = {
      ...line,
      alreadyHave: false,
      haveQty: null,
      toBuyQty: line.qty,
      haveFrom: null,
      haveNote: null,
    };
    if (line.providedByChef) return { ...untouched, toBuyQty: 0 };
    const item = find(line);
    if (!item) {
      if (!usual.some((name) => fold(name) === fold(line.name))) return untouched;
      return {
        ...untouched,
        alreadyHave: true,
        toBuyQty: 0,
        haveFrom: 'history' as const,
      };
    }
    if (!item.have) return untouched;
    if (item.qty !== null && line.qty > 0) {
      const have = convert(item.qty, item.unit, line.unit);
      if (have === null) {
        const note = `${displayQuantity(item.qty, item.unit)} chez vous`;
        return { ...untouched, haveFrom: item.source, haveNote: note };
      }
      if (have < line.qty) {
        const unit = unitFromText(line.unit) ?? line.unit;
        return {
          ...untouched,
          haveQty: roundForDisplay(have, unit),
          toBuyQty: roundForDisplay(line.qty - have, unit),
          haveFrom: item.source,
        };
      }
    }
    return { ...untouched, alreadyHave: true, toBuyQty: 0, haveFrom: item.source };
  });
}

/** The client's marks on the list the batch cooker sends, from what the plan knew. */
export const pantryMarks = (
  lines: Line[],
  pantry: PantryItem[],
  usual: string[] = [],
): ClientMark[] =>
  withPantry(lines, pantry, usual)
    .filter((line) => line.alreadyHave || line.haveQty !== null || line.haveNote)
    .map((line) => ({
      name: line.name,
      unit: line.unit,
      qty: line.qty,
      alreadyHave: line.alreadyHave,
      // The batch cooker decides on the spot whether it is enough.
      comment: line.haveNote
        ? `Déjà chez moi : ${line.haveNote.replace(' chez vous', '')}`
        : null,
      haveQty: line.alreadyHave ? null : line.haveQty,
    }));

/** Marks the client already gave win over the ones the plan prepared. */
export const addMissingMarks = (current: ClientMark[], prepared: ClientMark[]) => {
  const known = new Set(current.map(lineKey));
  return [...current, ...prepared.filter((mark) => !known.has(lineKey(mark)))];
};
