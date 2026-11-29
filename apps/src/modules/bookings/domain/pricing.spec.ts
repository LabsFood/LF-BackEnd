import {
  bookingAmounts,
  coveredPortions,
  DEFAULT_SUPPLEMENT_RULES,
  offerRules,
  reprice,
  shoppingFee,
  supplementRulesInForce,
  supplementsFor,
} from './pricing';

/** An offer whose batch cooker set nothing: the platform's rules, portions free. */
const UNSET = {
  includedPersons: null,
  extraPersonCents: null,
  includedPortions: null,
  extraPortionCents: null,
};
const RULES = offerRules(UNSET, DEFAULT_SUPPLEMENT_RULES);

describe('the supplements an offer sets (decision of 29/11)', () => {
  it('follows the platform field by field until the batch cooker sets one', () => {
    expect(RULES).toEqual({
      includedPersons: 3,
      extraPersonCents: 1500,
      extraMealCents: 800,
      includedPortions: null,
      extraPortionCents: 0,
    });
    expect(
      offerRules({ ...UNSET, includedPersons: 2 }, DEFAULT_SUPPLEMENT_RULES),
    ).toMatchObject({ includedPersons: 2, extraPersonCents: 1500 });
    // 0 is a price: one more person for free, not « not set ».
    expect(
      offerRules({ ...UNSET, extraPersonCents: 0 }, DEFAULT_SUPPLEMENT_RULES)
        .extraPersonCents,
    ).toBe(0);
  });

  const OWN = offerRules(
    {
      includedPersons: 2,
      extraPersonCents: 1800,
      includedPortions: 4,
      extraPortionCents: 300,
    },
    DEFAULT_SUPPLEMENT_RULES,
  );
  const price = (persons: number, portions: number[], rules = OWN) =>
    supplementsFor(
      { persons, portions, extraMeals: 0, shoppingFeeCents: 0, formule: false },
      rules,
    );

  it('charges each portion beyond those included, dish by dish', () => {
    expect(price(2, [4, 4, 4]).extraPortionsCents).toBe(0);
    expect(price(2, [5, 4, 6]).extraPortionsCents).toBe(900); // (1 + 0 + 2) × 3 €
    expect(price(2, [20, 20, 20]).extraPortionsCents).toBe(14400); // 48 × 3 €
    // Fewer portions on one dish never pay for another.
    expect(price(2, [2, 6, 4]).extraPortionsCents).toBe(600);
    // Half portions (a child) cost half.
    expect(price(2, [4.5]).extraPortionsCents).toBe(150);
  });

  it('gives each extra person their own portions: they are not paid twice', () => {
    expect(coveredPortions(2, OWN)).toBe(4);
    expect(coveredPortions(3, OWN)).toBe(6); // 4 for 2 is 2 each
    expect(price(3, [6, 6, 6])).toMatchObject({
      extraPersonsCents: 1800,
      extraPortionsCents: 0,
    });
    expect(price(3, [7, 6, 6]).extraPortionsCents).toBe(300);
    // An uneven share rounds up, to the client's benefit: 3 for 2 is 2 each.
    expect(coveredPortions(3, { ...OWN, includedPortions: 3 })).toBe(5);
    // Fewer people than included, or no headcount: what the offer says.
    expect(coveredPortions(1, OWN)).toBe(4);
    expect(coveredPortions(null, OWN)).toBe(4);
  });

  it('leaves portions free on an offer that sets none, and on a formule', () => {
    expect(price(2, [20, 20], RULES).extraPortionsCents).toBe(0);
    expect(coveredPortions(2, RULES)).toBeNull();
    expect(
      supplementsFor(
        {
          persons: 8,
          portions: [20],
          extraMeals: 0,
          shoppingFeeCents: 0,
          formule: true,
        },
        OWN,
      ).extraPortionsCents,
    ).toBe(0);
  });

  it('counts in the total, and in what is left after the tax credit', () => {
    expect(bookingAmounts(15000, price(3, [7, 6, 6]))).toMatchObject({
      priceCents: 15000,
      extraPersonsCents: 1800,
      extraPortionsCents: 300,
      amountTtc: 17100,
      amountAfterTax: 8550,
    });
  });
});

