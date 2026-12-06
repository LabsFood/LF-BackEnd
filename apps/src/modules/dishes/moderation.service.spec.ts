import { ConflictException, NotFoundException } from '@nestjs/common';

import { MealStatus } from '../../generated/prisma/client';
import { adminRow, codeOf, dishRow, harness, menuRow } from './dishes.test-helpers';
import { ModerationService } from './moderation.service';
import { R2StorageService } from '../../integrations/r2-storage.service';

const keyOf = (url: string | null) => url?.replace('https://photos/', '') ?? null;
const storage = {
  keyOf: jest.fn(keyOf),
  ownedKey: jest.fn((url: string | null, folder: string) => {
    const key = keyOf(url);
    return key?.startsWith(folder) ? key : null;
  }),
  delete: jest.fn(async () => undefined),
};

const service = (h: ReturnType<typeof harness>) =>
  new ModerationService(
    h.prisma,
    h.audit,
    h.mailer,
    storage as unknown as R2StorageService,
  );

const REASON =
  'Les allergènes ne mentionnent pas le lait, alors que la recette contient du beurre.';

/** A published chef dish, as `find` loads it for moderation. */
const published = (overrides: Record<string, unknown> = {}) => ({
  ...dishRow({ status: MealStatus.published, ...overrides }),
  chefProfile: { id: 'chef-1', user: { email: 'marie@exemple.fr', fullName: 'Marie' } },
});

