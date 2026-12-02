import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateServiceOfferDto,
  OfferPriceQueryDto,
  UpdateServiceOfferDto,
} from './service-offer.dto';

const VALID = { name: 'Douceur', priceCents: 18000, mealsIncluded: 3 };

/** As the API's ValidationPipe does: transform, then refuse what is not declared. */
async function check<T extends object>(type: new () => T, body: object) {
  const errors = await validate(plainToInstance(type, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

describe('CreateServiceOfferDto', () => {
  it('accepts an offer without a duration', async () => {
    expect(await check(CreateServiceOfferDto, VALID)).toEqual([]);
  });

  it('requires a dish count: more dishes is a custom request', async () => {
    const { mealsIncluded: _, ...noCount } = VALID;
    expect(await check(CreateServiceOfferDto, noCount)).toEqual(['mealsIncluded']);
    expect(await check(CreateServiceOfferDto, { ...VALID, mealsIncluded: null })).toEqual(
      ['mealsIncluded'],
    );
  });

  it('keeps the dish count between 1 and 20', async () => {
    expect(await check(CreateServiceOfferDto, { ...VALID, mealsIncluded: 0 })).toEqual([
      'mealsIncluded',
    ]);
    expect(await check(CreateServiceOfferDto, { ...VALID, mealsIncluded: 21 })).toEqual([
      'mealsIncluded',
    ]);
  });
});

describe('people and portions of an offer (decision of 29/11)', () => {
  const OWN = {
    includedPersons: 2,
    extraPersonCents: 1800,
    includedPortions: 4,
    extraPortionCents: 300,
  };

  it('are optional, and may be put back to the platform’s rule', async () => {
    expect(await check(CreateServiceOfferDto, { ...VALID, ...OWN })).toEqual([]);
    expect(
      await check(UpdateServiceOfferDto, {
        includedPersons: null,
        extraPersonCents: null,
        includedPortions: null,
        extraPortionCents: null,
      }),
    ).toEqual([]);
  });

  it.each([
    ['includedPersons', 0],
    ['includedPersons', 21],
    ['includedPersons', 2.5],
    ['includedPersons', '2'],
    ['extraPersonCents', -1],
    ['extraPersonCents', 100_001],
    ['extraPersonCents', 17.5],
    ['includedPortions', 0],
    ['includedPortions', 51],
    ['extraPortionCents', -300],
    ['extraPortionCents', Number.NaN],
  ])('refuses %s = %p', async (field, value) => {
    for (const type of [CreateServiceOfferDto, UpdateServiceOfferDto]) {
      expect(await check(type, { ...VALID, ...OWN, [field]: value })).toEqual([field]);
    }
  });
});

describe('OfferPriceQueryDto', () => {
  it('bounds the portions and the dishes asked for', async () => {
    expect(await check(OfferPriceQueryDto, { portions: 2.5, meals: 3 })).toEqual([]);
    expect(await check(OfferPriceQueryDto, { portions: 0, meals: 21 })).toEqual([
      'portions',
      'meals',
    ]);
    expect(await check(OfferPriceQueryDto, { portions: 51 })).toEqual(['portions']);
  });
});

describe('UpdateServiceOfferDto', () => {
  it('leaves the dish count out of a partial update', async () => {
    expect(await check(UpdateServiceOfferDto, { priceCents: 100 })).toEqual([]);
  });

  it('refuses to clear the dish count', async () => {
    expect(await check(UpdateServiceOfferDto, { mealsIncluded: null })).toEqual([
      'mealsIncluded',
    ]);
  });
});
