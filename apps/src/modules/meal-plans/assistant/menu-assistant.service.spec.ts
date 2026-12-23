import { HEALTH_CONSENT } from '../../allergies/domain/allergies.rules';
import { ALL_DISHES, allergies, dish, DISHES } from '../domain/fixtures';
import type { PlanDish } from '../domain/dish.rules';
import type { DishWish } from '../domain/menu.rules';
import { emptyRequest, type MenuRequest } from '../domain/request.rules';
import { MenuAssistantService } from './menu-assistant.service';

/** The assistant with everything around it faked: only its decisions are real. */
function setup(
  options: {
    menu?: PlanDish[];
    dishes?: PlanDish[];
    included?: number | null;
    profile?: ReturnType<typeof allergies> | null;
    pantry?: unknown[];
  } = {},
) {
  const dishes = options.dishes ?? ALL_DISHES;
  const profile = {
    ...(options.profile === null ? {} : (options.profile ?? allergies())),
    dietaryPreferences: [],
    dislikes: [],
    favorites: [],
    spiceLevel: null,
  };
  const menu = options.menu ?? [DISHES.poulet, DISHES.saumon, DISHES.gratin];
  const plan = {
    id: 'plan',
    chefProfileId: 'chef',
    persons: 4,
    pantry: options.pantry ?? [],
    chefProfile: { displayName: 'Amina B.' },
    serviceOffer: {
      mealsIncluded: options.included === undefined ? menu.length : options.included,
      shoppingIncluded: true,
    },
    items: menu.map((meal, position) => ({
      id: `item-${position}`,
      mealId: meal.id,
      position,
      meal,
    })),
  };
  const meal = (id: string) => dishes.find((d) => d.id === id)!;
  const plans = {
    clientId: jest.fn().mockResolvedValue('client'),
    required: jest.fn(async () => ({ ...plan, items: [...plan.items] })),
    draft: jest.fn(async () => ({ ...plan, items: [...plan.items] })),
    view: jest.fn().mockResolvedValue({}),
    swap: jest.fn(async (_: string, swaps: { itemId: string; mealId: string }[]) => {
      plan.items = plan.items.map((item) => {
        const swap = swaps.find((s) => s.itemId === item.id);
        return swap ? { ...item, mealId: swap.mealId, meal: meal(swap.mealId) } : item;
      });
    }),
    addFor: jest.fn(async (_: string, mealId: string) => {
      const position = plan.items.length;
      plan.items.push({ id: `item-${position}`, mealId, position, meal: meal(mealId) });
    }),
    removeFor: jest.fn(async (_: string, itemId: string) => {
      plan.items = plan.items.filter((item) => item.id !== itemId);
    }),
    updateFor: jest.fn(async (_: string, data: { persons?: number }) => {
      plan.persons = data.persons ?? plan.persons;
      return { groceriesEstimate: null, groceriesBudget: null };
    }),
    savePantry: jest.fn(async (_: string, items: unknown[]) => {
      plan.pantry = items;
    }),
    linesOf: jest.fn().mockReturnValue([]),
  };
  const prisma = {
    clientProfile: {
      findUnique: jest.fn(async () => (options.profile === null ? null : profile)),
    },
    meal: { findMany: jest.fn().mockResolvedValue(dishes) },
    booking: { findMany: jest.fn().mockResolvedValue([]) },
    shoppingList: { findMany: jest.fn().mockResolvedValue([]) },
    clientTasteNote: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const reader = { message: jest.fn(), photo: jest.fn() };
  const added = {
    add: jest.fn(async (_: string, input: { codes: string[]; custom: string[] }) => {
      const known = profile as { allergies?: string[]; customAllergies?: string[] };
      known.allergies = [...(known.allergies ?? []), ...input.codes];
      known.customAllergies = [...(known.customAllergies ?? []), ...input.custom];
    }),
  };
  const service = new MenuAssistantService(
    prisma as never,
    plans as never,
    reader as never,
    added as never,
  );
  const logs: unknown[] = [];
  jest.spyOn(service['logger'], 'log').mockImplementation((line) => void logs.push(line));
  const says = (request: Partial<MenuRequest>, words: string[] = []) =>
    reader.message.mockResolvedValue({
      request: { ...emptyRequest(), ...request },
      allergies: words,
    });
  return {
    service,
    plans,
    reader,
    added,
    says,
    logs,
    menu: () => plan.items.map((item) => item.meal.name),
  };
}

const change = (want: DishWish, over: object = {}) => ({
  action: 'replace' as const,
  day: null,
  dish: null,
  want,
  ...over,
});

describe('an allergy named to the assistant', () => {
  it('comes back to be confirmed, with the dishes it touches, and changes nothing', async () => {
    const t = setup({ menu: [DISHES.satay, DISHES.poulet] });
    const { reply } = await t.service.ask('clerk', 'Sans arachide');
    expect(reply.allergy).toMatchObject({
      codes: ['peanuts'],
      labels: ['arachides'],
      dishes: ['Poulet satay'],
      more: false,
      consent: { version: HEALTH_CONSENT.version },
    });
    expect(t.menu()).toEqual(['Poulet satay', 'Poulet basquaise']);
    expect(t.added.add).not.toHaveBeenCalled();
    // « Sans arachide » says it all: no model is paid to read it.
    expect(t.reader.message).not.toHaveBeenCalled();
  });

  it('is kept when the model misses it', async () => {
    const t = setup();
    t.says({ changes: [change({ diets: ['vegetarian'] }, { day: 'lundi' })] });
    const { reply } = await t.service.ask(
      'clerk',
      'Lundi quelque chose de végétarien, et mon fils est allergique aux œufs',
    );
    expect(reply.allergy).toMatchObject({ codes: ['eggs'], more: true });
    expect(t.plans.swap).not.toHaveBeenCalled();
  });

  it('is kept when only the model sees it', async () => {
    const t = setup();
    t.says({}, ['cacahuètes']);
    const { reply } = await t.service.ask('clerk', 'Léo gonfle quand il mange des M&M’s');
    expect(reply.allergy?.codes).toEqual(['peanuts']);
  });

  it('is kept when the model does not answer', async () => {
    const t = setup();
    t.reader.message.mockResolvedValue(null);
    const { reply } = await t.service.ask(
      'clerk',
      'Je suis allergique au lait et je voudrais un menu plus léger que d’habitude',
    );
    expect(reply.allergy?.codes).toEqual(['milk']);
    expect(reply.allergy?.more).toBe(true);
  });

  it('is kept when the 14 do not cover it', async () => {
    const t = setup();
    t.says({});
    const { reply } = await t.service.ask('clerk', 'Ma fille est allergique au kiwi');
    expect(reply.allergy).toMatchObject({ codes: [], custom: ['kiwi'] });
  });

  it('once confirmed, leaves no dish that holds it', async () => {
    const t = setup({ menu: [DISHES.satay, DISHES.poulet] });
    const { reply } = await t.service.confirmAllergy('clerk', {
      codes: ['peanuts'],
      custom: [],
      consentVersion: HEALTH_CONSENT.version,
    });
    expect(t.added.add).toHaveBeenCalledTimes(1);
    expect(t.menu()).not.toContain('Poulet satay');
    expect(t.menu()).toHaveLength(2);
    expect(reply.changes).toHaveLength(1);
    expect(reply.changes[0].before).toBe('Poulet satay');
  });

  it('takes the dish out when nothing can replace it, and says so', async () => {
    const t = setup({
      menu: [DISHES.satay, DISHES.poulet],
      dishes: [DISHES.satay, DISHES.poulet],
    });
    const { reply } = await t.service.confirmAllergy('clerk', {
      codes: ['peanuts'],
      custom: [],
      consentVersion: HEALTH_CONSENT.version,
    });
    expect(t.menu()).toEqual(['Poulet basquaise']);
    expect(reply.paragraphs.join(' ')).toContain('J’ai retiré **Poulet satay**');
  });

  it('can never be taken away here', async () => {
    const t = setup({
      profile: allergies({ allergies: ['peanuts'], allergiesNone: false }),
    });
    const { reply } = await t.service.ask(
      'clerk',
      'Je ne suis plus allergique aux arachides',
    );
    expect(reply.paragraphs[0]).toContain('jamais en retirer');
    expect(t.reader.message).not.toHaveBeenCalled();
  });

  it('already declared is not asked twice, and the rest of the message is done', async () => {
    const t = setup({
      profile: allergies({ allergies: ['peanuts'], allergiesNone: false }),
      menu: [DISHES.poulet, DISHES.saumon, DISHES.gratin],
    });
    t.says({ changes: [change({ diets: ['vegetarian'] }, { day: 'lundi' })] });
    const { reply } = await t.service.ask(
      'clerk',
      'Je suis allergique aux arachides, et lundi je voudrais du végétarien',
    );
    expect(reply.allergy).toBeNull();
    expect(t.menu()[0]).toBe('Chili sin carne');
  });

  it('is in no log', async () => {
    const t = setup();
    t.says({});
    await t.service.ask('clerk', 'Ma fille Zoé est allergique au kiwi et aux arachides');
    const logged = JSON.stringify(t.logs);
    for (const word of ['kiwi', 'peanuts', 'arachide', 'Zoé']) {
      expect(logged).not.toContain(word);
    }
  });
});

describe('no dish the household cannot eat', () => {
  it('is proposed, whatever is asked for', async () => {
    const t = setup({
      profile: allergies({ allergies: ['peanuts'], allergiesNone: false }),
      menu: [DISHES.dal, DISHES.gratin],
    });
    t.says({ changes: [change({ include: ['satay'] }, { day: 'lundi' })] });
    const { reply } = await t.service.ask(
      'clerk',
      'Lundi le poulet satay s’il vous plaît',
    );
    expect(t.plans.swap).not.toHaveBeenCalled();
    expect(reply.paragraphs[0]).toContain('Je ne trouve pas');
  });

  it('is proposed before the client answered the allergy question', async () => {
    const t = setup({ profile: null });
    const { reply } = await t.service.ask('clerk', 'mercredi végétarien');
    expect(t.plans.swap).not.toHaveBeenCalled();
    expect(reply.paragraphs[0]).toContain('a une allergie');
  });

  it('comes from the fridge menu', async () => {
    const t = setup({
      profile: allergies({ allergies: ['peanuts'], allergiesNone: false }),
    });
    const { reply } = await t.service.cookFridge('clerk', [
      { name: 'Poulet', qty: 700, unit: 'g' },
      { name: 'Beurre de cacahuète', qty: 100, unit: 'g' },
    ]);
    const names = reply.menu!.dishes.map((d) => d.name);
    expect(names).not.toContain('Poulet satay');
    expect(names).not.toContain('Boulettes maison');
  });
});

describe('what the client asks', () => {
  it('« mercredi végétarien » needs no model', async () => {
    const t = setup();
    const { reply } = await t.service.ask('clerk', 'Mercredi végétarien');
    expect(t.reader.message).not.toHaveBeenCalled();
    expect(t.menu()).toEqual(['Poulet basquaise', 'Chili sin carne', 'Gratin de courge']);
    expect(reply.changes[0]).toMatchObject({
      day: 'mercredi',
      before: 'Saumon, riz et brocoli',
    });
  });

  it('« plus rapide » changes the longest dish for a shorter one', async () => {
    const t = setup();
    const { reply } = await t.service.ask('clerk', 'Plus rapide');
    expect(t.menu()).toContain('Dal de lentilles corail');
    expect(reply.paragraphs[0]).toContain('25 min au lieu de 50');
  });

  it('one more dish than the offer covers is a proposal, not a change', async () => {
    const t = setup();
    t.says({ changes: [change({ include: ['lentille'] }, { action: 'add' })] });
    const { reply } = await t.service.ask('clerk', 'Ajoute un plat avec des lentilles');
    expect(t.plans.swap).not.toHaveBeenCalled();
    expect(reply.proposal).toMatchObject({ accept: 'Remplacer', decline: 'Non merci' });
    expect(reply.proposal!.swaps[0].mealId).toBe('Dal de lentilles corail');
  });

  it('a day without a dish is said, not guessed', async () => {
    const t = setup();
    const { reply } = await t.service.ask('clerk', 'Dimanche végétarien');
    expect(reply.paragraphs[0]).toContain('Il n’y a pas de plat prévu le dimanche');
    expect(t.plans.swap).not.toHaveBeenCalled();
  });

  it('a pasted list makes a menu to approve, with what each dish answers', async () => {
    const t = setup({ included: 4 });
    t.says({
      wishes: [
        { text: 'Poulet', want: { include: ['poulet'] } },
        { text: 'Du poisson', want: { include: ['poisson'] } },
        { text: 'Des lentilles', want: { include: ['lentille'] } },
        { text: 'Des sushis', want: { include: ['sushi'] } },
      ],
      whole: { text: 'Rien de trop épicé', want: { mild: true } },
    });
    const { reply } = await t.service.ask(
      'clerk',
      'poulet\ndu poisson\ndes lentilles\ndes sushis\nrien de trop épicé',
    );
    expect(t.plans.swap).not.toHaveBeenCalled();
    expect(reply.paragraphs[0]).toContain('vos 5 envies d’un coup');
    expect(reply.paragraphs[1]).toContain('J’ai écarté Chili sin carne');
    expect(reply.paragraphs[2]).toContain('des sushis');
    expect(reply.menu!.dishes).toHaveLength(4);
    expect(reply.menu!.dishes.slice(1, 3)).toEqual([
      expect.objectContaining({ name: 'Saumon, riz et brocoli', why: 'du poisson' }),
      expect.objectContaining({ name: 'Dal de lentilles corail', why: 'des lentilles' }),
    ]);
  });

  it('a change that leaves the fridge half used is asked first', async () => {
    const line = (name: string, qty: number) => ({
      name,
      qty,
      unit: 'piece',
      aisle: 'x',
    });
    const frittata = dish({
      name: 'Frittata',
      ingredients: [line('Courgettes', 1), line('Œufs', 6)],
    });
    const gratin = dish({
      name: 'Gratin courgettes et œufs',
      ingredients: [line('Courgettes', 1), line('Œufs', 6)],
    });
    const curry = dish({ name: 'Curry doux', ingredients: [line('Patate douce', 2)] });
    const soupe = dish({ name: 'Soupe de courge', ingredients: [line('Courge', 1)] });
    const t = setup({
      menu: [frittata, soupe],
      dishes: [frittata, gratin, curry, soupe],
      pantry: [
        { name: 'Courgettes', unit: 'piece', have: true, qty: 1, source: 'fridge' },
        { name: 'Œufs', unit: 'piece', have: true, qty: 6, source: 'fridge' },
      ],
    });
    t.says({ changes: [change({ include: ['curry'] }, { dish: 'frittata' })] });
    const { reply } = await t.service.ask('clerk', 'Un curry à la place de la frittata');
    expect(t.plans.swap).not.toHaveBeenCalled();
    expect(reply.paragraphs[0]).toContain('**1 courgette et 6 œufs**');
    expect(reply.proposal!.swaps.map((s) => s.mealId)).toEqual([
      'Curry doux',
      'Gratin courgettes et œufs',
    ]);
  });

  it('without an answer from the model, says so and changes nothing', async () => {
    const t = setup();
    t.reader.message.mockResolvedValue(null);
    const { reply } = await t.service.ask(
      'clerk',
      'Un menu qui change un peu de d’habitude',
    );
    expect(reply.paragraphs[0]).toContain('Artemis ne répond pas');
    expect(t.plans.swap).not.toHaveBeenCalled();
  });
});