describe('ModerationService (§4)', () => {
  describe('the queue', () => {
    it('reads published chef content waiting for review, dishes and menus', async () => {
      const h = harness();
      await service(h).list({ review: 'pending' });

      const where = {
        chefProfileId: { not: null },
        reviewPendingSince: { not: null },
        status: MealStatus.published,
      };
      expect(h.meal.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(h.menu.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    });

    it('puts a republication first, then the longest wait', async () => {
      const h = harness();
      const chefProfile = { id: 'chef-1', displayName: 'Marie' };
      h.meal.findMany.mockResolvedValue([
        dishRow({
          id: 'old',
          chefProfile,
          reviewReason: 'never-reviewed',
          reviewPendingSince: new Date('2026-09-01'),
        }),
        dishRow({
          id: 'back',
          chefProfile,
          reviewReason: 'republished-after-suspension',
          reviewPendingSince: new Date('2026-09-20'),
        }),
        dishRow({
          id: 'new',
          chefProfile,
          reviewReason: 'edited-after-review',
          reviewPendingSince: new Date('2026-09-10'),
          customAllergens: ['sarrasin'],
        }),
      ]);

      const { data } = await service(h).list({ review: 'pending', type: 'dish' });

      expect(data.map((item) => item.id)).toEqual(['back', 'old', 'new']);
      expect(data[2].flags).toEqual(['custom-allergen', 'edited-after-review']);
    });

    it('lists menus too without `review` (03/12), unless only dishes are asked for', async () => {
      const h = harness();
      await service(h).list({});
      expect(h.meal.findMany).toHaveBeenCalledTimes(1);
      expect(h.menu.findMany).toHaveBeenCalledTimes(1);

      await service(h).list({ type: 'dish' });
      expect(h.menu.findMany).toHaveBeenCalledTimes(1);
    });

    it('searches the content and the batch cooker, whatever the case and accents', async () => {
      const h = harness();
      h.meal.findMany.mockResolvedValue([
        dishRow({
          id: 'veloute',
          name: 'Velouté de potimarron',
          updatedAt: new Date('2026-09-20'),
          chefProfile: { id: 'chef-1', displayName: 'Marie' },
        }),
        dishRow({
          id: 'mafe',
          name: 'Mafé',
          updatedAt: new Date('2026-09-10'),
          chefProfile: { id: 'chef-2', displayName: 'Shaïna' },
        }),
      ]);
      const found = async (search: string) => {
        const { data, meta } = await service(h).list({ type: 'dish', search });
        expect(meta.total).toBe(data.length);
        return data.map((item) => item.id);
      };

      expect(await found('VELOUTE')).toEqual(['veloute']);
      expect(await found('shaina')).toEqual(['mafe']);
      expect(await found('  ')).toHaveLength(2);
      expect(await found('introuvable')).toEqual([]);
    });
  });

  describe('several at once (03/12)', () => {
    const item = (id: string, kind: 'dish' | 'menu' = 'dish') => ({ id, kind });
    /** The id a mocked Prisma call asks for. */
    const idOf = (args: unknown) => (args as { where: { id: string } }).where.id;

    it('reviews each item once, and says which were refused', async () => {
      const h = harness();
      h.meal.updateMany.mockImplementation(async (args) => ({
        count: idOf(args) === 'gone' ? 0 : 1,
      }));

      const outcome = await service(h).reviewMany('admin-1', {
        items: [item('dish-1'), item('gone'), item('dish-1')],
      });

      expect(outcome.done).toEqual([item('dish-1')]);
      expect(outcome.refused).toEqual([
        expect.objectContaining({ ...item('gone'), code: 'NOT_FOUND' }),
      ]);
      expect(h.meal.updateMany).toHaveBeenCalledTimes(2);
    });

    it('takes them down and sends each batch cooker one email naming all theirs', async () => {
      const h = harness();
      const by = (id: string, chef: string) => ({
        ...published({ id, name: id }),
        chefProfile: { id: chef, user: { email: `${chef}@exemple.fr`, fullName: chef } },
      });
      const rows: Record<string, unknown> = {
        a: by('a', 'marie'),
        b: by('b', 'marie'),
        c: by('c', 'shaina'),
        draft: by('draft', 'marie'),
      };
      h.meal.findFirst.mockImplementation(async (args) => rows[idOf(args)] ?? null);
      h.meal.updateMany.mockImplementation(async (args) => ({
        count: idOf(args) === 'draft' ? 0 : 1,
      }));
      h.menu.findMany.mockResolvedValue([]);

      const outcome = await service(h).suspendMany('admin-1', {
        items: ['a', 'b', 'c', 'draft'].map((id) => item(id)),
        reason: REASON,
      });

      expect(outcome.done.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
      expect(outcome.refused).toEqual([
        expect.objectContaining({ id: 'draft', code: 'INVALID_TRANSITION' }),
      ]);
      const mails = h.mailer.contentsSuspended.mock.calls.map(([mail]) => [
        mail.email,
        mail.contents.map(({ title }: { title: string }) => title),
      ]);
      // Never an email about what stayed online.
      expect(mails).toEqual([
        ['marie@exemple.fr', ['a', 'b']],
        ['shaina@exemple.fr', ['c']],
      ]);
    });

    it('sends nothing when asked not to, and touches nothing without a reason', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(published());
      h.meal.updateMany.mockResolvedValue({ count: 1 });

      await service(h).suspendMany('admin-1', {
        items: [item('dish-1')],
        reason: REASON,
        notifyChef: false,
      });
      expect(h.mailer.contentsSuspended).not.toHaveBeenCalled();

      h.meal.updateMany.mockClear();
      const error = await service(h)
        .suspendMany('admin-1', { items: [item('dish-1')], reason: 'Non.' })
        .catch((e: unknown) => e);
      expect(codeOf(error).code).toBe('REASON_REQUIRED');
      expect(h.meal.updateMany).not.toHaveBeenCalled();
    });

    it('goes on after an unexpected failure, without showing its details', async () => {
      const h = harness();
      h.meal.updateMany
        .mockRejectedValueOnce(new Error('connection lost to db.internal'))
        .mockResolvedValueOnce({ count: 1 });

      const outcome = await service(h).reviewMany('admin-1', {
        items: [item('broken'), item('dish-2')],
      });

      expect(outcome.done).toEqual([item('dish-2')]);
      expect(outcome.refused[0]).toMatchObject({ id: 'broken', code: 'UNEXPECTED' });
      expect(outcome.refused[0].message).not.toContain('db.internal');
    });
  });

  it('marks content reviewed in one call, and records it', async () => {
    const h = harness();
    h.meal.updateMany.mockResolvedValue({ count: 1 });

    await service(h).review('dish', 'dish-1', 'admin-1', { outcome: 'ok' });

    expect(h.meal.updateMany).toHaveBeenCalledWith({
      where: { id: 'dish-1', chefProfileId: { not: null } },
      data: {
        reviewedAt: expect.any(Date),
        reviewPendingSince: null,
        reviewReason: null,
      },
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'content.reviewed', actorUserId: 'admin-1' }),
    );
  });

  it('answers 404 for Lab’s Food content, which is not moderated here', async () => {
    const h = harness();
    await expect(
      service(h).review('dish', 'labs-food', 'admin-1', { outcome: 'ok' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('taking content down', () => {
    it('refuses a reason shorter than 15 characters with REASON_REQUIRED', async () => {
      const h = harness();
      const error = await service(h)
        .moderate('dish', 'dish-1', 'admin-1', { status: 'suspended', reason: 'Non.' })
        .catch((e: unknown) => e);

      expect(codeOf(error).code).toBe('REASON_REQUIRED');
      expect(h.meal.updateMany).not.toHaveBeenCalled();
    });

    it('suspends a published dish, keeps the reason as written, and emails the chef', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(published());
      h.meal.updateMany.mockResolvedValue({ count: 1 });
      h.menu.findMany.mockResolvedValue([{ title: 'Semaine provençale' }]);

      await service(h).moderate('dish', 'dish-1', 'admin-1', {
        status: 'suspended',
        reason: `  ${REASON}  `,
        reasonCode: 'allergens-incomplete',
      });

      expect(h.meal.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'dish-1',
          status: MealStatus.published,
          chefProfileId: { not: null },
        },
        data: expect.objectContaining({
          status: MealStatus.suspended,
          moderationReason: REASON,
          moderationReasonCode: 'allergens-incomplete',
        }),
      });
      expect(h.mailer.contentsSuspended).toHaveBeenCalledTimes(1);
      expect(h.mailer.contentsSuspended).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'marie@exemple.fr',
          reason: REASON,
          contents: [expect.objectContaining({ menus: ['Semaine provençale'] })],
        }),
      );
      expect(h.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'content.suspended' }),
      );
    });

    it('takes the photo down too when it may be the problem', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(
        published({ imageUrl: 'https://photos/chefs/chef-1/dishes/dish-1/ph_1.jpg' }),
      );
      h.meal.updateMany.mockResolvedValue({ count: 1 });

      await service(h).moderate('dish', 'dish-1', 'admin-1', {
        status: 'suspended',
        reason: 'Photo sans rapport avec le plat, et choquante.',
        reasonCode: 'inappropriate-content',
      });

      expect(h.meal.updateMany.mock.calls[0][0]).toMatchObject({
        data: { imageUrl: null },
      });
      expect(storage.delete).toHaveBeenCalledWith('chefs/chef-1/dishes/dish-1/ph_1.jpg');
    });

    it('takes a shared Lab’s Food photo off the copy, but never deletes Lab’s Food’s file', async () => {
      const h = harness();
      storage.delete.mockClear();
      // An adopted suggestion shows the suggestion’s own file.
      h.meal.findFirst.mockResolvedValue(
        published({ imageUrl: 'https://photos/labsfood/dishes/meal-9/ph_1.jpg' }),
      );
      h.meal.updateMany.mockResolvedValue({ count: 1 });

      await service(h).moderate('dish', 'dish-1', 'admin-1', {
        status: 'suspended',
        reason: 'Photo sans rapport avec le plat, et choquante.',
        reasonCode: 'inappropriate-content',
      });

      expect(h.meal.updateMany.mock.calls[0][0]).toMatchObject({
        data: { imageUrl: null },
      });
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('does not email when asked not to', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(published());
      h.meal.updateMany.mockResolvedValue({ count: 1 });

      await service(h).moderate('dish', 'dish-1', 'admin-1', {
        status: 'suspended',
        reason: REASON,
        notifyChef: false,
      });

      expect(h.mailer.contentsSuspended).not.toHaveBeenCalled();
    });

    it('refuses to suspend what is not published', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(published({ status: MealStatus.draft }));
      h.meal.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service(h).moderate('dish', 'dish-1', 'admin-1', {
          status: 'suspended',
          reason: REASON,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('lifts a suspension with a reason, clearing the removal', async () => {
      const h = harness();
      h.meal.findFirst.mockResolvedValue(published({ status: MealStatus.suspended }));
      h.meal.updateMany.mockResolvedValue({ count: 1 });

      await service(h).moderate('dish', 'dish-1', 'admin-1', {
        status: 'published',
        reason: 'Déclaration complétée par téléphone, lait ajouté.',
      });

      expect(h.meal.updateMany.mock.calls[0][0]).toMatchObject({
        where: { status: MealStatus.suspended },
        data: { status: MealStatus.published, moderationReason: null },
      });
      expect(h.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'content.reinstated' }),
      );
    });
  });

  describe('a batch cooker’s content (§4.4)', () => {
    it('shows each dish with its author, its use and its recipe', async () => {
      const h = harness();
      h.meal.findMany.mockResolvedValue([adminRow(dishRow({ calories: 640 }))]);

      const [dish] = await service(h).chefDishes('chef-1');

      expect(dish).toMatchObject({
        chef: { id: 'chef-1', displayName: 'Marie Dupont' },
        usage: { menus: 2, bookings: 1 },
        calories: 640,
        recipe: { ingredients: [], steps: [] },
      });
      expect(dish).not.toHaveProperty('_count');
      expect(dish).not.toHaveProperty('chefProfile');
    });

    it('shows each menu with its dish count and every dish in full', async () => {
      const h = harness();
      h.menu.findMany.mockResolvedValue([
        adminRow(menuRow({}, [adminRow(dishRow()), adminRow(dishRow({ id: 'dish-2' }))])),
      ]);

      const [menu] = await service(h).chefMenus('chef-1');

      expect(menu.dishCount).toBe(2);
      expect(menu.chef).toEqual({ id: 'chef-1', displayName: 'Marie Dupont' });
      expect(menu.dishes[1]).toMatchObject({
        id: 'dish-2',
        usage: { menus: 2, bookings: 1 },
        review: { reviewedAt: null },
        recipe: { steps: [] },
      });
    });
  });

  it('counts recurring free-text values across batch cookers’ dishes', async () => {
    const h = harness();
    h.meal.findMany.mockResolvedValue([
      { customDiets: [], customAllergens: ['Sarrasin'] },
      { customDiets: ['pescétarien'], customAllergens: ['sarrasin'] },
    ]);

    await expect(service(h).customValues()).resolves.toEqual({
      diets: [{ value: 'pescétarien', count: 1 }],
      allergens: [{ value: 'Sarrasin', count: 2 }],
    });
  });
});