describe('booking pricing', () => {
  it('charges adults beyond those included, the extra dishes asked for, and the shopping apart', () => {
    const lines = supplementsFor(
      { persons: 5, portions: [], extraMeals: 3, shoppingFeeCents: 1500, formule: false },
      RULES,
    );

    expect(lines).toEqual({
      extraPersonsCents: 3000, // 2 × 15 €
      extraMealsCents: 2400, // 3 × 8 €
      extraPortionsCents: 0,
      shoppingFeeCents: 1500,
    });
    expect(bookingAmounts(18000, lines)).toEqual({
      priceCents: 18000,
      ...lines,
      amountTtc: 24900,
      amountAfterTax: 12450,
    });
  });

  it('adds nothing within what the price covers, or with no headcount given', () => {
    expect(
      supplementsFor(
        { persons: 3, portions: [], extraMeals: 0, shoppingFeeCents: 0, formule: false },
        RULES,
      ),
    ).toEqual({
      extraPersonsCents: 0,
      extraMealsCents: 0,
      extraPortionsCents: 0,
      shoppingFeeCents: 0,
    });
    expect(
      supplementsFor(
        {
          persons: null,
          portions: [],
          extraMeals: 0,
          shoppingFeeCents: 0,
          formule: false,
        },
        RULES,
      ),
    ).toEqual({
      extraPersonsCents: 0,
      extraMealsCents: 0,
      extraPortionsCents: 0,
      shoppingFeeCents: 0,
    });
  });

  it('treats a formule as a package: the shopping only, its own after-credit price', () => {
    const lines = supplementsFor(
      { persons: 8, portions: [], extraMeals: 4, shoppingFeeCents: 1000, formule: true },
      RULES,
    );

    expect(lines).toEqual({
      extraPersonsCents: 0,
      extraMealsCents: 0,
      extraPortionsCents: 0,
      shoppingFeeCents: 1000,
    });
    expect(bookingAmounts(24900, lines, 12450)).toMatchObject({
      amountTtc: 25900,
      amountAfterTax: 12950,
    });
  });

  it('charges the shopping only when the batch cooker does it', () => {
    const offer = { shoppingIncluded: true, shoppingFeeCents: 1500 };
    expect(shoppingFee(offer, false)).toBe(1500);
    expect(shoppingFee(offer, true)).toBe(0);
    expect(shoppingFee({ ...offer, shoppingIncluded: false }, false)).toBe(0);
  });

  it('reprices by the difference, keeping the base price and an admin’s amount', () => {
    const booked = {
      priceCents: 18000,
      extraPersonsCents: 0,
      extraMealsCents: 0,
      extraPortionsCents: 0,
      shoppingFeeCents: 1500,
      amountTtc: 19000, // an admin's discount of 5 €
      amountAfterTax: 9500,
    };

    expect(
      reprice(booked, {
        extraPersonsCents: 1500,
        extraMealsCents: 800,
        extraPortionsCents: 300,
        shoppingFeeCents: 0,
      }),
    ).toEqual({
      extraPersonsCents: 1500,
      extraMealsCents: 800,
      extraPortionsCents: 300,
      shoppingFeeCents: 0,
      amountTtc: 20100,
      amountAfterTax: 10050,
    });
  });

  it('reads the saved rules, falling back field by field', async () => {
    const db = {
      platformSetting: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ value: { extraMealCents: 1000, includedPersons: -1 } }),
      },
    };

    await expect(supplementRulesInForce(db as never)).resolves.toEqual({
      ...DEFAULT_SUPPLEMENT_RULES,
      extraMealCents: 1000,
    });
  });
});
