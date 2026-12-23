import { firstName, lower, upper } from '../domain/french.rules';
import { dishHas, isHot, type PlanDish } from '../domain/dish.rules';
import type { Boost } from '../domain/menu.rules';
import { findAllergens } from '../domain/request.rules';
import { foldWord, tokens } from '../domain/words.rules';

/**
 * « Ce qu'Artemis retient »: a client's tastes, one short note each, with where it comes
 * from. Never the text it was read in, never an allergy (the profile holds those, and
 * nothing here can take one away), never health, religion or a person's name.
 */

export type TasteSource = 'memo' | 'review' | 'messages' | 'fridge';
export type TasteKind = 'like' | 'dislike' | 'mild';

/** What a dish is compared with: this very dish, or words (« coriandre »). */
export interface TasteTarget {
  kind: TasteKind;
  mealId: string | null;
  phrase: string | null;
}

export interface Taste extends TasteTarget {
  id: string;
  source: TasteSource;
  label: string;
  rating: number | null;
  notedOn: Date;
  dishName: string | null;
  /** Who the messages were with. */
  chefName: string | null;
}

/** Accepted when the client turns « Utiliser mes avis et mes messages » on. */
export const TASTE_CONSENT = {
  version: '2026-12-23',
  text:
    'J’accepte qu’Artemis lise mes avis et mes messages avec mes batch cookers pour retenir ' +
    'mes goûts et préparer mes menus. Il garde un résumé de mes goûts, jamais le texte de ' +
    'mes messages. Le batch cooker de mes sessions voit ce résumé pendant la session, et ' +
    'une synthèse des avis de tous ses clients, sans nom. Je peux arrêter à tout moment : ' +
    'ce qui vient de mes avis et de mes messages est alors effacé.',
} as const;

export const MAX_NOTES = 40;
export const MAX_LABEL = 80;
/** A taste older than this is dropped: people change, and we keep the least. */
export const NOTE_MONTHS = 12;

const DAY = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});
export const shortDay = (day: Date) => DAY.format(day).replace(/^1 /, '1er ');

/** What the client reads in « Ce qu'Artemis retient »: the dish is always named. */
export function tasteLabel(
  taste: Pick<Taste, 'source' | 'label' | 'rating' | 'dishName'>,
): string {
  if (!taste.dishName) return taste.label;
  if (taste.source === 'fridge') return `${taste.dishName} : toujours mangé à temps`;
  return taste.source === 'review' && taste.rating
    ? `${taste.dishName} : ${taste.rating} sur 5`
    : taste.label;
}

/** « Votre mémo », « Messages avec Amina », « Avis du 15 déc. », « Mon frigo ». */
export function sourceLabel(taste: Pick<Taste, 'source' | 'notedOn' | 'chefName'>) {
  switch (taste.source) {
    case 'memo':
      return 'Votre mémo';
    case 'review':
      return `Avis du ${shortDay(taste.notedOn)}`;
    case 'messages':
      return taste.chefName
        ? `Messages avec ${firstName(taste.chefName)}`
        : 'Vos messages';
    default:
      return 'Mon frigo';
  }
}

export function concerns(dish: PlanDish, taste: TasteTarget): boolean {
  if (taste.kind === 'mild') return isHot(dish);
  if (taste.mealId) return dish.id === taste.mealId;
  return !!taste.phrase && dishHas(dish, taste.phrase);
}

/** The first thing the client said against this dish. */
export const refusedBy = (dish: PlanDish, tastes: Taste[]): Taste | undefined =>
  tastes.find((taste) => taste.kind !== 'like' && concerns(dish, taste));

const POINTS: Record<TasteSource, number> = {
  memo: 5,
  review: 4,
  messages: 4,
  fridge: 3,
};

/** Why the dish is in the menu, in the client's terms. */
function because(taste: Taste): string {
  switch (taste.source) {
    case 'memo':
      return `« ${lower(taste.label)} », votre mémo`;
    case 'review':
      return taste.rating
        ? `noté ${taste.rating} sur 5 dans votre avis`
        : `vous l’avez aimé, avis du ${shortDay(taste.notedOn)}`;
    case 'messages':
      return taste.chefName
        ? `vous l’avez écrit à ${firstName(taste.chefName)}`
        : 'd’après vos messages';
    default:
      return lower(taste.label);
  }
}

