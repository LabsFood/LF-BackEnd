import { allergensNamed } from '../../meal-plans/domain/request.rules';
import { foldWord, tokens } from '../../meal-plans/domain/words.rules';
import { isPrivate, mayBeRead } from '../../meal-plans/memory/taste.rules';

/**
 * What a batch cooker's clients say, put together: « Ce que disent vos clients » and
 * « Une nouvelle recette ? ». Never who said it. How many said it is counted here, on
 * the texts, and never taken from the model.
 */

export interface Said {
  source: 'review' | 'message' | 'request';
  clientId: string;
  text: string;
  on: Date;
  rating: number | null;
}

/** What a client writes about their health or their faith is not read here. */
export const readable = (said: Said) => said.text.length >= 8 && mayBeRead(said.text);

/** Under this, « vos clients disent » would point at someone. */
export const MIN_CLIENTS = 2;
export const MIN_ENTRIES = 3;

/* ── Ce que disent vos clients ─────────────────────────────────────────── */

export const POINT_KINDS = ['loved', 'improve', 'asked'] as const;
export type PointKind = (typeof POINT_KINDS)[number];

export interface RawPoint {
  kind: string;
  label: string;
  entries: number[];
}
export interface Point {
  label: string;
  /** How many clients said it. */
  clients: number;
}
export type Feedback = Record<PointKind, Point[]>;

const MAX_POINT = 90;
const PER_KIND = 3;

/** Keeps a point only when the texts it names exist and nobody can be recognised. */
export function groundPoints(raw: RawPoint[], said: Said[], names: string[]): Feedback {
  const hidden = new Set(names.flatMap(tokens));
  const out: Feedback = { loved: [], improve: [], asked: [] };
  const used = new Set<string>();
  for (const point of raw) {
    const kind = POINT_KINDS.find((one) => one === point.kind);
    const label = point.label.trim().replace(/\.$/, '');
    if (!kind || !label || label.length > MAX_POINT || isPrivate(label)) continue;
    if (/\d{4,}|@/.test(label) || tokens(label).some((word) => hidden.has(word)))
      continue;
    const from = point.entries.flatMap((n) => said[n - 1] ?? []);
    const clients = new Set(from.map((one) => one.clientId));
    // A review is public. What only one client wrote in a message stays between the two.
    const heard = from.some((one) => one.source === 'review');
    const key = foldWord(label);
    if (clients.size < (heard ? 1 : MIN_CLIENTS) || used.has(key)) continue;
    used.add(key);
    out[kind].push({ label, clients: clients.size });
  }
  for (const kind of POINT_KINDS) {
    out[kind].sort((a, b) => b.clients - a.clients);
    out[kind] = out[kind].slice(0, PER_KIND);
  }
  return out;
}

/** The model never sees who wrote what: a number, a note, the words. */
export const entriesText = (said: Said[]) =>
  said
    .map(
      (one, i) =>
        `[${i + 1}] ${one.source === 'review' ? `Avis${one.rating ? `, ${one.rating} sur 5` : ''}` : 'Message'} : ${one.text}`,
    )
    .join('\n');

/* ── Une nouvelle recette ? ────────────────────────────────────────────── */

export interface Theme {
  key: string;
  /** « 3 clients vous ont demandé du poisson ce mois-ci. » */
  asked: string;
  words: string[];
}

export const THEMES: Theme[] = [
  {
    key: 'poisson',
    asked: 'du poisson',
    words: 'poisson saumon cabillaud lieu merlu dorade daurade thon truite'.split(' '),
  },
  { key: 'soupe', asked: 'des soupes', words: ['soupe', 'veloute', 'potage'] },
  {
    key: 'vegetarien',
    asked: 'des plats végétariens',
    words: ['vegetarien', 'vegetarienne', 'veggie'],
  },
  {
    key: 'legumes',
    asked: 'plus de légumes',
    words: ['legume', 'crudite', 'salade'],
  },
  {
    key: 'legumineuses',
    asked: 'des légumes secs',
    words: ['lentille', 'pois chiche', 'haricot rouge', 'legumineuse'],
  },
  {
    key: 'volaille',
    asked: 'de la volaille',
    words: ['volaille', 'poulet', 'dinde', 'pintade'],
  },
  { key: 'viande', asked: 'du bœuf', words: ['boeuf', 'pot au feu', 'bourguignon'] },
  {
    key: 'dessert',
    asked: 'des desserts',
    words: ['dessert', 'gateau', 'compote', 'cake'],
  },
  {
    key: 'enfants',
    asked: 'des plats pour les enfants',
    words: ['enfant', 'petits', 'bebe'],
  },
  {
    key: 'monde',
    asked: 'des plats du monde',
    words: ['asiatique', 'indien', 'libanais', 'mexicain', 'africain', 'marocain'],
  },
];

