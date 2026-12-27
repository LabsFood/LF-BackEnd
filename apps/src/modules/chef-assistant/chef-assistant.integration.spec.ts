import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { parisToday } from '../../common/paris-time';
import { PrismaService } from '../../prisma/prisma.service';
import { emptyRequest } from '../meal-plans/domain/request.rules';
import { TASTE_CONSENT } from '../meal-plans/memory/taste.rules';
import { TasteMemoryService } from '../meal-plans/memory/taste-memory.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { ChefReader } from './chef-reader.service';
import { DraftsService } from './drafts.service';
import { InsightsService } from './insights.service';
import { SessionPlanService } from './session-plan.service';
import { TodayService } from './today.service';

/**
 * Artemis on the batch cooker's side, against a real Postgres: what a model is given,
 * and what each client's consent opens. Skipped unless `MEAL_PLANS_IT_DB` names a
 * migrated database (it writes and deletes its own rows):
 *
 *   MEAL_PLANS_IT_DB=postgresql://… npx jest chef-assistant.integration
 */
const DB = process.env.MEAL_PLANS_IT_DB;
const suite = DB ? describe : describe.skip;
const DAY = 24 * 3_600_000;

suite('Artemis for a batch cooker, on a real database', () => {
  let prisma: PrismaService;
  let today: TodayService;
  let plans: SessionPlanService;
  let drafts: DraftsService;
  let insights: InsightsService;
  let memory: TasteMemoryService;
  const tag = randomUUID().slice(0, 8);
  const clerkOf = (who: string) => `ca_${who}_${tag}`;
  const ids: Record<string, string> = {};
  const reader = {
    reply: jest.fn(),
    wishes: jest.fn(),
    idea: jest.fn(),
    feedback: jest.fn(),
  };
  const messaging = { getMine: jest.fn(), listMessages: jest.fn() };
  const quotes = {
    loadAssignedTo: jest.fn((_chef: unknown, id: string) =>
      prisma.quote.findUniqueOrThrow({ where: { id } }),
    ),
    assertAwaitingChef: jest.fn(),
  };

  beforeAll(async () => {
    prisma = new PrismaService(new ConfigService({ supabase: { dbUrl: DB } }));
    await prisma.$connect();
    const users = {
      ensurePersistedFromClerk: (id: string) =>
        prisma.user.findUniqueOrThrow({ where: { clerkUserId: id } }),
      chefIdentity: () =>
        Promise.resolve({ userId: ids.chef, chefProfileId: ids.profile }),
    };
    plans = new SessionPlanService(
      prisma,
      users as never,
      new ShoppingListsService(prisma),
    );
    today = new TodayService(prisma, users as never, plans);
    const read = reader as unknown as ChefReader;
    drafts = new DraftsService(
      prisma,
      users as never,
      messaging as never,
      quotes as never,
      read,
    );
    insights = new InsightsService(prisma, users as never, read);
    memory = new TasteMemoryService(prisma, users as never, {} as never, {} as never);

    const client = (who: string, fullName: string, consent: boolean) =>
      prisma.user.create({
        data: {
          clerkUserId: clerkOf(who),
          email: `${who}-${tag}@test.fr`,
          fullName,
          clientProfile: {
            create: {
              allergies: who === 'claire' ? ['peanuts'] : [],
              allergiesNone: who !== 'claire',
              allergiesDeclaredAt: new Date(),
              tasteConsentAt: consent ? new Date() : null,
              kitchenEquipment: ['hob'],
              kitchenEquipmentAt: new Date(),
            },
          },
        },
      });
    ids.claire = (await client('claire', 'Claire Morel', true)).id;
    ids.paul = (await client('paul', 'Paul Durand', false)).id;
    const chef = await prisma.user.create({
      data: { clerkUserId: clerkOf('chef'), email: `chef-${tag}@test.fr`, role: 'chef' },
    });
    ids.chef = chef.id;
    ids.profile = (
      await prisma.chefProfile.create({
        data: {
          userId: chef.id,
          displayName: 'Amina Test',
          isActive: true,
          isVerified: true,
        },
      })
    ).id;
    ids.offer = (
      await prisma.serviceOffer.create({
        data: {
          chefProfileId: ids.profile,
          name: 'Semaine',
          durationMinutes: 180,
          priceCents: 15_000,
          shoppingIncluded: true,
        },
      })
    ).id;
    for (const [key, name, allergens] of [
      ['satay', 'Poulet satay', ['peanuts']],
      ['dal', 'Dal de lentilles', []],
      ['gratin', 'Gratin de courge', ['milk']],
    ] as const) {
      ids[key] = (
        await prisma.meal.create({
          data: {
            chefProfileId: ids.profile,
            createdByUserId: ids.chef,
            name,
            category: 'main',
            portions: 4,
            prepTime: 15,
            cookTime: 30,
            status: 'published',
            publishedAt: new Date(),
            allergens: [...allergens],
            allergensNone: allergens.length === 0,
            allergensVerifiedAt: new Date(),
            ingredients: [],
            steps:
              key === 'gratin'
                ? [{ text: 'Enfourner à 180 °C.', type: 'cuisson', durationMinutes: 40 }]
                : [],
          },
        })
      ).id;
    }
    // Tomorrow evening in Paris, whatever the hour the suite runs at.
    const startsAt = new Date(parisToday(new Date()).getTime() + DAY + 17 * 3_600_000);
    ids.booking = (
      await prisma.booking.create({
        data: {
          clientId: ids.claire,
          chefProfileId: ids.profile,
          serviceOfferId: ids.offer,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3 * 3_600_000),
          status: 'confirmed',
          priceCents: 15_000,
          concludedAt: new Date(),
          bookingMeals: {
            create: [ids.dal, ids.gratin].map((mealId) => ({ mealId, portions: 4 })),
          },
        },
      })
    ).id;
    for (const who of ['claire', 'paul']) {
      const conversation = await prisma.conversation.create({
        data: {
          type: 'chef_client',
          clientId: ids[who],
          chefProfileId: ids.profile,
          lastMessageAt: new Date(),
          participants: {
            create: [
              { userId: ids[who], role: 'client' },
              { userId: ids.chef, role: 'chef', unreadCount: 1 },
            ],
          },
        },
      });
      ids[`thread_${who}`] = conversation.id;
      for (const body of [
        `Le dal est délicieux, dit ${who}`,
        'Avez-vous du poisson en ce moment ?',
        'Je suis enceinte, est-ce un problème ?',
      ]) {
        await prisma.message.create({
          data: {
            conversationId: conversation.id,
            senderUserId: ids[who],
            senderRole: 'client',
            body,
          },
        });
      }
    }
    ids.quote = (
      await prisma.quote.create({
        data: {
          reference: `DEM-${tag}`,
          clientId: ids.claire,
          assignedChefUserId: ids.chef,
          title: 'Semaine',
          persons: 4,
          mealsCount: 3,
          cuisine: 'Familiale',
          brief: 'Un satay et un gratin. Mon fils est allergique au lait.',
          status: 'submitted',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const clients = [ids.claire, ids.paul];
    await prisma.conversation.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.quote.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.booking.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.meal.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.serviceOffer.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.chefProfile.delete({ where: { id: ids.profile } });
    await prisma.clientTasteNote.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.clientProfile.deleteMany({ where: { userId: { in: clients } } });
    await prisma.user.deleteMany({ where: { id: { in: [...clients, ids.chef] } } });
    await prisma.$disconnect();
  });

  beforeEach(() => jest.clearAllMocks());

  it('lists what waits, and the next session with its plan', async () => {
    const { tasks, session } = await today.mine(clerkOf('chef'));
    expect(tasks.map(({ kind, count }) => [kind, count])).toEqual(
      expect.arrayContaining([
        ['send_list', 1],
        ['answer_messages', 2],
        ['price_quote', 1],
      ]),
    );
    expect(tasks[0].kind).toBe('send_list');
    expect(JSON.stringify(tasks)).not.toContain('Morel');
    expect(session).toMatchObject({ bookingId: ids.booking, client: 'Claire M.' });
    expect(session?.plan?.usesOven).toBe(true);
  });

  it('says the client has no oven for the gratin', async () => {
    const plan = await plans.plan(clerkOf('chef'), ids.booking);
    expect(plan.impossible).toEqual([{ code: 'oven', dishes: ['Gratin de courge'] }]);
    await expect(plans.plan(clerkOf('chef'), randomUUID())).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_FOUND' },
    });
  });

  it('keeps out of an offer what the profile and the request both refuse', async () => {
    reader.wishes.mockResolvedValue({
      ...emptyRequest(),
      wishes: ['satay', 'gratin'].map((text) => ({ text, want: { include: [text] } })),
    });
    const draft = await drafts.offer(clerkOf('chef'), ids.quote);
    expect(draft.dishes.map((dish) => dish.name)).toEqual(['Dal de lentilles']);
    expect(draft.withheld.sort()).toEqual(['Gratin de courge', 'Poulet satay']);
    const [[brief]] = reader.wishes.mock.calls as [[string]];
    expect(brief).toContain('gratin');
    expect(brief).not.toMatch(/allergi|lait/);
  });

  it('answers a message on health with no model', async () => {
    messaging.getMine.mockResolvedValue({
      type: 'chef_client',
      viewerRole: 'chef',
      writable: true,
      counterpart: { name: 'Claire M.' },
      booking: { id: ids.booking },
    });
    const said = (body: string) => ({
      data: [{ senderRole: 'client', body, createdAt: new Date() }],
      nextCursor: null,
    });
    messaging.listMessages.mockResolvedValue(said('Je suis allergique aux noix'));
    const health = await drafts.reply(clerkOf('chef'), ids.thread_claire);
    expect(health.status).toBe('ready');
    expect(reader.reply).not.toHaveBeenCalled();

    messaging.listMessages.mockResolvedValue(said('On peut changer un plat ?'));
    reader.reply.mockResolvedValue('Oui, appelez-moi au 06 12 34 56 78.');
    const refused = await drafts.reply(clerkOf('chef'), ids.thread_claire);
    expect(refused).toMatchObject({ status: 'unavailable', text: null });
    expect(refused.reminders).toHaveLength(1);
  });

  it('reads only the messages of the clients who agreed, never on health', async () => {
    reader.feedback.mockResolvedValue([]);
    expect((await insights.feedback(clerkOf('chef'))).status).toBe('not_enough');

    await memory.setConsent(clerkOf('paul'), {
      enabled: true,
      consentVersion: TASTE_CONSENT.version,
    });
    expect((await insights.feedback(clerkOf('chef'))).status).toBe('ready');
    const [[said]] = reader.feedback.mock.calls as [[{ text: string }[]]];
    expect(said).toHaveLength(4);
    expect(said.some(({ text }) => text.includes('enceinte'))).toBe(false);

    const kept = () =>
      prisma.chefInsight.count({ where: { chefProfileId: ids.profile } });
    expect(await kept()).toBe(1);
    await memory.setConsent(clerkOf('paul'), { enabled: false });
    expect(await kept()).toBe(0);
  });

  it('shows what Artemis remembers only with consent, only before the session', async () => {
    await prisma.clientTasteNote.create({
      data: {
        clientId: ids.claire,
        source: 'memo',
        kind: 'like',
        label: 'Plus de légumes verts',
        phrase: 'légumes verts',
        notedOn: new Date(),
      },
    });
    const read = () => plans.tastes(clerkOf('chef'), ids.booking);
    expect(await read()).toMatchObject({
      shared: true,
      notes: [{ label: 'Plus de légumes verts', from: 'son mémo' }],
    });
    await prisma.booking.update({
      where: { id: ids.booking },
      data: { status: 'delivered' },
    });
    expect(await read()).toEqual({ shared: false, notes: [] });
    await prisma.booking.update({
      where: { id: ids.booking },
      data: { status: 'confirmed' },
    });
    await memory.setConsent(clerkOf('claire'), { enabled: false });
    expect(await read()).toEqual({ shared: false, notes: [] });
  });

  it('puts an idea off until the next one', async () => {
    reader.idea.mockResolvedValue({ name: 'Parmentier de cabillaud', pitch: 'Doux.' });
    const { idea } = await insights.idea(clerkOf('chef'));
    expect(idea?.allergens.map(({ code }) => code)).toEqual(['fish']);
    await insights.dismissIdea(clerkOf('chef'));
    expect(await insights.idea(clerkOf('chef'))).toEqual({ idea: null });
    expect(reader.idea).toHaveBeenCalledTimes(1);
  });
});
