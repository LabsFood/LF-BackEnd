import { HttpException, UnprocessableEntityException } from '@nestjs/common';

import {
  allergenConflict,
  allergensUnverified,
  allergiesNotDeclared,
  healthConsentRequired,
} from '../../dishes/domain/content.errors';
import { ALLERGENS } from '../../dishes/domain/dishes.rules';

/**
 * Client allergies (Recettes lot 1): health data. No menu is validated until the
 * client answered once, a list with consent or "none". A dish holding a declared
 * allergen, or one that cannot be checked, raises an alert: refused until the client
 * accepts it dish by dish (decision of 29/11: they may be booking for someone else).
 * "Verified" is said only when nothing is left for a person to check.
 *
 * Only the 14 regulated allergens can be checked against a dish. Free text (the
 * client's "Autre", the quote request) counts when it names one of them exactly;
 * the rest goes to the batch cooker as text and keeps the check "unverified".
 */

/**
 * The text the client accepts before listing allergies. Changing the text means a
 * new version: a declaration then needs the new one.
 *
 * 2026-11-11: extended to intolerances and dietary preferences, which can reveal
 * health or religion (politique de confidentialité V1 §5, RGPD art. 9.2.a). The
 * 2026-11-10 text (BLK-25) covered allergies only; consents given under it still
 * cover the allergies already declared, but saving preferences asks for this one.
 */
export const HEALTH_CONSENT = {
  version: '2026-11-11',
  text:
    'J’accepte que Lab’s Food enregistre mes allergies, intolérances et préférences ' +
    'alimentaires et les transmette au batch cooker que je réserve, pour la prestation ' +
    'concernée, dans le seul but d’adapter mes repas. Je peux retirer ce consentement à ' +
    'tout moment depuis mon profil : ces informations sont alors effacées.',
} as const;

export interface ClientAllergies {
  allergies: string[];
  customAllergies: string[];
  allergiesNone: boolean;
  /** Null: the client never answered. */
  allergiesDeclaredAt: Date | null;
}

export interface DishAllergens {
  id: string;
  allergens: string[];
  allergensNone: boolean;
  /** Recettes lot 2: null until the chef verifies, and again after an ingredient change. */
  allergensVerifiedAt: Date | null;
  /** The client booked this dish knowingly: when, and the allergens it held then. */
  ack?: { at: Date; allergens: string[] } | null;
}

export interface Conflict {
  mealId: string;
  allergens: string[];
}

export type AllergyReason =
  | 'ALLERGIES_NOT_DECLARED'
  | 'ALLERGENS_UNVERIFIED'
  | 'ALLERGEN_CONFLICT'
  | 'ALLERGEN_ACKNOWLEDGED'
  | 'CUSTOM_ALLERGIES';

/** The columns these rules read, for a Prisma `select`. */
export const CLIENT_ALLERGY_SELECT = {
  allergies: true,
  customAllergies: true,
  allergiesNone: true,
  allergiesDeclaredAt: true,
} as const;

export const DISH_ALLERGEN_SELECT = {
  id: true,
  allergens: true,
  allergensNone: true,
  allergensVerifiedAt: true,
} as const;

/** A dish as a booking holds it: its allergens, and the alert the client accepted. */
export const bookedDish = (line: {
  meal: DishAllergens;
  allergyAckAt: Date | null;
  allergensSnapshot: string[];
}): DishAllergens => ({
  ...line.meal,
  ack: line.allergyAckAt
    ? { at: line.allergyAckAt, allergens: line.allergensSnapshot }
    : null,
});

/** Withdrawing consent erases the allergies and asks the question again. */
export const CONSENT_WITHDRAWN = {
  allergies: [],
  dietaryPreferences: [],
  customAllergies: [],
  allergiesNone: false,
  allergiesDeclaredAt: null,
  healthConsentAt: null,
  healthConsentVersion: null,
};

/** No profile yet: nothing declared. */
const NOTHING: ClientAllergies = {
  allergies: [],
  customAllergies: [],
  allergiesNone: false,
  allergiesDeclaredAt: null,
};

