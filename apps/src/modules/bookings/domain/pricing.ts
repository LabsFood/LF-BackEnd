import type { Prisma } from '../../../generated/prisma/client';
import { afterTaxCredit } from '../../quotes/domain/quote.rules';

/** The adults an offer's price covers, and what each adult or extra dish costs. */
export interface SupplementRules {
  includedPersons: number;
  extraPersonCents: number;
  extraMealCents: number;
}

/** The public pricing page: 3 adults in the price, then 15 € an adult and 8 € an extra dish. */
export const DEFAULT_SUPPLEMENT_RULES: SupplementRules = {
  includedPersons: 3,
  extraPersonCents: 1500,
  extraMealCents: 800,
};

/** `platform_settings` key; an admin changes it without a deploy. */
export const SUPPLEMENTS_KEY = 'booking_supplements';

/** The rules in force: the saved ones, any missing or malformed field from the defaults. */
export async function supplementRulesInForce(
  db: Pick<Prisma.TransactionClient, 'platformSetting'>,
): Promise<SupplementRules> {
  const row = await db.platformSetting.findUnique({ where: { key: SUPPLEMENTS_KEY } });
  const saved = (row?.value ?? {}) as Partial<Record<keyof SupplementRules, unknown>>;
  const pick = (key: keyof SupplementRules) => {
    const value = saved[key];
    return Number.isInteger(value) && (value as number) >= 0
      ? (value as number)
      : DEFAULT_SUPPLEMENT_RULES[key];
  };
  return {
    includedPersons: pick('includedPersons'),
    extraPersonCents: pick('extraPersonCents'),
    extraMealCents: pick('extraMealCents'),
  };
}

/** What an offer's batch cooker set; null follows the platform (or leaves portions free). */
export interface OfferSupplements {
  includedPersons: number | null;
  extraPersonCents: number | null;
  includedPortions: number | null;
  extraPortionCents: number | null;
}

/** The columns `offerRules` reads, for a Prisma `select`. */
export const OFFER_SUPPLEMENTS_SELECT = {
  includedPersons: true,
  extraPersonCents: true,
  includedPortions: true,
  extraPortionCents: true,
} as const;

/** The rules one offer is priced with. */
export interface OfferRules extends SupplementRules {
  /** Portions of each dish the price covers; null: any number, free. */
  includedPortions: number | null;
  /** One more portion of one dish. */
  extraPortionCents: number;
}

/** The offer's own supplements, field by field, else the platform's. */
export const offerRules = (
  offer: OfferSupplements,
  platform: SupplementRules,
): OfferRules => ({
  includedPersons: offer.includedPersons ?? platform.includedPersons,
  extraPersonCents: offer.extraPersonCents ?? platform.extraPersonCents,
  extraMealCents: platform.extraMealCents,
  // MajorD, 01/12: the client books persons only, 1 person = 1 portion of each dish.
  // Portions are never priced; the offer's portion fields are kept but ignored.
  includedPortions: null,
  extraPortionCents: 0,
});

/** The part of the rules an offer shows: what it includes, what one more costs. */
export const shownSupplements = (rules: OfferRules) => ({
  includedPersons: rules.includedPersons,
  extraPersonCents: rules.extraPersonCents,
  includedPortions: rules.includedPortions,
  extraPortionCents: rules.extraPortionCents,
});

const extraPersons = (persons: number | null | undefined, rules: SupplementRules) =>
  Math.max(0, (persons ?? 0) - rules.includedPersons);

/**
 * The portions of each dish that cost nothing more; null: all of them. A person paid in
 * addition brings their own, the share each included person has (rounded up), so the
 * same portion is never paid as a person and as a portion.
 */
export function coveredPortions(
  persons: number | null | undefined,
  rules: OfferRules,
): number | null {
  // 1 person = 1 portion (MajorD, 01/12): the dishes follow the persons booked.
  if (rules.includedPortions === null) return persons && persons > 0 ? persons : null;
  const share = Math.ceil(rules.includedPortions / Math.max(1, rules.includedPersons));
  return rules.includedPortions + extraPersons(persons, rules) * share;
}

/** The lines added to a booking's price, each shown apart. */
export interface Supplements {
  extraPersonsCents: number;
  extraMealsCents: number;
  extraPortionsCents: number;
  shoppingFeeCents: number;
}

/**
 * The shopping fee a booking carries: the offer's, when its chef does the shopping
 * and the client has not taken it on.
 */
export const shoppingFee = (
  offer: { shoppingIncluded: boolean; shoppingFeeCents: number },
  shoppingByClient: boolean,
) => (offer.shoppingIncluded && !shoppingByClient ? offer.shoppingFeeCents : 0);

/**
 * Adults beyond those included, the extra dishes the client asked for (the
 * "Plats supp." counter), each dish's portions beyond those covered, and the shopping.
 * A formule is a package: it takes the shopping only.
 */
export function supplementsFor(
  input: {
    persons: number | null | undefined;
    /** Portions of each dish booked; empty while the dishes are not chosen. */
    portions: number[];
    extraMeals: number;
    shoppingFeeCents: number;
    formule: boolean;
  },
  rules: OfferRules,
): Supplements {
  if (input.formule) {
    return {
      extraPersonsCents: 0,
      extraMealsCents: 0,
      extraPortionsCents: 0,
      shoppingFeeCents: input.shoppingFeeCents,
    };
  }
  const covered = coveredPortions(input.persons, rules);
  const beyond =
    covered === null
      ? 0
      : input.portions.reduce(
          (sum, portions) => sum + Math.max(0, portions - covered),
          0,
        );
  return {
    extraPersonsCents: extraPersons(input.persons, rules) * rules.extraPersonCents,
    extraMealsCents: Math.max(0, input.extraMeals) * rules.extraMealCents,
    extraPortionsCents: Math.round(beyond * rules.extraPortionCents),
    shoppingFeeCents: input.shoppingFeeCents,
  };
}

export const supplementsTotal = (s: Supplements) =>
  s.extraPersonsCents + s.extraMealsCents + s.extraPortionsCents + s.shoppingFeeCents;

/**
 * A new booking's amounts. All of it is the service, so all of it takes the tax
 * credit; a formule keeps its own after-credit price for its part.
 */
export function bookingAmounts(
  priceCents: number,
  supplements: Supplements,
  formuleAfterTaxCents?: number,
) {
  const extra = supplementsTotal(supplements);
  const amountTtc = priceCents + extra;
  return {
    priceCents,
    ...supplements,
    amountTtc,
    amountAfterTax:
      formuleAfterTaxCents === undefined
        ? afterTaxCredit(amountTtc)
        : formuleAfterTaxCents + afterTaxCredit(extra),
  };
}

/**
 * Swaps a booking's supplements for new ones: the base price stays as booked, and
 * an amount an admin set moves by the same difference rather than being reset.
 */
export function reprice(
  booking: Supplements & {
    priceCents: number;
    amountTtc: number | null;
    amountAfterTax: number | null;
  },
  next: Supplements,
) {
  const before = booking.amountTtc ?? booking.priceCents;
  const was = supplementsTotal(booking);
  const now = supplementsTotal(next);
  return {
    ...next,
    amountTtc: before - was + now,
    amountAfterTax:
      (booking.amountAfterTax ?? afterTaxCredit(before)) -
      afterTaxCredit(was) +
      afterTaxCredit(now),
  };
}
