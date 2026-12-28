import { NO_CODES } from '../codes/testing/no-codes';
import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../prisma/prisma.service';
import { AllergiesService } from '../allergies/allergies.service';
import { HEALTH_CONSENT } from '../allergies/domain/allergies.rules';
import { BookingsService } from '../bookings/bookings.service';
import { bookingsServices } from '../bookings/testing/bookings-services';
import { CONTRACT_TERMS } from '../bookings/domain/contract.rules';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { AssistantReader } from './assistant/assistant-reader.service';
import { MenuAssistantService } from './assistant/menu-assistant.service';
import { MealPlansService } from './meal-plans.service';

/**
 * Menu, groceries, booking and list, against a real Postgres: what the client ticked
 * while planning is what the batch cooker reads. Skipped unless `MEAL_PLANS_IT_DB`
 * names a migrated database (it writes and deletes its own rows):
 *
 *   MEAL_PLANS_IT_DB=postgresql://… npx jest meal-plans.integration
 */
const DB = process.env.MEAL_PLANS_IT_DB;
const suite = DB ? describe : describe.skip;

suite('from the menu to the shopping list, on a real database', () => {
  let prisma: PrismaService;
  let plans: MealPlansService;
  let assistant: MenuAssistantService;
  let bookings: BookingsService;
  let lists: ShoppingListsService;
  const tag = randomUUID().slice(0, 8);
  const clerk = `mp_cl_${tag}`;
  const ids = { client: '', chef: '', profile: '', offer: '' };
  const meals: Record<string, string> = {};
  const notifications = { notify: jest.fn().mockResolvedValue({ id: randomUUID() }) };
  const reader = { message: jest.fn(), photo: jest.fn() };
  const users = {
    ensurePersistedFromClerk: (id: string) =>
      prisma.user.findUniqueOrThrow({ where: { clerkUserId: id } }),
    assertNoConflictingProfile: jest.fn(),
    getProfileByClerkUserId: jest.fn(),
  };

  const line = (name: string, qty: number, unit: string, aisle: string) => ({
    name,
    qty,
    unit,
    aisle,
  });

  beforeAll(async () => {
    const config = new ConfigService({ supabase: { dbUrl: DB } });
    prisma = new PrismaService(config);
    await prisma.$connect();
    lists = new ShoppingListsService(prisma);
    plans = new MealPlansService(prisma, users as never, new ConfigService({}));
    assistant = new MenuAssistantService(
      prisma,
      plans,
      reader as unknown as AssistantReader,
      new AllergiesService(prisma, users as never, notifications as never),
    );
    ({ bookings } = bookingsServices(
      prisma,
      users as never,
      lists,
      { assertBookable: jest.fn() } as never,
      { record: jest.fn() } as never,
      {} as never,
      new ConfigService({}),
      { assertCommune: jest.fn(), checkStreet: jest.fn() } as never,
      notifications as never,
      {} as never,
      {} as never,
      NO_CODES,
    ));
    const client = await prisma.user.create({
      data: {
        clerkUserId: clerk,
        email: `mp-client-${tag}@test.fr`,
        fullName: 'Sophie Test',
        clientProfile: {
          create: {
            allergiesNone: true,
            allergiesDeclaredAt: new Date(),
            householdAdults: 2,
            householdKids: 2,
          },
        },
      },
    });
    const chef = await prisma.user.create({
      data: {
        clerkUserId: `mp_ch_${tag}`,
        email: `mp-chef-${tag}@test.fr`,
        role: 'chef',
      },
    });
    const profile = await prisma.chefProfile.create({
      data: {
        userId: chef.id,
        displayName: 'Amina Test',
        isActive: true,
        isVerified: true,
        pantryStaples: ['Huile d’olive'],
      },
    });
    const offer = await prisma.serviceOffer.create({
      data: {
        chefProfileId: profile.id,
        name: 'Semaine famille',
        durationMinutes: 180,
        priceCents: 15_000,
        mealsIncluded: 2,
        shoppingIncluded: true,
      },
    });
    Object.assign(ids, {
      client: client.id,
      chef: chef.id,
      profile: profile.id,
      offer: offer.id,
    });
    const dishes = [
      {
        key: 'poulet',
        name: 'Poulet basquaise',
        allergens: [],
        allergensNone: true,
        ingredients: [
          line('Poulet', 800, 'g', 'boucherie'),
          line('Riz basmati', 300, 'g', 'epicerie-salee'),
          line('Huile d’olive', 30, 'ml', 'epicerie-salee'),
        ],
      },
      {
        key: 'satay',
        name: 'Boeuf satay',
        allergens: ['peanuts'],
        allergensNone: false,
        ingredients: [
          line('Boeuf', 600, 'g', 'boucherie'),
          line('Riz basmati', 200, 'g', 'epicerie-salee'),
        ],
      },
      {
        key: 'dal',
        name: 'Dal de lentilles',
        allergens: [],
        allergensNone: true,
        ingredients: [line('Lentilles corail', 300, 'g', 'epicerie-salee')],
      },
    ];
    for (const { key, ...dish } of dishes) {
      const row = await prisma.meal.create({
        data: {
          ...dish,
          chefProfileId: profile.id,
          category: 'main',
          portions: 4,
          prepTime: 20,
          cookTime: 20,
          status: 'published',
          allergensVerifiedAt: new Date(),
        },
      });
      meals[key] = row.id;
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.mealPlan.deleteMany({ where: { clientId: ids.client } });
    const rows = await prisma.booking.findMany({
      where: { clientId: ids.client },
      select: { id: true },
    });
    const bookingIds = rows.map((b) => b.id);
    await prisma.shoppingList.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.meal.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.serviceOffer.deleteMany({ where: { id: ids.offer } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.profile } });
    await prisma.clientProfile.deleteMany({ where: { userId: ids.client } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.client, ids.chef] } } });
    await prisma.$disconnect();
  });

  it('fills a menu, and one draft only', async () => {
    const first = await plans.start(clerk, { serviceOfferId: ids.offer });
    expect(first.items).toHaveLength(2);
    expect(first.persons).toBe(3);
    await plans.start(clerk, {
      serviceOfferId: ids.offer,
      mealIds: [meals.poulet, meals.satay],
    });
    expect(await prisma.mealPlan.count({ where: { clientId: ids.client } })).toBe(1);
  });

  it('two clicks at once change the menu once', async () => {
    const { plan } = await plans.current(clerk);
    const itemId = plan!.items[0].id;
    const both = await Promise.allSettled([
      plans.replace(clerk, itemId, meals.dal),
      plans.replace(clerk, itemId, meals.dal),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled').length).toBeGreaterThan(0);
    await plans.start(clerk, {
      serviceOfferId: ids.offer,
      mealIds: [meals.poulet, meals.satay],
    });
  });

  it('adds the groceries of the two dishes for the people', async () => {
    await plans.update(clerk, { persons: 4 });
    const { groups, providedByChef } = await plans.groceries(clerk);
    const lines = groups.flatMap((group) => group.lines);
    expect(lines.find((l) => l.name === 'Riz basmati')).toMatchObject({
      qty: 500,
      unit: 'g',
    });
    expect(providedByChef.map((l) => l.name)).toEqual(['Huile d’olive']);
  });

  it('an allergy confirmed to the assistant joins the profile and clears the menu', async () => {
    reader.message.mockResolvedValue(null);
    const asked = await assistant.ask(clerk, 'Sans arachide');
    expect(asked.reply.allergy?.dishes).toEqual(['Boeuf satay']);
    const before = await prisma.clientProfile.findUniqueOrThrow({
      where: { userId: ids.client },
    });
    expect(before.allergies).toEqual([]);

    // Two confirmations at once: neither is lost.
    await Promise.all([
      assistant.confirmAllergy(clerk, {
        codes: ['peanuts'],
        custom: [],
        consentVersion: HEALTH_CONSENT.version,
      }),
      assistant.confirmAllergy(clerk, {
        codes: [],
        custom: ['kiwi'],
        consentVersion: HEALTH_CONSENT.version,
      }),
    ]);
    const profile = await prisma.clientProfile.findUniqueOrThrow({
      where: { userId: ids.client },
    });
    expect(profile.allergies).toEqual(['peanuts']);
    expect(profile.customAllergies).toEqual(['kiwi']);
    expect(profile.allergiesNone).toBe(false);
    const { plan } = await plans.current(clerk);
    expect(plan!.items.map((i) => i.dish.name).sort()).toEqual([
      'Dal de lentilles',
      'Poulet basquaise',
    ]);
  });

  it('refuses the dish it cleared, by whatever door', async () => {
    const { plan } = await plans.current(clerk);
    await expect(plans.replace(clerk, plan!.items[0].id, meals.satay)).rejects.toThrow();
    await expect(
      plans.swapFor(clerk, [{ itemId: plan!.items[0].id, mealId: meals.satay }]),
    ).rejects.toThrow();
    await expect(
      plans.start(clerk, { serviceOfferId: ids.offer, mealIds: [meals.satay] }),
    ).rejects.toThrow();
  });

  it('books the menu, and the list arrives with « J’ai déjà » ticked', async () => {
    await plans.setPantry(clerk, [
      { name: 'Riz basmati', unit: 'g', have: true, qty: null, source: 'client' },
    ]);
    const { plan } = await plans.current(clerk);
    const booking = await bookings.create('client', clerk, {
      serviceOfferId: ids.offer,
      startsAt: new Date(Date.now() + 10 * 24 * 3600_000),
      persons: 4,
      addressLine: '1 rue de France',
      addressCity: 'Nice',
      addressPostalCode: '06000',
      meals: plan!.items.map((item) => ({ mealId: item.dish.id })),
      mealPlanId: plan!.id,
      consents: {
        version: CONTRACT_TERMS.version,
        cgv: true,
        deboursMandate: true,
        earlyExecution: true,
      },
    });
    const taken = await prisma.mealPlan.findUniqueOrThrow({ where: { id: plan!.id } });
    expect(taken.bookingId).toBe(booking.id);
    // The draft is gone: the next menu starts afresh.
    expect((await plans.current(clerk)).plan).toBeNull();

    await lists.regenerateForBooking(booking.id);
    await lists.send(booking.id);
    const list = await prisma.shoppingList.findUniqueOrThrow({
      where: { bookingId: booking.id },
    });
    expect(list.clientMarks).toEqual([
      expect.objectContaining({ name: 'Riz basmati', unit: 'g', alreadyHave: true }),
    ]);
  });
});