// NFD leaves the œ ligature whole: « oeufs » must still find « Œufs ».
const fold = (word: string) =>
  word.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/œ/g, 'oe');

const CODE_BY_WORD = new Map(
  ALLERGENS.flatMap((a) => [
    [fold(a.code), a.code],
    [fold(a.label), a.code],
  ]),
);

const LABEL = new Map(ALLERGENS.map((a) => [a.code, a.label]));

const unique = <T>(items: T[]) => [...new Set(items)];

/** The allergens the platform can check, and the free text it cannot. */
export function checkable(client: ClientAllergies, extra: string[] = []) {
  const codes = new Set(client.allergies);
  const text: string[] = [];
  for (const word of [...client.customAllergies, ...extra]) {
    const code = CODE_BY_WORD.get(fold(word));
    if (code) codes.add(code);
    else text.push(word.trim());
  }
  return { codes: [...codes], text: unique(text) };
}

/**
 * Dishes the client cannot be checked against: their allergens are not verified
 * since the last ingredient change (Recettes §4.9).
 *
 * Verification alone decides (ruling R27). Since the recipe socle, `allergensVerifiedAt`
 * is set only on a complete composition (the chef's confirm, a complete Lab's Food save)
 * and every allergen change clears it; legacy verified rows came from lot 2's confirm,
 * which required a declaration. So `allergens = []` with `allergensNone = false` no
 * longer means "never declared": it is a dish whose only allergens are free text, or a
 * legacy "none" dish kept verified by the reprise while a line waits for its entry to be
 * completed (§4, §9). Both stay bookable.
 */
export const unverifiedDishes = (dishes: DishAllergens[]) =>
  dishes.filter((d) => !d.allergensVerifiedAt).map((d) => d.id);

export const conflicts = (codes: string[], dishes: DishAllergens[]): Conflict[] =>
  dishes
    .map((d) => ({
      mealId: d.id,
      allergens: d.allergens.filter((a) => codes.includes(a)),
    }))
    .filter((c) => c.allergens.length > 0);

/**
 * Whether the client's « je réserve quand même » covers this dish. It answers what they
 * were told: not an allergy declared since, nor an allergen the dish did not hold then.
 */
function acknowledged(
  client: ClientAllergies | null,
  dish: DishAllergens | undefined,
  allergens: string[],
): boolean {
  const ack = dish?.ack;
  if (!ack || !client?.allergiesDeclaredAt) return false;
  return (
    ack.at >= client.allergiesDeclaredAt &&
    allergens.every((allergen) => ack.allergens.includes(allergen))
  );
}

/** The dishes that raise an alert, accepted or not: in conflict, or not verified. */
export function alertedDishes(
  client: ClientAllergies,
  dishes: DishAllergens[],
  extra: string[] = [],
): string[] {
  const found = conflicts(checkable(client, extra).codes, dishes);
  return unique([...unverifiedDishes(dishes), ...found.map((c) => c.mealId)]);
}

/** Why this menu cannot be validated, in the contract's order; null when it can. */
export function menuRefusal(
  client: ClientAllergies | null,
  dishes: DishAllergens[],
  extra: string[] = [],
): HttpException | null {
  if (!client?.allergiesDeclaredAt) return allergiesNotDeclared();
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const unverified = unverifiedDishes(dishes).filter(
    (id) => !acknowledged(client, byId.get(id), []),
  );
  const found = conflicts(checkable(client, extra).codes, dishes).filter(
    (c) => !acknowledged(client, byId.get(c.mealId), c.allergens),
  );
  if (unverified.length) return allergensUnverified(unverified, found);
  return found.length ? allergenConflict(found) : null;
}

