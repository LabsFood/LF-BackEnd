import { readSteps, type Step } from '../../dishes/domain/recipes.rules';
import { foldWord } from '../../meal-plans/domain/words.rules';
import type { KitchenCode, kitchenView } from '../../users/domain/kitchen.rules';

/**
 * « Plan de session »: the order of the steps so that everything is ready at the same
 * time. Pure: the recipes' own steps and times, one pair of hands, one oven and two
 * burners. No model, so the same recipes always give the same plan.
 */

export interface SessionDish {
  id: string;
  name: string;
  steps: unknown;
  prepTime: number;
  cookTime: number | null;
  equipment: string[];
  portions: number;
}

type Kitchen = ReturnType<typeof kitchenView>;

export type RowKind = 'preheat' | 'prep' | 'oven' | 'hob' | 'boxes';

export interface PlanRow {
  at: Date;
  kind: RowKind;
  dishId: string | null;
  dish: string | null;
  minutes: number;
  /** Which burner, from 1; null elsewhere. */
  burner: number | null;
  temperature: number | null;
  /** The first words of the recipe's step. */
  detail: string | null;
}

export interface BringItem {
  label: string;
  /** `missing`: the client does not have it. `unknown`: they never said. */
  why: 'missing' | 'unknown' | 'always';
}

export interface SessionPlan {
  rows: PlanRow[];
  minutes: number;
  endsAt: Date;
  /** It runs past the end of the booked slot. */
  overrun: boolean;
  usesOven: boolean;
  burners: number;
  bring: BringItem[];
  /** Dishes that need an oven, or burners, the client says they do not have. */
  impossible: { code: 'oven' | 'hob'; dishes: string[] }[];
}

const BURNERS = 2;
/** Two dishes share the oven when they cook at the same heat. */
const OVEN_SHELVES = 2;
/**
 * A pan watched this long keeps the hands busy: « faire revenir 5 min ».
 * ponytail: it does not take one of the two burners; count it if plans turn out too tight.
 */
const WATCHED_MINUTES = 10;
const PREHEAT_MINUTES = 10;
const MINUTE_MS = 60_000;

const OVEN =
  /\b(four|fours|enfourn\w*|prechauff\w*|gratin\w*|roti\w*|rotir|au bain marie)\b/;
const NOT_OVEN = /\b(petit four|petits fours|micro ondes?)\b/g;
const COOKED =
  /\b(cui\w*|mijot\w*|bouill\w*|fri\w*|revenir|dorer|saisir|poel\w*|reduire|fremir)\b/;

const usesOven = (text: string) => OVEN.test(foldWord(text).replace(NOT_OVEN, ' '));
const temperatureOf = (text: string) => {
  const found = /\b(\d{2,3})\s*°/.exec(text) ?? /\b(1[0-9]0|2[0-5]0)\s*degr/i.exec(text);
  const value = found ? Number(found[1]) : null;
  return value && value >= 60 && value <= 300 ? value : null;
};

interface Block {
  dish: SessionDish;
  kind: 'prep' | 'oven' | 'hob' | 'rest';
  minutes: number;
  temperature: number | null;
  detail: string;
}

type KnownStep = Omit<Step, 'type'> & { type: string };

/** A step with no type is read from its words: cooking, else preparing. */
const typed = (step: Step): KnownStep => ({
  ...step,
  type: step.type ?? (COOKED.test(foldWord(step.text)) ? 'cuisson' : 'preparation'),
});

/** The minutes a recipe leaves out, taken from its preparation and cooking times. */
function timed(dish: SessionDish, steps: KnownStep[]): (KnownStep & { min: number })[] {
  const share = (type: string, total: number, floor: number) => {
    const of = steps.filter((step) => step.type === type);
    const said = of.reduce((sum, step) => sum + (step.durationMinutes ?? 0), 0);
    const silent = of.filter((step) => step.durationMinutes === null).length;
    return silent ? Math.max(floor, Math.round((total - said) / silent)) : 0;
  };
  const prep = share('preparation', dish.prepTime, 2);
  const cook = share('cuisson', dish.cookTime ?? 0, 10);
  return steps.map((step) => ({
    ...step,
    min:
      step.durationMinutes ??
      (step.type === 'cuisson' ? cook : step.type === 'refroidissement' ? 15 : prep),
  }));
}

