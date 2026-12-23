import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { DAY_MS } from '../../common/paris-time';
import { BookingStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MealPlansService } from '../meal-plans/meal-plans.service';
import { PreparedMenuCron } from '../meal-plans/memory/prepared-menu.cron';
import { TASTE_CONSENT, type TasteEntry } from '../meal-plans/memory/taste.rules';
import { TasteMemoryService } from '../meal-plans/memory/taste-memory.service';
import { FridgeService } from './fridge.service';
import { HouseholdStatsService } from './household-stats.service';
import { MemosService } from './memos.service';
import { passMemosOn } from './pass-memos';

/**
 * Between two sessions, against a real Postgres: the fridge, the notes, what Artemis
 * remembers and the menu it prepares on Sunday. Skipped unless `MEAL_PLANS_IT_DB` names
 * a migrated database (it writes and deletes its own rows):
 *
 *   MEAL_PLANS_IT_DB=postgresql://… npx jest household.integration
 */
const DB = process.env.MEAL_PLANS_IT_DB;
const suite = DB ? describe : describe.skip;

suite('between two sessions, on a real database', () => {
  let prisma: PrismaService;
  let fridge: FridgeService;
  let memos: MemosService;
  let memory: TasteMemoryService;
  let stats: HouseholdStatsService;
  let cron: PreparedMenuCron;
  const tag = randomUUID().slice(0, 8);
  const clerk = `hh_cl_${tag}`;
  const ids = { client: '', chef: '', profile: '', offer: '', conversation: '' };
  const meals: Record<string, string> = {};
  const notifications = { notify: jest.fn().mockResolvedValue({}) };
  const reader = { read: jest.fn() };
  const users = {
    ensurePersistedFromClerk: (id: string) =>
      prisma.user.findUniqueOrThrow({ where: { clerkUserId: id } }),
  };
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

  const session = (startsAt: Date, dishes: string[], extra: object = {}) =>
    prisma.booking.create({
      data: {
        reference: `HH-${randomUUID().slice(0, 12)}`,
        clientId: ids.client,
        chefProfileId: ids.profile,
        serviceOfferId: ids.offer,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3 * 3_600_000),
        createdAt: new Date(startsAt.getTime() - 5 * DAY_MS),
        status: BookingStatus.delivered,
        priceCents: 16_500,
        amountTtc: 16_500,
        amountAfterTax: 8_250,
        bookingMeals: {
          create: dishes.map((key) => ({ mealId: meals[key], portions: 4 })),
        },
        ...extra,
      },
    });

  beforeAll(async () => {
    prisma = new PrismaService(new ConfigService({ supabase: { dbUrl: DB } }));
    await prisma.$connect();
    const config = new ConfigService({});
    const plans = new MealPlansService(prisma, users as never, config);
    memory = new TasteMemoryService(
      prisma,
      users as never,
      reader as never,
      notifications as never,
    );
    fridge = new FridgeService(prisma, users as never);
    memos = new MemosService(prisma, users as never, memory);
    stats = new HouseholdStatsService(prisma, users as never, config);
    cron = new PreparedMenuCron(prisma, plans, memory, notifications as never);

    const client = await prisma.user.create({
      data: {
        clerkUserId: clerk,
        email: `hh-client-${tag}@test.fr`,
        clientProfile: {
          create: { allergiesNone: true, allergiesDeclaredAt: now, householdAdults: 2 },
        },
      },
    });
    const chef = await prisma.user.create({
      data: {
        clerkUserId: `hh_ch_${tag}`,
        email: `hh-chef-${tag}@test.fr`,
        role: 'chef',
      },
    });
    const profile = await prisma.chefProfile.create({
      data: {
        userId: chef.id,
        displayName: 'Amina Test',
        isActive: true,
        isVerified: true,
      },
    });
    const offer = await prisma.serviceOffer.create({
      data: {
        chefProfileId: profile.id,
        name: 'Semaine',
        durationMinutes: 180,
        priceCents: 16_500,
        mealsIncluded: 2,
      },
    });
    Object.assign(ids, {
      client: client.id,
      chef: chef.id,
      profile: profile.id,
      offer: offer.id,
    });
    const dishes = {
      dal: { name: 'Dal de lentilles', days: 3, spicy: false },
      curry: { name: 'Curry de pois chiches', days: 4, spicy: true },
      gratin: { name: 'Gratin de courge', days: 4, spicy: false },
    };
    for (const [key, { name, days, spicy }] of Object.entries(dishes)) {
      const row = await prisma.meal.create({
        data: {
          name,
          chefProfileId: profile.id,
          category: 'main',
          portions: 4,
          prepTime: 20,
          cookTime: 20,
          status: 'published',
          allergensNone: true,
          allergensVerifiedAt: now,
          publishedAt: key === 'gratin' ? ago(3) : ago(200),
          storage: { days, method: 'fridge' },
          ingredients: [
            { name, qty: 1, unit: 'kg', aisle: 'epicerie-salee' },
            ...(spicy
              ? [{ name: 'Piment', qty: 1, unit: 'piece', aisle: 'epices' }]
              : []),
          ],
        },
      });
      meals[key] = row.id;
    }
    const conversation = await prisma.conversation.create({
      data: { type: 'chef_client', clientId: client.id, chefProfileId: profile.id },
    });
    ids.conversation = conversation.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    const mine = { clientId: ids.client };
    await prisma.clientTasteNote.deleteMany({ where: mine });
    await prisma.clientMemo.deleteMany({ where: mine });
    await prisma.mealPlan.deleteMany({ where: mine });
    await prisma.message.deleteMany({ where: { conversationId: ids.conversation } });
    await prisma.conversation.deleteMany({ where: { id: ids.conversation } });
    await prisma.booking.deleteMany({ where: mine });
    await prisma.meal.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.serviceOffer.deleteMany({ where: { id: ids.offer } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.profile } });
    await prisma.clientProfile.deleteMany({ where: { userId: ids.client } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.client, ids.chef] } } });
    await prisma.$disconnect();
  });

  it('shows what is left, marks a dish eaten once, and undoes it', async () => {
    const last = await session(ago(2), ['dal', 'curry']);
    await session(ago(30), ['dal'], { bookingMeals: undefined });

    const before = await fridge.mine(clerk);
    expect(before.left).toBe(2);
    expect(before.sessions[0].dishes.map((d) => d.name)).toEqual([
      'Dal de lentilles',
      'Curry de pois chiches',
    ]);

    const after = await fridge.mark(clerk, last.id, meals.dal, true);
    expect([after.left, after.eaten]).toEqual([1, 1]);
    expect(after.gone).toEqual([
      expect.objectContaining({ name: 'Dal de lentilles', reason: 'eaten' }),
    ]);
    // Twice the same click changes nothing.
    await expect(fridge.mark(clerk, last.id, meals.dal, true)).resolves.toBeTruthy();
    expect((await fridge.mark(clerk, last.id, meals.dal, false)).left).toBe(2);
    await expect(fridge.mark(clerk, last.id, meals.gratin, true)).rejects.toMatchObject({
      response: { code: 'FRIDGE_DISH_NOT_FOUND' },
    });
    await fridge.mark(clerk, last.id, meals.dal, true);
  });

  it('takes a note, uses it, and passes it on with the next session', async () => {
    const added = await memos.add(clerk, 'Le curry était trop épicé');
    expect(added.allergyToDeclare).toBe(false);
    expect((await memory.mine(clerk)).notes).toEqual([
      expect.objectContaining({ label: 'Moins épicé', from: 'Votre mémo' }),
    ]);
    expect((await memos.add(clerk, 'Pas de four cette semaine')).memos).toHaveLength(2);
    // A practical note is not a taste.
    expect((await memory.mine(clerk)).notes).toHaveLength(1);
    expect(
      (await memos.add(clerk, 'Ma nièce est allergique aux arachides')).allergyToDeclare,
    ).toBe(true);

    const next = await session(new Date(now.getTime() + 20 * DAY_MS), ['gratin'], {
      status: BookingStatus.pending,
    });
    expect(await passMemosOn(prisma, ids.client, next.id)).toBe(3);
    expect((await memos.mine(clerk)).memos.every((m) => m.taken && m.booking)).toBe(true);
    // The session is cancelled: the notes are open again.
    await prisma.booking.update({
      where: { id: next.id },
      data: { status: BookingStatus.cancelled },
    });
    const reopened = (await memos.mine(clerk)).memos;
    expect(reopened.every((m) => !m.taken && !m.booking)).toBe(true);
    await memos.remove(clerk, reopened.find((m) => m.text.includes('nièce'))!.id);
  });

  it('reads messages only once allowed, and forgets them when it is not any more', async () => {
    await prisma.message.create({
      data: {
        conversationId: ids.conversation,
        senderUserId: ids.client,
        senderRole: 'client',
        body: 'Le dal était délicieux, on en veut encore',
      },
    });
    await prisma.message.create({
      data: {
        conversationId: ids.conversation,
        senderUserId: ids.chef,
        senderRole: 'chef',
        body: 'Merci, je préfère cuisiner sans oignons',
      },
    });
    reader.read.mockImplementation(async (entries: TasteEntry[]) =>
      entries.flatMap((entry, i) =>
        entry.text.includes('délicieux')
          ? [
              {
                entry: i + 1,
                kind: 'like',
                label: 'Aime le dal',
                dish: 'Dal de lentilles',
                words: null,
              },
            ]
          : [],
      ),
    );

    await memory.learn(ids.client);
    const read = (reader.read.mock.calls as [TasteEntry[]][]).flatMap(([e]) => e);
    expect(read.some((entry) => entry.source === 'messages')).toBe(false);

    await expect(
      memory.setConsent(clerk, { enabled: true, consentVersion: 'old' }),
    ).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
    await memory.setConsent(clerk, {
      enabled: true,
      consentVersion: TASTE_CONSENT.version,
    });
    reader.read.mockClear();
    await memory.learn(ids.client);
    const [entries] = reader.read.mock.calls[0] as [TasteEntry[]];
    expect(entries.map((e) => e.text).join()).toContain('délicieux');
    // Never what the batch cooker wrote.
    expect(entries.map((e) => e.text).join()).not.toContain('oignons');
    expect((await memory.mine(clerk)).notes).toContainEqual(
      expect.objectContaining({ label: 'Aime le dal', from: 'Messages avec Amina' }),
    );

    const off = await memory.setConsent(clerk, { enabled: false });
    expect(off.enabled).toBe(false);
    expect(off.notes.map((n) => n.source)).toEqual(['memo']);
  });

  it('asks to declare an allergy found in a message, without keeping it', async () => {
    await memory.setConsent(clerk, {
      enabled: true,
      consentVersion: TASTE_CONSENT.version,
    });
    await prisma.message.create({
      data: {
        conversationId: ids.conversation,
        senderUserId: ids.client,
        senderRole: 'client',
        body: 'Au fait je suis allergique aux noix de cajou',
      },
    });
    notifications.notify.mockClear();
    reader.read.mockClear();
    await memory.learn(ids.client);
    expect(notifications.notify).toHaveBeenCalledWith(ids.client, 'allergy.to_declare', {
      type: 'user',
      id: ids.client,
    });
    // The sentence itself never leaves for the model.
    expect(JSON.stringify(reader.read.mock.calls)).not.toMatch(/cajou|allerg/i);
    const { notes } = await memory.mine(clerk);
    expect(notes.some((note) => /noix|allerg/i.test(note.label))).toBe(false);
  });

  it('prepares one menu a week: what was liked, a new dish, what it left out', async () => {
    notifications.notify.mockClear();
    expect(await cron.prepare(ids.client)).toBe(true);
    const plan = await prisma.mealPlan.findFirstOrThrow({
      where: { clientId: ids.client, bookingId: null },
      include: { items: true },
    });
    expect(plan.preparedAt).not.toBeNull();
    const reasons = Object.fromEntries(plan.items.map((i) => [i.mealId, i.reason]));
    expect(reasons).toEqual({
      [meals.dal]: 'vous l’avez écrit à Amina',
      [meals.gratin]: 'nouveauté d’Amina',
    });
    expect(plan.leftOut).toEqual([
      'J’ai écarté Curry de pois chiches : « moins épicé », dans votre mémo.',
    ]);
    expect(notifications.notify).toHaveBeenCalledWith(ids.client, 'meal_plan.ready', {
      type: 'meal_plan',
      id: plan.id,
    });
    // Another replica, or a second run the same day.
    expect(await cron.prepare(ids.client)).toBe(false);
  });

  it('never replaces a menu the client is working on', async () => {
    await prisma.clientProfile.updateMany({
      where: { userId: ids.client },
      data: { menuPreparedOn: null },
    });
    await prisma.mealPlan.updateMany({
      where: { clientId: ids.client },
      data: { preparedAt: null },
    });
    expect(await cron.prepare(ids.client)).toBe(false);
  });

  it('counts only what took place', async () => {
    const { all } = await stats.mine(clerk);
    expect(all).toMatchObject({
      sessions: 2,
      hoursSaved: 4,
      taxCreditCents: 16_500,
      homemadeMeals: 8,
      differentRecipes: 2,
      eatenInTime: { count: 1, total: 1 },
    });
    // 165 € after credit for 8 meals.
    expect(all.mealPrice?.ttcCents).toBe(2063);
  });
});