/** What the screens show, with every reason it is not "verified". */
export function allergyCheck(
  client: ClientAllergies | null,
  dishes: DishAllergens[] = [],
  extra: string[] = [],
) {
  const reasons: AllergyReason[] = [];
  if (!client?.allergiesDeclaredAt) reasons.push('ALLERGIES_NOT_DECLARED');
  if (unverifiedDishes(dishes).length) reasons.push('ALLERGENS_UNVERIFIED');
  const { codes, text } = checkable(client ?? NOTHING, extra);
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const found = conflicts(codes, dishes).map((c) =>
    acknowledged(client, byId.get(c.mealId), c.allergens)
      ? { ...c, acknowledged: true as const }
      : c,
  );
  if (found.some((c) => !('acknowledged' in c))) reasons.push('ALLERGEN_CONFLICT');
  if (found.some((c) => 'acknowledged' in c)) reasons.push('ALLERGEN_ACKNOWLEDGED');
  if (text.length) reasons.push('CUSTOM_ALLERGIES');
  return {
    allergyCheck: reasons.length ? ('unverified' as const) : ('verified' as const),
    allergyCheckReasons: reasons,
    allergyConflicts: found,
  };
}

/** What the batch cooker reads: each allergen once, in French, then the free text. */
export function allergyLabels(client: ClientAllergies | null, extra: string[] = []) {
  const { codes, text } = checkable(client ?? NOTHING, extra);
  return [...codes.map((code) => LABEL.get(code) ?? code), ...text];
}

/** `newer` minus what `older` already flagged, dish by dish. */
export const newConflicts = (older: Conflict[], newer: Conflict[]): Conflict[] =>
  newer
    .map((c) => {
      const known = older.find((o) => o.mealId === c.mealId)?.allergens ?? [];
      return {
        mealId: c.mealId,
        allergens: c.allergens.filter((a) => !known.includes(a)),
      };
    })
    .filter((c) => c.allergens.length > 0);

export interface DeclarationInput {
  none?: boolean;
  allergies?: string[];
  customAllergies?: string[];
  consent?: boolean;
  consentVersion?: string;
}

const invalid = (message: string) =>
  new UnprocessableEntityException({
    code: 'VALIDATION_FAILED',
    message,
    field: 'allergies',
  });

/** The columns a declaration writes. The DTO has already checked the codes. */
export function toDeclaration(input: DeclarationInput, now: Date) {
  const allergies = unique(input.allergies ?? []);
  const customAllergies = unique(
    (input.customAllergies ?? []).map((w) => w.trim()).filter(Boolean),
  );
  if (input.none) {
    if (allergies.length || customAllergies.length) {
      throw invalid('Declare "none" or a list of allergies, not both.');
    }
    return { allergies, customAllergies, allergiesNone: true, allergiesDeclaredAt: now };
  }
  if (!allergies.length && !customAllergies.length) {
    throw invalid('List at least one allergy, or declare none.');
  }
  if (!input.consent || input.consentVersion !== HEALTH_CONSENT.version) {
    throw healthConsentRequired(HEALTH_CONSENT.version);
  }
  return {
    allergies,
    customAllergies,
    allergiesNone: false,
    allergiesDeclaredAt: now,
    healthConsentAt: now,
    healthConsentVersion: HEALTH_CONSENT.version,
  };
}

/**
 * Dietary preferences are saved only under a consent to the current text, given
 * before or ticked with them (politique de confidentialité V1 §5). Returns the
 * consent fields to stamp, or nothing; throws `HEALTH_CONSENT_REQUIRED` otherwise.
 */
export function preferencesConsent(
  preferences: string[] | undefined,
  stored: { healthConsentVersion: string | null },
  input: { consent?: boolean; consentVersion?: string },
  now: Date,
): { healthConsentAt?: Date; healthConsentVersion?: string } {
  if (!preferences?.length) return {};
  if (stored.healthConsentVersion === HEALTH_CONSENT.version) return {};
  if (input.consent && input.consentVersion === HEALTH_CONSENT.version) {
    return { healthConsentAt: now, healthConsentVersion: HEALTH_CONSENT.version };
  }
  throw healthConsentRequired(HEALTH_CONSENT.version);
}