const REFUSES = /\b(pas|sans|jamais|moins|deteste\w*|evit\w*|n aime\w*|enlev\w*)\b/;

/** The clients who ask for a theme: a clause that refuses it does not count. */
export function themeClients(theme: Theme, said: Said[]): number {
  const clients = said
    .filter((one) =>
      one.text.split(/[.!?;,\n]+|\smais\s/).some((clause) => {
        if (REFUSES.test(foldWord(clause))) return false;
        const have = new Set(tokens(clause));
        return theme.words.some((word) => tokens(word).every((t) => have.has(t)));
      }),
    )
    .map((one) => one.clientId);
  return new Set(clients).size;
}

/** What most clients ask for and the card holds least of; null: nothing stands out. */
export function mostAsked(
  said: Said[],
  dishes: string[],
): { theme: Theme; clients: number } | null {
  const [best] = THEMES.map((theme) => ({
    theme,
    clients: themeClients(theme, said),
    cooked: dishes.filter((name) => {
      const have = new Set(tokens(name));
      return theme.words.some((word) => tokens(word).every((t) => have.has(t)));
    }).length,
  }))
    .filter(({ clients }) => clients >= MIN_CLIENTS)
    .sort((a, b) => b.clients - b.cooked / 2 - (a.clients - a.cooked / 2));
  return best ? { theme: best.theme, clients: best.clients } : null;
}

/** The idea a model gave, or null when the batch cooker already cooks it. */
export function checkIdea(
  raw: { name: string; pitch: string },
  dishes: string[],
): { name: string; pitch: string } | null {
  const name = raw.name.trim().replace(/\.$/, '');
  const pitch = raw.pitch.trim();
  if (name.length < 3 || name.length > 80 || pitch.length > 200) return null;
  const words = tokens(name).join(' ');
  if (!words || dishes.some((dish) => tokens(dish).join(' ') === words)) return null;
  return { name, pitch };
}

const SEASONS = [
  { season: 'hiver', months: [12, 1, 2] },
  { season: 'printemps', months: [3, 4, 5] },
  { season: 'été', months: [6, 7, 8] },
  { season: 'automne', months: [9, 10, 11] },
];
/** « hiver », on a month from 1. */
export const seasonOf = (month: number) =>
  SEASONS.find(({ months }) => months.includes(month))!.season;

/** Everyday products that hold one of the 14 without saying it. */
const HIDDEN: Record<string, string[]> = {
  fish: 'saumon cabillaud colin lieu merlu dorade daurade thon truite sardine maquereau lotte anchois'.split(
    ' ',
  ),
  gluten:
    'pate pain farine semoule boulgour nouille lasagne crepe chapelure couscous gnocchi ravioli tarte quiche'.split(
      ' ',
    ),
  milk: 'beurre creme fromage parmesan mozzarella feta ricotta gruyere comte yaourt mascarpone bechamel'.split(
    ' ',
  ),
  eggs: ['omelette', 'quiche', 'crepe', 'mayonnaise'],
  soy: ['tofu', 'tempeh', 'miso'],
  sesame: ['tahin', 'tahini', 'houmous'],
};

/** What the batch cooker must check on the recipe. A hint, never a declaration. */
export function allergensToCheck(text: string): string[] {
  const have = new Set(tokens(text));
  const hidden = Object.entries(HIDDEN)
    .filter(([, words]) => words.some((word) => tokens(word).every((t) => have.has(t))))
    .map(([code]) => code);
  return [...new Set([...allergensNamed(text), ...hidden])];
}