/** What the client liked comes first, with the reason said on the dish. */
export const likedFirst =
  (tastes: Taste[]): Boost =>
  (dish) => {
    const liked = tastes
      .filter((taste) => taste.kind === 'like' && concerns(dish, taste))
      .sort((a, b) => POINTS[b.source] - POINTS[a.source]);
    return liked.length
      ? { points: POINTS[liked[0].source], reason: because(liked[0]) }
      : { points: 0, reason: null };
  };

/** « J'ai écarté Curry de pois chiches : « moins épicé », d'après vos messages… » */
export function leftOutSentence(dishName: string, taste: Taste): string {
  const from = {
    memo: 'dans votre mémo',
    review: `dans votre avis du ${shortDay(taste.notedOn)}`,
    messages: taste.chefName
      ? `dans vos messages avec ${firstName(taste.chefName)}`
      : 'dans vos messages',
    fridge: 'd’après votre frigo',
  }[taste.source];
  return `J’ai écarté ${dishName} : « ${lower(taste.label)} », ${from}.`;
}

/* ── Reading a memo without a model ─────────────────────────────────────── */

export interface NewTaste extends TasteTarget {
  label: string;
}

const TOO_HOT =
  /\b(moins|trop|pas|peu|rien de trop)( (trop|tres|si|aussi))? (epice\w*|piment\w*|relev\w*|fort)\b/;
const LOVED =
  /\b(ador\w*|a refaire|refaire|refais|regal\w*|delicieu\w*|excellent\w*|super|(a|ont|ai|avons) aime)\b/;
const REFUSED =
  /\b(n (a|ont|ai|avons) pas aime|pas aime|deteste\w*|bof|plus jamais|a eviter)\b/;
const WITHOUT =
  /^(?:.*\b)?(?:pas de|pas d|sans|moins de|moins d|eviter le|eviter la|eviter les|eviter) (.+)$/;
const MORE = /^(?:.*\b)?(?:plus de|davantage de|envie de|envie d) (.+)$/;
/** « Pas de coriandre pour les enfants, merci »: the product stops there. */
const AFTER_PRODUCT =
  / (pour|dans|avec|cette|cet|ce|la prochaine|svp|stp|merci|s il|car|parce|si|quand|a cause|la derniere)\b.*$/;
/** « Plus de coriandre » may mean « no more »; more greens never does. */
const SURELY_MORE = new Set(['legume', 'legume vert', 'poisson', 'soupe', 'fruit']);

/** The dish a sentence names: by its first word (« le dal ») when only one has it. */
export function namedDish(
  text: string,
  dishes: { id: string; name: string }[],
): { id: string; name: string } | null {
  const said = new Set(tokens(text));
  const whole = dishes.find((dish) => {
    const words = tokens(dish.name);
    return words.length > 0 && words.every((word) => said.has(word));
  });
  if (whole) return whole;
  const byFirst = dishes.filter((dish) => said.has(tokens(dish.name)[0]));
  return byFirst.length === 1 ? byFirst[0] : null;
}

const fits = (label: string) => upper(label.trim()).slice(0, MAX_LABEL);

/**
 * What a short memo says of tastes: the plain cases, in code, so it is used at once and
 * costs nothing. An empty answer leaves it to Artemis on Sunday, and the batch cooker
 * reads the memo as written either way.
 */