const short = (text: string, max = 90) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).replace(/[,;:.]$/, '')}…`;
};

/** A dish as blocks one after the other; steps of the same kind make one. */
export function blocksOf(dish: SessionDish): Block[] {
  const steps = readSteps(dish.steps)
    .map(typed)
    // Boxes are filled at the end, all dishes together.
    .filter((step) => step.type !== 'mise_en_boite');
  if (!steps.length) {
    const blocks: Block[] = [
      {
        dish,
        kind: 'prep',
        minutes: Math.max(5, dish.prepTime),
        temperature: null,
        detail: '',
      },
    ];
    if (dish.cookTime) {
      blocks.push({
        dish,
        kind: 'hob',
        minutes: dish.cookTime,
        temperature: null,
        detail: '',
      });
    }
    return blocks;
  }
  const blocks: Block[] = [];
  for (const step of timed(dish, steps)) {
    const oven = step.type === 'cuisson' && usesOven(step.text);
    const kind: Block['kind'] =
      step.type === 'refroidissement'
        ? 'rest'
        : oven
          ? 'oven'
          : step.type === 'cuisson' && step.min > WATCHED_MINUTES
            ? 'hob'
            : 'prep';
    if (!step.min) continue;
    const last = blocks.at(-1);
    const temperature = oven ? temperatureOf(step.text) : null;
    if (last?.kind === kind && (kind !== 'oven' || last.temperature === temperature)) {
      last.minutes += step.min;
    } else {
      blocks.push({
        dish,
        kind,
        minutes: step.min,
        temperature,
        detail: short(step.text),
      });
    }
  }
  return blocks;
}

interface Running {
  block: Block;
  end: number;
  burner: number | null;
}

/** Longest remaining first: what takes long is started early, so all ends together. */
function schedule(dishes: Block[][]) {
  const waiting = dishes.map((blocks) => [...blocks]);
  const running: (Running | null)[] = dishes.map(() => null);
  const started: { at: number; block: Block; burner: number | null }[] = [];
  const left = (i: number) => waiting[i].reduce((sum, block) => sum + block.minutes, 0);
  let now = 0;
  while (waiting.some((blocks) => blocks.length) || running.some(Boolean)) {
    const order = dishes
      .map((_, i) => i)
      .filter((i) => !running[i] && waiting[i].length)
      .sort((a, b) => left(b) - left(a) || a - b);
    for (const i of order) {
      const [block] = waiting[i];
      const busy = running.filter((run): run is Running => run !== null);
      let burner: number | null = null;
      if (block.kind === 'prep' && busy.some((run) => run.block.kind === 'prep')) {
        continue;
      }
      if (block.kind === 'oven') {
        const inOven = busy.filter((run) => run.block.kind === 'oven');
        const sameHeat = inOven.every(
          (run) => run.block.temperature === block.temperature,
        );
        if (inOven.length >= OVEN_SHELVES || !sameHeat) continue;
      }
      if (block.kind === 'hob') {
        const taken = busy.flatMap((run) => (run.burner ? [run.burner] : []));
        burner =
          Array.from({ length: BURNERS }, (_, n) => n + 1).find(
            (n) => !taken.includes(n),
          ) ?? null;
        if (burner === null) continue;
      }
      waiting[i].shift();
      running[i] = { block, end: now + block.minutes, burner };
      started.push({ at: now, block, burner });
    }
    now = Math.min(...running.flatMap((run) => (run ? [run.end] : [])));
    running.forEach((run, i) => {
      if (run && run.end <= now) running[i] = null;
    });
  }
  return { started, end: Number.isFinite(now) ? now : 0 };
}

/** What a recipe's free-text equipment is, in the words of « Votre cuisine ». */
const EQUIPMENT: [RegExp, KitchenCode, string][] = [
  [/\bmicro ondes?\b/, 'microwave', 'Micro-ondes'],
  [/\b(mixeurs?|robots?|blenders?|hachoirs?)\b/, 'blender', 'Mixeur'],
  [/\b(boites?|contenants?|bocaux|barquettes?)\b/, 'containers', ''],
  [/\bcongelateurs?\b/, 'freezer', ''],
  [/\b(plaques?|feux?|gaz|induction)\b/, 'hob', ''],
  [/\bfours?\b/, 'oven', ''],
];

function toBring(dishes: SessionDish[], kitchen: Kitchen): BringItem[] {
  const has = new Map(kitchen?.map((item) => [item.code, item.available]));
  const items = new Map<string, BringItem>();
  const add = (label: string, code: KitchenCode | null) => {
    if (code && has.get(code)) return;
    const why = code && kitchen ? 'missing' : 'unknown';
    if (label) items.set(foldWord(label), { label, why });
  };
  for (const raw of dishes.flatMap((dish) => dish.equipment)) {
    const known = EQUIPMENT.find(([words]) => words.test(foldWord(raw)));
    // An oven or a burner is not something to bring: `impossible` says it.
    if (known) add(known[2], known[1]);
    else add(raw.trim().slice(0, 60), null);
  }
  const boxes = dishes.reduce((sum, dish) => sum + Math.ceil(dish.portions / 2), 0);
  if (boxes) add(`${boxes} boîte${boxes > 1 ? 's' : ''}`, 'containers');
  items.set('etiquettes', { label: 'Étiquettes', why: 'always' });
  return [...items.values()];
}

export function sessionPlan(
  dishes: SessionDish[],
  booking: { startsAt: Date; endsAt: Date },
  kitchen: Kitchen,
): SessionPlan {
  const blocks = dishes.map(blocksOf);
  const { started, end } = schedule(blocks);
  const at = (minute: number) =>
    new Date(booking.startsAt.getTime() + minute * MINUTE_MS);
  const row = (minute: number, kind: RowKind, minutes: number): PlanRow => ({
    at: at(minute),
    kind,
    minutes,
    dishId: null,
    dish: null,
    burner: null,
    temperature: null,
    detail: null,
  });

  const rows: PlanRow[] = started
    .filter(({ block }) => block.kind !== 'rest')
    .map(({ at: minute, block, burner }) => ({
      ...row(minute, block.kind as RowKind, block.minutes),
      dishId: block.dish.id,
      dish: block.dish.name,
      burner,
      temperature: block.temperature,
      detail: block.detail || null,
    }));
  const oven = started.find(({ block }) => block.kind === 'oven');
  if (oven) {
    rows.push({
      ...row(Math.max(0, oven.at - PREHEAT_MINUTES), 'preheat', PREHEAT_MINUTES),
      temperature: oven.block.temperature,
    });
  }
  const boxes = dishes.length ? 10 + dishes.length * 5 : 0;
  if (dishes.length) rows.push(row(end, 'boxes', boxes));
  const first = { preheat: 0, oven: 1, hob: 2, prep: 3, boxes: 4 };
  rows.sort((a, b) => a.at.getTime() - b.at.getTime() || first[a.kind] - first[b.kind]);

  const minutes = end + boxes;
  const lacks = (code: KitchenCode) =>
    kitchen?.some((item) => item.code === code && !item.available) ?? false;
  const needing = (kind: Block['kind']) =>
    dishes.filter((_, i) => blocks[i].some((b) => b.kind === kind)).map((d) => d.name);
  return {
    rows,
    minutes,
    endsAt: at(minutes),
    overrun: at(minutes) > booking.endsAt,
    usesOven: !!oven,
    burners: Math.max(0, ...started.map(({ burner }) => burner ?? 0)),
    bring: toBring(dishes, kitchen),
    impossible: (['oven', 'hob'] as const)
      .filter(lacks)
      .map((code) => ({ code, dishes: needing(code) }))
      .filter((lack) => lack.dishes.length > 0),
  };
}
