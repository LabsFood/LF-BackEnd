import { ConflictException, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { BookingStatus, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { UsersService } from '../users/users.service';
import { codeOf } from './dishes.test-helpers';
import { MissionsService } from './missions.service';

const FUTURE = new Date(Date.now() + 7 * 24 * 3600 * 1000);

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: 'b1',
  chefProfileId: 'chef-1',
  clientId: 'client-1',
  status: BookingStatus.confirmed as BookingStatus,
  startsAt: FUTURE,
  persons: 3,
  shoppingByClient: false,
  bookingMeals: [
    {
      mealId: 'dish-1',
      recipeVersion: 2,
      meal: {
        id: 'dish-1',
        allergens: ['celery'],
        allergensNone: false,
        allergensVerifiedAt: new Date(),
      },
    },
  ],
  ...overrides,
});

const PINNED = {
  mealId: 'dish-1',
  portions: 3,
  meal: {
    id: 'dish-1',
    name: 'Poulet rôti',
    country: 'FR',
    category: 'main',
    dietaryTags: [],
    customDiets: [],
    allergens: ['celery'],
    allergensNone: false,
    customAllergens: [],
    recipeVersion: 3,
    chefProfileId: 'chef-1' as string | null,
  },
  recipe: {
    version: 2,
    portions: 3,
    ingredients: [{ name: 'Ail', qty: 3, unit: 'gousse', aisle: 'fruits-legumes' }],
    steps: ['Éplucher'],
    reheating: null,
    storage: null as unknown,
  },
};

/** `as`: who calls — the booking's chef, an admin, its client, or a stranger. */
function missions(as: 'chef' | 'admin' | 'client' | 'stranger', row = booking()) {
  const user = {
    id: as === 'client' ? 'client-1' : `${as}-user`,
    role: as === 'admin' ? UserRole.admin : UserRole.client,
  };
  const prisma = {
    booking: {
      findUnique: jest.fn(async () => row),
      findMany: jest.fn(async (): Promise<unknown[]> => []),
      update: jest.fn(async (_args: unknown): Promise<unknown> => ({})),
    },
    bookingMeal: {
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        reheatingNote: null,
        storageNote: null,
        ...data,
      })),
    },
    // Recettes lot 3: the client's allergies, read again before a re-pin.
    clientProfile: {
      findUnique: jest.fn(async (): Promise<unknown> => ({
        allergies: [],
        customAllergies: [],
        allergiesNone: true,
        allergiesDeclaredAt: new Date('2026-11-01'),
        healthConsentAt: new Date('2026-11-01'),
      })),
    },
    quote: { findFirst: jest.fn(async (): Promise<unknown> => null) },
    // Recettes lot 6: no grocery run by default (no card, no mandate payment).
    groceryRun: { findUnique: jest.fn(async (): Promise<unknown> => null) },
    // Recettes lot 3: the fridge threshold (none saved: the default) and the date history.
    platformSetting: { findUnique: jest.fn(async (): Promise<unknown> => null) },
    bookingMealDateChange: {
      create: jest.fn((args: unknown) => args),
      findMany: jest.fn(async (): Promise<unknown[]> => []),
    },
    user: { findMany: jest.fn(async (): Promise<unknown[]> => []) },
    $transaction: jest.fn(async (writes: unknown[]) => writes),
    chefProfile: {
      // By the caller's user id (who is this?) or by the booking's chef id (who to tell).
      findUnique: jest.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === 'chef-1'
          ? { id: 'chef-1', userId: 'chef-user' }
          : as === 'chef'
            ? { id: 'chef-1', pantryStaples: ['Sel'] }
            : null,
      ),
      update: jest.fn(async (_args: unknown) => ({})),
    },
  };
  const LIST = {
    generatedAt: new Date(),
    version: 0,
    sentAt: null,
    finalReceivedAt: null,
    groups: [],
  };
  const lists = {
    pinRecipes: jest.fn(async () => [PINNED]),
    regenerateForBooking: jest.fn(async () => ({})),
    view: jest.fn(async () => LIST),
    correct: jest.fn(async () => LIST),
    reset: jest.fn(async () => LIST),
    send: jest.fn(async () => ({ version: 1 })),
    submit: jest.fn(async () => ({ version: 1, marks: 1 })),
    saveMarks: jest.fn(async () => ({ version: 1, marks: 1, notify: true })),
    reply: jest.fn(async () => ({ replies: 1, notify: true })),
    announce: jest.fn(async () => undefined),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const notifications = { notify: jest.fn(async () => ({})) };
  const service = new MissionsService(
    prisma as unknown as PrismaService,
    { findByClerkId: jest.fn(async () => user) } as unknown as UsersService,
    lists as unknown as ShoppingListsService,
    audit as unknown as AuditService,
    notifications as unknown as NotificationsService,
  );
  return { service, prisma, lists, audit, notifications };
}