export function readMemo(
  text: string,
  dishes: { id: string; name: string }[],
): NewTaste[] {
  const found: NewTaste[] = [];
  const all = foldWord(text);
  if (TOO_HOT.test(all)) {
    found.push({ kind: 'mild', mealId: null, phrase: null, label: 'Moins épicé' });
  }
  const dish = namedDish(text, dishes);
  if (dish && REFUSED.test(all)) {
    found.push({
      kind: 'dislike',
      mealId: dish.id,
      phrase: null,
      label: fits(`Pas aimé : ${dish.name}`),
    });
  } else if (dish && LOVED.test(all) && !TOO_HOT.test(all)) {
    const kids = /\b(enfants?|petits?)\b/.test(all) ? 'Les enfants aiment' : 'Aimé';
    found.push({
      kind: 'like',
      mealId: dish.id,
      phrase: null,
      label: fits(`${kids} : ${dish.name}`),
    });
  }
  if (found.length) return found;
  for (const part of text.split(/[.!?;,\n]+|\smais\s/)) {
    const clause = foldWord(part);
    const more = MORE.exec(clause);
    const without = WITHOUT.exec(clause);
    const phrase = tokens(((without ?? more)?.[1] ?? '').replace(AFTER_PRODUCT, ''))
      .slice(0, 3)
      .join(' ');
    if (!phrase) continue;
    if (without) {
      found.push({
        kind: 'dislike',
        mealId: null,
        phrase,
        label: fits(`Pas de ${phrase}`),
      });
    } else if (SURELY_MORE.has(phrase)) {
      found.push({ kind: 'like', mealId: null, phrase, label: fits(part) });
    }
  }
  return found;
}

/* ── What a model read, checked by code ─────────────────────────────────── */

export interface TasteEntry {
  source: Exclude<TasteSource, 'fridge'>;
  text: string;
  on: Date;
  rating: number | null;
  memoId: string | null;
  chefProfileId: string | null;
}

export interface RawTaste {
  entry: number;
  kind: string;
  label: string;
  dish: string | null;
  words: string | null;
}

const HEALTH =
  /\b(allerg\w*|intoler\w*|coeliaque|diabet\w*|enceinte|grossesse|cholesterol|malad\w*|medic\w*|hopital|cancer|hypertension)\b/;
const isHealth = (text: string) => HEALTH.test(foldWord(text));

/** An allergy, an illness, a pregnancy: answered and stored by code only. */
export const touchesHealth = (text: string) => {
  const found = findAllergens(text);
  return found.codes.length > 0 || found.custom.length > 0 || isHealth(text);
};

/** Faith, a household's troubles, how to reach them. */
const PERSONAL =
  /\b(regime|halal|casher|kasher|cacher|ramadan|careme|relig\w*|musulman\w*|juif|juive|chretien\w*|divorc\w*|telephone|mail|adresse)\b/;
/** Never kept, whatever the model answers. */
export const isPrivate = (text: string) =>
  isHealth(text) || PERSONAL.test(foldWord(text));
/** What the weekly reading may show a model: the rest is not even sent. */
export const mayBeRead = (text: string) => !touchesHealth(text) && !isPrivate(text);

/**
 * Keeps a note only when the client's own words back it: the entry exists, the dish is
 * one they know, the words are in the text. A model that invents teaches nothing.
 */
export function groundTastes(
  raw: RawTaste[],
  entries: TasteEntry[],
  dishes: { id: string; name: string }[],
): (NewTaste & { entry: TasteEntry })[] {
  return raw.flatMap((note): (NewTaste & { entry: TasteEntry })[] => {
    const entry = entries[note.entry - 1];
    const label = note.label.trim();
    if (!entry || !label || label.length > MAX_LABEL) return [];
    if (isPrivate(label) || /\d{4,}|@/.test(label)) return [];
    if (note.kind === 'mild') {
      return TOO_HOT.test(foldWord(entry.text))
        ? [{ kind: 'mild', mealId: null, phrase: null, label: 'Moins épicé', entry }]
        : [];
    }
    if (note.kind !== 'like' && note.kind !== 'dislike') return [];
    const dish =
      note.dish && dishes.find((d) => foldWord(d.name) === foldWord(note.dish!));
    if (dish && namedDish(entry.text, dishes)?.id === dish.id) {
      return [
        { kind: note.kind, mealId: dish.id, phrase: null, label: upper(label), entry },
      ];
    }
    const said = new Set(tokens(entry.text));
    const words = tokens(note.words ?? '').slice(0, 3);
    if (!words.length || !words.every((word) => said.has(word))) return [];
    return [
      {
        kind: note.kind,
        mealId: null,
        phrase: words.join(' '),
        label: upper(label),
        entry,
      },
    ];
  });
}

export const sameTarget = (a: TasteTarget, b: TasteTarget) =>
  a.mealId === b.mealId &&
  a.phrase === b.phrase &&
  (a.kind === 'mild') === (b.kind === 'mild');
