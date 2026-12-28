import { ALL_DISHES as all, dish, household } from '../../meal-plans/domain/fixtures';
import { emptyRequest } from '../../meal-plans/domain/request.rules';
import {
  closestOffer,
  type DraftRequest,
  offerDishes,
  type PastOffer,
  readableBrief,
} from './offer-draft.rules';

const wish = (...texts: string[]) => ({
  ...emptyRequest(),
  wishes: texts.map((text) => ({ text, want: { include: [text] } })),
});
const request = (over: Partial<DraftRequest> = {}): DraftRequest => ({
  count: 3,
  household: household(),
  allergies: [],
  text: '',
  wishes: wish(),
  ...over,
});

describe('offerDishes', () => {
  it('answers the wishes with the batch cooker’s own dishes, then completes', () => {
    const { dishes, express } = offerDishes(all, request({ wishes: wish('lentilles') }));
    expect(dishes[0]).toMatchObject({
      name: 'Dal de lentilles corail',
      answers: 'lentilles',
    });
    expect(dishes).toHaveLength(3);
    expect(dishes.slice(1).every((one) => one.answers === null)).toBe(true);
    expect(express).toEqual([]);
  });

  it('names an express dish for a wish nothing answers, and counts it', () => {
    const { dishes, express } = offerDishes(all, request({ wishes: wish('tajine') }));
    expect(express).toEqual(['tajine']);
    expect(dishes).toHaveLength(2);
    // Words that name no food are not a dish to write.
    const vague = { ...emptyRequest(), wishes: [{ text: 'repas de famille', want: {} }] };
    expect(offerDishes(all, request({ wishes: vague })).express).toEqual([]);
  });

  it('keeps out what the request itself says, whether typed in a box or in a sentence', () => {
    const boxes = offerDishes(
      all,
      request({ allergies: ['Arachides'], wishes: wish('satay') }),
    );
    const words = offerDishes(
      all,
      request({
        text: 'Mon fils est allergique aux cacahuètes. On rêve de satay.',
        wishes: wish('satay'),
      }),
    );
    for (const draft of [boxes, words]) {
      expect(draft.dishes.map((one) => one.name)).not.toContain('Poulet satay');
      // Said to the batch cooker, not replaced in silence.
      expect(draft.withheld).toEqual(['Poulet satay']);
      expect(draft.express).toEqual([]);
    }
  });

  it('still drafts when the client never answered, never with unverified allergens', () => {
    const unknown = household({ allergies: null });
    const doubt = dish({ name: 'Plat à vérifier', allergensVerifiedAt: null });
    const { dishes } = offerDishes([...all, doubt], request({ household: unknown }));
    expect(dishes).toHaveLength(3);
    expect(dishes.map((one) => one.name)).not.toContain('Plat à vérifier');
  });

  it('makes a menu without the wishes when they could not be read', () => {
    expect(offerDishes(all, request({ wishes: null })).dishes).toHaveLength(3);
  });
});

describe('readableBrief', () => {
  it('sends no sentence on an allergy or somebody’s health', () => {
    expect(
      readableBrief(
        'Un repas pour les 40 ans de Paul. Ma mère est diabétique. Sans fruits à coque !\nPlutôt du poisson.',
      ),
    ).toBe('Un repas pour les 40 ans de Paul.\nPlutôt du poisson.');
  });
});

describe('closestOffer', () => {
  const offer = (over: Partial<PastOffer>): PastOffer => ({
    clientPriceCents: 16_500,
    vatRateBps: 1000,
    on: new Date('2026-11-10'),
    persons: 4,
    mealsCount: 5,
    accepted: false,
    ...over,
  });

  it('takes the accepted one first, then the latest, nearly the same size', () => {
    const accepted = offer({ accepted: true });
    const later = offer({ on: new Date('2026-12-01'), clientPriceCents: 18_000 });
    const bigger = offer({ persons: 12, accepted: true });
    const ask = { persons: 4, mealsCount: 5 };
    expect(closestOffer([bigger, later, accepted], ask)).toBe(accepted);
    expect(closestOffer([bigger, later], ask)).toBe(later);
    expect(closestOffer([bigger], ask)).toBeNull();
  });
});