describe('MissionsService (FLOW-02 §7, §8)', () => {
  describe('who sees what', () => {
    it('hides the prestation from anyone but its chef, the admins and its client', async () => {
      await expect(
        missions('stranger').service.shoppingList('clerk', 'b1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      for (const who of ['chef', 'admin', 'client'] as const) {
        await expect(
          missions(who).service.shoppingList('clerk', 'b1'),
        ).resolves.toMatchObject({ missionId: 'b1', persons: 3 });
      }
    });

    it('lets only the chef change the shopping list', async () => {
      for (const who of ['admin', 'client'] as const) {
        const error = await missions(who)
          .service.resetShoppingList('clerk', 'b1')
          .catch((e: unknown) => e);
        expect(codeOf(error).code).toBe('CONTENT_NOT_OWNED');
      }
    });

    it('hands the fiche to the client only after the prestation', async () => {
      const early = await missions('client')
        .service.recipeSheet('clerk', 'b1', 'dish-1')
        .catch((e: unknown) => e);
      expect(codeOf(early).code).toBe('NOT_YET_AVAILABLE');

      const done = missions('client', booking({ status: BookingStatus.completed }));
      await expect(
        done.service.recipeSheet('clerk', 'b1', 'dish-1'),
      ).resolves.toBeDefined();
    });
  });

  it('shows the recipe cooked, scaled, and says a newer version exists', async () => {
    const sheet = await missions('chef').service.recipeSheet('clerk', 'b1', 'dish-1', 6);

    expect(sheet.portions).toBe(6);
    expect(sheet.recipe.ingredients).toEqual([
      { name: 'Ail', qty: 6, unit: 'gousse', aisle: 'fruits-legumes' },
    ]);
    expect(sheet.version).toEqual({ pinned: 2, current: 3, newerAvailable: true });
  });

  it('rounds each line by its unit (Recettes §4.12)', async () => {
    const { service, lists } = missions('chef');
    lists.pinRecipes.mockResolvedValue([
      {
        ...PINNED,
        recipe: {
          ...PINNED.recipe,
          ingredients: [
            { name: 'Ail', qty: 1, unit: 'clove', aisle: 'fruits-legumes' },
            { name: 'Sel', qty: 2.5, unit: 'g', aisle: 'epices' },
          ],
        },
      },
    ]);

    // 3 portions -> 4: 1.33 cloves go up to 2, 3.33 g keeps one decimal.
    const sheet = await service.recipeSheet('clerk', 'b1', 'dish-1', 4);

    expect(sheet.recipe.ingredients).toEqual([
      expect.objectContaining({ name: 'Ail', qty: 2 }),
      expect.objectContaining({ name: 'Sel', qty: 3.3 }),
    ]);
  });

  it('never hands a chef another chef’s recipe through a prestation', async () => {
    const { service, lists } = missions('chef');
    lists.pinRecipes.mockResolvedValue([
      { ...PINNED, meal: { ...PINNED.meal, chefProfileId: 'chef-2' } },
    ] as never);

    await expect(service.recipeSheet('clerk', 'b1', 'dish-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('answers 404 for a dish that is not part of the prestation', async () => {
    await expect(
      missions('chef').service.recipeSheet('clerk', 'b1', 'other-dish'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('reheating and storage notes belong to the prestation, not to the recipe', () => {
    const cooking = () =>
      booking({
        status: BookingStatus.cooking,
        bookingMeals: [
          { mealId: 'dish-1', recipeVersion: 2, reheatingNote: null, storageNote: null },
        ],
      });

    it('saves what the chef wrote for this dish of this prestation, trimmed', async () => {
      const { service, prisma } = missions('chef', cooking());

      const saved = await service.setDishNotes('clerk', 'b1', 'dish-1', {
        reheatingNote: '  Four 160 °C, 15 min, film retiré ',
        storageNote: 'Réfrigérateur, 3 jours',
      });

      expect(prisma.bookingMeal.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { bookingId_mealId: { bookingId: 'b1', mealId: 'dish-1' } },
          data: {
            reheatingNote: 'Four 160 °C, 15 min, film retiré',
            storageNote: 'Réfrigérateur, 3 jours',
          },
        }),
      );
      expect(saved).toEqual({
        reheatingNote: 'Four 160 °C, 15 min, film retiré',
        storageNote: 'Réfrigérateur, 3 jours',
      });
    });

    it('clears a note sent blank or null, and leaves the one not sent alone', async () => {
      const { service, prisma } = missions('chef', cooking());

      await service.setDishNotes('clerk', 'b1', 'dish-1', { reheatingNote: '   ' });
      expect(prisma.bookingMeal.update.mock.calls[0][0].data).toEqual({
        reheatingNote: null,
      });

      await service.setDishNotes('clerk', 'b1', 'dish-1', { storageNote: null });
      expect(prisma.bookingMeal.update.mock.calls[1][0].data).toEqual({
        storageNote: null,
      });
    });

    it('is open once the chef is cooking, and still after', async () => {
      for (const status of [
        BookingStatus.cooking,
        BookingStatus.delivered,
        BookingStatus.completed,
      ]) {
        const { service } = missions('chef', { ...cooking(), status });
        await expect(
          service.setDishNotes('clerk', 'b1', 'dish-1', { storageNote: 'Frigo' }),
        ).resolves.toBeDefined();
      }
    });

    it('is refused before the prestation: nothing was cooked yet', async () => {
      for (const status of [
        BookingStatus.pending,
        BookingStatus.confirmed,
        BookingStatus.shopping,
        BookingStatus.cancelled,
      ]) {
        const { service, prisma } = missions('chef', { ...cooking(), status });
        const error = await service
          .setDishNotes('clerk', 'b1', 'dish-1', { storageNote: 'Frigo' })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(codeOf(error).code).toBe('PRESTATION_NOT_STARTED');
        expect(prisma.bookingMeal.update).not.toHaveBeenCalled();
      }
    });

    it('lets only the chef of the prestation write them', async () => {
      for (const who of ['admin', 'client'] as const) {
        const error = await missions(who, cooking())
          .service.setDishNotes('clerk', 'b1', 'dish-1', { storageNote: 'Frigo' })
          .catch((e: unknown) => e);
        expect(codeOf(error).code).toBe('CONTENT_NOT_OWNED');
      }
    });

    it('answers 404 for a dish that is not part of the prestation', async () => {
      await expect(
        missions('chef', cooking()).service.setDishNotes('clerk', 'b1', 'other-dish', {
          storageNote: 'Frigo',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('shows them on the fiche beside the recipe advice, which they do not replace', async () => {
      const row = booking({
        status: BookingStatus.completed,
        bookingMeals: [
          {
            mealId: 'dish-1',
            recipeVersion: 2,
            reheatingNote: 'Four 160 °C',
            storageNote: 'Frigo, 3 jours',
          },
        ],
      });

      const sheet = await missions('client', row).service.recipeSheet(
        'clerk',
        'b1',
        'dish-1',
      );

      expect(sheet.notes).toEqual({
        reheating: 'Four 160 °C',
        storage: 'Frigo, 3 jours',
      });
      expect(sheet.recipe).toHaveProperty('reheating');
      expect(sheet.recipe).toHaveProperty('storage');
    });

    it('shows no notes for a prestation where the chef wrote none', async () => {
      const sheet = await missions('chef').service.recipeSheet('clerk', 'b1', 'dish-1');
      expect(sheet.notes).toEqual({ reheating: null, storage: null });
    });
  });

  describe('« à manger avant » and the conservation sheet (Recettes lot 3)', () => {
    // Cooked on 20/11 in Paris; the recipe keeps 3 days in the fridge.
    const cooked = (overrides: Record<string, unknown> = {}) =>
      booking({
        status: BookingStatus.delivered,
        startsAt: new Date('2026-11-20T08:00:00.000Z'),
        endsAt: new Date('2026-11-20T11:00:00.000Z'),
        ...overrides,
      });
    const withStorage = (m: ReturnType<typeof missions>) =>
      m.lists.pinRecipes.mockResolvedValue([
        {
          ...PINNED,
          recipe: { ...PINNED.recipe, storage: { method: 'fridge', days: 3 } },
        },
      ]);

    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-11-20T12:00:00.000Z') }));
    afterEach(() => jest.useRealTimers());

    it('proposes the prestation day plus the fridge days, and shows it to the client once delivered', async () => {
      const m = missions('client', cooked());
      withStorage(m);

      const sheet = await m.service.conservation('clerk', 'b1');

      expect(sheet.dishes[0].eatBefore).toMatchObject({
        date: '2026-11-23',
        setByChef: false,
        fridgeDays: 3,
        fridgeAlert: false,
      });
      expect(sheet).not.toHaveProperty('history');
    });

    it('keeps the sheet from the client before the dishes are delivered', async () => {
      const m = missions('client', cooked({ status: BookingStatus.cooking }));

      await expect(m.service.conservation('clerk', 'b1')).rejects.toMatchObject({
        response: { code: 'CONSERVATION_NOT_READY' },
      });
    });

    it('records the chef’s date and who set it, and alerts past 4 days', async () => {
      const m = missions('chef', cooked());
      withStorage(m);
      m.prisma.booking.findUnique.mockResolvedValueOnce(cooked()).mockResolvedValueOnce(
        cooked({
          bookingMeals: [
            {
              ...cooked().bookingMeals[0],
              eatBefore: new Date('2026-11-26T00:00:00.000Z'),
              eatBeforeSetAt: new Date(),
            },
          ],
        }),
      );

      const dish = await m.service.setEatBefore('clerk', 'b1', 'dish-1', {
        date: '2026-11-26',
      });

      expect(m.prisma.bookingMeal.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eatBefore: new Date('2026-11-26T00:00:00.000Z'),
            eatBeforeSetByUserId: 'chef-user',
          }),
        }),
      );
      expect(m.prisma.bookingMealDateChange.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ mealId: 'dish-1', changedByUserId: 'chef-user' }),
      });
      expect(dish.eatBefore).toMatchObject({
        setByChef: true,
        fridgeDays: 6,
        fridgeAlert: true,
      });
    });

    it('names who set a date for an admin, and only the role for the chef', async () => {
      const change = {
        mealId: 'dish-1',
        value: new Date('2026-11-24T00:00:00.000Z'),
        changedByUserId: 'chef-user',
        changedAt: new Date('2026-11-20T11:30:00.000Z'),
      };
      const chefAccount = {
        id: 'chef-user',
        fullName: 'Marie Dupont',
        role: UserRole.client,
        chefProfile: { displayName: 'Chez Marie' },
      };

      const admin = missions('admin', cooked());
      withStorage(admin);
      admin.prisma.bookingMealDateChange.findMany.mockResolvedValue([change]);
      admin.prisma.user.findMany.mockResolvedValue([chefAccount]);
      const forAdmin = await admin.service.conservation('clerk', 'b1');
      expect(forAdmin.history?.[0]).toEqual({
        mealId: 'dish-1',
        value: '2026-11-24',
        changedAt: change.changedAt,
        changedBy: { id: 'chef-user', name: 'Chez Marie', role: 'chef' },
      });

      const chef = missions('chef', cooked());
      withStorage(chef);
      chef.prisma.bookingMealDateChange.findMany.mockResolvedValue([change]);
      chef.prisma.user.findMany.mockResolvedValue([chefAccount]);
      const forChef = await chef.service.conservation('clerk', 'b1');
      expect(forChef.history?.[0].changedBy).toEqual({ role: 'chef' });
    });

    it('refuses a day before the prestation', async () => {
      const m = missions('chef', cooked());

      await expect(
        m.service.setEatBefore('clerk', 'b1', 'dish-1', { date: '2026-11-19' }),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED', field: 'date' } });
      expect(m.prisma.bookingMeal.update).not.toHaveBeenCalled();
    });

    it('closes 24 hours after the prestation ends', async () => {
      jest.setSystemTime(new Date('2026-11-21T11:00:00.000Z'));
      const m = missions('chef', cooked());

      await expect(
        m.service.setEatBefore('clerk', 'b1', 'dish-1', { date: '2026-11-22' }),
      ).rejects.toMatchObject({ response: { code: 'EAT_BEFORE_CLOSED' } });
    });
  });

  describe('« Courses faites » (Recettes lot 4, LF-0284)', () => {
    it('asks for the receipts once the groceries are paid apart (lot 6)', async () => {
      const m = missions('chef');
      m.prisma.groceryRun.findUnique.mockResolvedValue({ status: 'confirmed' });
      await expect(
        m.service.validateGroceries('clerk', 'b1', { amountCents: 100 }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'GROCERY_RECEIPTS_REQUIRED' }),
      });
      expect(m.prisma.booking.update).not.toHaveBeenCalled();
    });

    it('records the confirmation, with the receipt total when typed', async () => {
      const m = missions('chef');
      m.prisma.booking.update.mockResolvedValue({
        groceriesValidatedAt: new Date('2026-11-19T15:00:00.000Z'),
        groceriesAmountCents: 6480,
      });

      const saved = await m.service.validateGroceries('clerk', 'b1', {
        amountCents: 6480,
      });

      expect(m.prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'b1' },
          data: { groceriesValidatedAt: expect.any(Date), groceriesAmountCents: 6480 },
        }),
      );
      expect(saved.groceries.amountCents).toBe(6480);
    });

    it('keeps the first date when confirmed again, and clears an amount left out', async () => {
      const first = new Date('2026-11-19T15:00:00.000Z');
      const m = missions('chef', booking({ groceriesValidatedAt: first }));
      m.prisma.booking.update.mockResolvedValue({
        groceriesValidatedAt: first,
        groceriesAmountCents: null,
      });

      await m.service.validateGroceries('clerk', 'b1', {});

      expect(m.prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { groceriesValidatedAt: first, groceriesAmountCents: null },
        }),
      );
    });

    it('is refused when the client shops, or once the dishes are delivered', async () => {
      const byClient = missions('chef', booking({ shoppingByClient: true }));
      await expect(
        byClient.service.validateGroceries('clerk', 'b1', {}),
      ).rejects.toMatchObject({
        response: { code: 'SHOPPING_BY_CLIENT' },
      });

      const done = missions('chef', booking({ status: BookingStatus.delivered }));
      await expect(
        done.service.validateGroceries('clerk', 'b1', {}),
      ).rejects.toMatchObject({
        response: { code: 'GROCERIES_NOT_OPEN' },
      });
    });
  });

  describe('re-pinning', () => {
    it('moves to the current recipes before the prestation, recorded', async () => {
      const { service, lists, audit } = missions('chef');

      await service.repin('clerk', 'b1');

      expect(lists.pinRecipes).toHaveBeenCalledWith('b1', { repin: true });
      expect(lists.regenerateForBooking).toHaveBeenCalledWith('b1');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'recipes.repinned', subjectId: 'b1' }),
      );
    });

    it('is refused once the menu is frozen, 72 hours before (Recettes lot 3)', async () => {
      const soon = missions(
        'chef',
        booking({ startsAt: new Date(Date.now() + 48 * 3600_000) }),
      );

      await expect(soon.service.repin('clerk', 'b1')).rejects.toMatchObject({
        response: { code: 'MENU_FROZEN' },
      });
      expect(soon.lists.pinRecipes).not.toHaveBeenCalled();
    });

    it('is refused when a current recipe holds an allergen the client declared', async () => {
      const allergic = missions('chef');
      allergic.prisma.clientProfile.findUnique.mockResolvedValue({
        allergies: ['celery'],
        customAllergies: [],
        allergiesNone: false,
        allergiesDeclaredAt: new Date('2026-11-01'),
        healthConsentAt: new Date('2026-11-01'),
      });

      await expect(allergic.service.repin('clerk', 'b1')).rejects.toMatchObject({
        response: { code: 'ALLERGEN_CONFLICT' },
      });
      expect(allergic.lists.pinRecipes).not.toHaveBeenCalled();
    });

    it('lets through a dish the client booked knowingly (decision of 29/11)', async () => {
      const row = booking();
      const knowing = missions('chef', {
        ...row,
        bookingMeals: row.bookingMeals.map((line) => ({
          ...line,
          allergyAckAt: new Date('2026-11-02'),
          allergensSnapshot: ['celery'],
        })),
      });
      knowing.prisma.clientProfile.findUnique.mockResolvedValue({
        allergies: ['celery'],
        customAllergies: [],
        allergiesNone: false,
        allergiesDeclaredAt: new Date('2026-11-01'),
        healthConsentAt: new Date('2026-11-01'),
      });

      await knowing.service.repin('clerk', 'b1');

      expect(knowing.lists.pinRecipes).toHaveBeenCalled();
    });

    it('is refused once the prestation has started', async () => {
      const started = missions(
        'chef',
        booking({ startsAt: new Date(Date.now() - 60_000) }),
      );
      await expect(started.service.repin('clerk', 'b1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('the list goes to the client and back (Recettes §10.7, case 1)', () => {
    const SUBJECT = { type: 'booking', id: 'b1' };
    const ANSWER = {
      version: 1,
      marks: [{ name: 'Ail', unit: 'gousse', alreadyHave: true }],
    };
    // Starts in an hour: noon the day before is already past.
    const tooLate = () => booking({ startsAt: new Date(Date.now() + 3600_000) });

    it('sends the list and tells the client, with the deadline and the status', async () => {
      const { service, lists, notifications } = missions('chef');

      const sent = await service.sendShoppingList('clerk', 'b1');

      expect(lists.send).toHaveBeenCalledWith('b1');
      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'shopping_list.sent',
        SUBJECT,
      );
      expect(sent).toMatchObject({ shoppingByClient: false, status: 'preparing' });
      expect(sent.deadline).toBeInstanceOf(Date);
    });

    it('calls a second send an update', async () => {
      const { service, lists, notifications } = missions('chef');
      lists.send.mockResolvedValueOnce({ version: 2 });

      await service.sendShoppingList('clerk', 'b1');

      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'shopping_list.updated',
        SUBJECT,
      );
    });

    it('still sends when the notification fails: the client sees the list anyway', async () => {
      const { service, notifications } = missions('chef');
      notifications.notify.mockRejectedValueOnce(new Error('down'));

      await expect(service.sendShoppingList('clerk', 'b1')).resolves.toMatchObject({
        missionId: 'b1',
      });
    });

    it('refuses to send after noon the day before', async () => {
      const { service, lists } = missions('chef', tooLate());

      const error = await service
        .sendShoppingList('clerk', 'b1')
        .catch((e: unknown) => e);

      expect(codeOf(error).code).toBe('SHOPPING_LIST_FROZEN');
      expect(lists.send).not.toHaveBeenCalled();
    });

    it('refuses both ways when the client does the shopping', async () => {
      const row = booking({ shoppingByClient: true });
      const chefSends = await missions('chef', row)
        .service.sendShoppingList('clerk', 'b1')
        .catch((e: unknown) => e);
      const clientAnswers = await missions('client', row)
        .service.submitShoppingList('clerk', 'b1', ANSWER)
        .catch((e: unknown) => e);

      expect(codeOf(chefSends).code).toBe('SHOPPING_BY_CLIENT');
      expect(codeOf(clientAnswers).code).toBe('SHOPPING_BY_CLIENT');
    });

    it('lets only the chef send and only the client answer', async () => {
      for (const who of ['admin', 'client'] as const) {
        const error = await missions(who)
          .service.sendShoppingList('clerk', 'b1')
          .catch((e: unknown) => e);
        expect(codeOf(error).code).toBe('CONTENT_NOT_OWNED');
      }
      for (const who of ['admin', 'chef'] as const) {
        const error = await missions(who)
          .service.submitShoppingList('clerk', 'b1', ANSWER)
          .catch((e: unknown) => e);
        expect(codeOf(error).code).toBe('CONTENT_NOT_OWNED');
      }
    });

    it('takes the final list against the deadline and tells the chef', async () => {
      const { service, lists, notifications } = missions('client');

      await service.submitShoppingList('clerk', 'b1', ANSWER);

      expect(lists.submit).toHaveBeenCalledWith('b1', ANSWER, expect.any(Date));
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        'shopping_list.final_received',
        SUBJECT,
      );
      expect(lists.view).toHaveBeenLastCalledWith('b1', { forClient: true });
    });

    it('shows the client their last answer, the others only an answer to the current list', async () => {
      for (const [who, forClient] of [
        ['client', true],
        ['chef', false],
        ['admin', false],
      ] as const) {
        const { service, lists } = missions(who);
        await service.shoppingList('clerk', 'b1');
        expect(lists.view).toHaveBeenCalledWith('b1', { forClient });
      }
    });

    it('shows the client who does the shopping their list: nothing is ever sent to them', async () => {
      const row = booking({ shoppingByClient: true });
      const client = missions('client', row);
      const chef = missions('chef', row);

      await client.service.shoppingList('clerk', 'b1');
      await chef.service.shoppingList('clerk', 'b1');

      expect(client.lists.view).toHaveBeenCalledWith('b1', {
        forClient: true,
        clientShops: true,
      });
      expect(chef.lists.view).toHaveBeenCalledWith('b1', { forClient: false });
    });

    it('pushes a correction to the client who does the shopping, and to no other', async () => {
      const byClient = missions('chef', booking({ shoppingByClient: true }));
      await byClient.service.correctShoppingList('clerk', 'b1', []);
      await byClient.service.resetShoppingList('clerk', 'b1');
      const byChef = missions('chef');
      await byChef.service.correctShoppingList('clerk', 'b1', []);

      expect(byClient.lists.announce.mock.calls).toEqual([
        ['b1', ['client-1']],
        ['b1', ['client-1']],
      ]);
      expect(byChef.lists.announce).not.toHaveBeenCalled();
    });

    it('shows the client the version sent, and says when the list is frozen', async () => {
      const { service, lists } = missions('client', tooLate());

      await service.shoppingList('clerk', 'b1');

      // Frozen: a list never sent is read as it is (shopping-lists.service).
      expect(lists.view).toHaveBeenCalledWith('b1', { forClient: true, frozen: true });
    });

    it('pushes the list to the client once sent, and to the chef once answered', async () => {
      const chef = missions('chef');
      await chef.service.sendShoppingList('clerk', 'b1');
      expect(chef.lists.announce).toHaveBeenCalledWith('b1', ['client-1']);

      const client = missions('client');
      await client.service.submitShoppingList('clerk', 'b1', ANSWER);
      expect(client.lists.announce).toHaveBeenCalledWith('b1', ['chef-user']);
    });
  });

  describe('the client ticks as they go (PATCH marks)', () => {
    const SUBJECT = { type: 'booking', id: 'b1' };
    const ANSWER = {
      version: 1,
      marks: [{ name: 'Ail', unit: 'gousse', alreadyHave: true }],
    };

    it('saves the marks, rings the chef once per quiet spell and pushes the list', async () => {
      const { service, lists, notifications } = missions('client');

      await service.saveShoppingMarks('clerk', 'b1', ANSWER);

      expect(lists.saveMarks).toHaveBeenCalledWith('b1', ANSWER, expect.any(Date));
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        'shopping_list.marks_updated',
        SUBJECT,
      );
      expect(lists.announce).toHaveBeenCalledWith('b1', ['chef-user']);
      expect(lists.view).toHaveBeenLastCalledWith('b1', { forClient: true });
    });

    it('keeps the bell quiet inside the window, but still pushes', async () => {
      const { service, lists, notifications } = missions('client');
      lists.saveMarks.mockResolvedValueOnce({ version: 1, marks: 1, notify: false });

      await service.saveShoppingMarks('clerk', 'b1', ANSWER);

      expect(notifications.notify).not.toHaveBeenCalled();
      expect(lists.announce).toHaveBeenCalledWith('b1', ['chef-user']);
    });

    it('lets only the client tick, and never when they do the shopping', async () => {
      const chef = await missions('chef')
        .service.saveShoppingMarks('clerk', 'b1', ANSWER)
        .catch((e: unknown) => e);
      const byClient = await missions('client', booking({ shoppingByClient: true }))
        .service.saveShoppingMarks('clerk', 'b1', ANSWER)
        .catch((e: unknown) => e);

      expect(codeOf(chef).code).toBe('CONTENT_NOT_OWNED');
      expect(codeOf(byClient).code).toBe('SHOPPING_BY_CLIENT');
    });
  });

  describe('the chef answers the comments (PATCH replies)', () => {
    const REPLIES = [{ name: 'Ail', unit: 'gousse', reply: 'Je prends le mien' }];

    it('saves the replies, rings the client and pushes the list', async () => {
      const { service, lists, notifications } = missions('chef');

      await service.replyToShoppingComments('clerk', 'b1', REPLIES);

      expect(lists.reply).toHaveBeenCalledWith('b1', REPLIES);
      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'shopping_list.reply',
        {
          type: 'booking',
          id: 'b1',
        },
      );
      expect(lists.announce).toHaveBeenCalledWith('b1', ['client-1']);
    });

    it('refuses after the deadline', async () => {
      const { service, lists } = missions(
        'chef',
        booking({ startsAt: new Date(Date.now() + 3600_000) }),
      );

      const error = await service
        .replyToShoppingComments('clerk', 'b1', REPLIES)
        .catch((e: unknown) => e);

      expect(codeOf(error).code).toBe('SHOPPING_LIST_FROZEN');
      expect(lists.reply).not.toHaveBeenCalled();
    });

    it('lets only the chef reply', async () => {
      const error = await missions('client')
        .service.replyToShoppingComments('clerk', 'b1', REPLIES)
        .catch((e: unknown) => e);

      expect(codeOf(error).code).toBe('CONTENT_NOT_OWNED');
    });
  });

  describe('pantry staples', () => {
    it("reads the chef's own list", async () => {
      await expect(missions('chef').service.pantryStaples('clerk')).resolves.toEqual({
        staples: ['Sel'],
      });
    });

    it('trims and keeps each name once, case and accents aside', async () => {
      const { service, prisma } = missions('chef');

      const saved = await service.setPantryStaples('clerk', [
        ' Sel ',
        'sel',
        'Poivre',
        'Épices',
        'epices',
        ' ',
      ]);

      expect(saved).toEqual({ staples: ['Sel', 'Poivre', 'Épices'] });
      expect(prisma.chefProfile.update).toHaveBeenCalledWith({
        where: { id: 'chef-1' },
        data: { pantryStaples: ['Sel', 'Poivre', 'Épices'] },
      });
    });

    it('answers CHEF_NOT_FOUND for an account with no chef profile', async () => {
      const error = await missions('client')
        .service.pantryStaples('clerk')
        .catch((e: unknown) => e);

      expect(codeOf(error).code).toBe('CHEF_NOT_FOUND');
    });
  });

  it('lists the tasted countries alphabetically, not in the order they were tasted', async () => {
    const { service, prisma } = missions('client');
    prisma.booking.findMany.mockResolvedValue([
      {
        startsAt: new Date('2026-05-24T09:00:00Z'),
        bookingMeals: [
          { meal: { name: 'Pho', country: 'VN' } },
          { meal: { name: 'Choucroute', country: 'DE' } },
          { meal: { name: 'Mafé', country: 'SN' } },
        ],
      },
    ]);

    const { explored } = await service.culinaryMap('clerk');

    expect(explored.map((place) => place.name)).toEqual([
      'Allemagne',
      'Sénégal',
      'Viêt Nam',
    ]);
  });

  it('colours a country only for delivered prestations, keyed both ways', async () => {
    const { service, prisma } = missions('client');
    prisma.booking.findMany.mockResolvedValue([
      {
        startsAt: new Date('2026-05-24T09:00:00Z'),
        bookingMeals: [
          { meal: { name: 'Poulet rôti', country: 'FR' } },
          { meal: { name: 'Mafé', country: 'Sénégal' } },
        ],
      },
    ]);

    const map = await service.culinaryMap('clerk');

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          clientId: 'client-1',
          status: { in: [BookingStatus.delivered, BookingStatus.completed] },
        },
      }),
    );
    expect(map).toEqual({
      total: 195,
      explored: [
        {
          code: 'FR',
          iso3166Numeric: '250',
          name: 'France',
          firstTastedAt: new Date('2026-05-24T09:00:00Z'),
          dishes: ['Poulet rôti'],
        },
      ],
    });
  });
});
