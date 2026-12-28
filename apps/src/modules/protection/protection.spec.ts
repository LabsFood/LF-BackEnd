import type { ConfigService } from '@nestjs/config';

import { isBlockedAccount, setBlockedAccounts } from '../../auth/blocked-accounts';
import { resolveClerkUser } from '../../auth/clerk-auth.guard';
import type { AuditService } from '../../common/audit/audit.service';
import { globalLimit } from '../../common/throttling/caller-tracker';
import type { PrismaService } from '../../prisma/prisma.service';
import { HitCounter } from '../../redis/hit-counter.service';
import type { RedisService } from '../../redis/redis.service';
import type { TeamAlertsService } from '../notifications/team-alerts.service';
import { AiAllowance } from './ai-allowance.service';
import { AttackWatch } from './attack-watch.service';
import {
  AI_DAILY_LIMITS,
  attackModeOf,
  DAY_MS,
  WATCH_THRESHOLDS,
} from './domain/protection.rules';
import { ProtectionState } from './protection-state.service';
import { ProtectionService } from './protection.service';

const noRedis = { configured: false } as unknown as RedisService;
const token = (sub: string) => {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'HS256' })}.${part({ sub })}.signature`;
};
const config = {
  get: (key: string) =>
    ({ environment: 'test', 'clerk.secretKey': 'sk_test_placeholder' })[key],
} as unknown as ConfigService;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => setBlockedAccounts([]));

describe('blocked accounts', () => {
  it('refuses a valid token of a blocked account, and only that one', async () => {
    setBlockedAccounts(['user_robot']);
    await expect(resolveClerkUser(token('user_robot'), config)).rejects.toMatchObject({
      response: { code: 'ACCOUNT_BLOCKED' },
      status: 403,
    });
    await expect(resolveClerkUser(token('user_ok'), config)).resolves.toMatchObject({
      userId: 'user_ok',
    });
  });

  it('keeps people blocked when the database cannot be read', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([{ clerkUserId: 'user_robot' }])
      .mockRejectedValueOnce(new Error('down'));
    const state = new ProtectionState({
      platformSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      user: { findMany },
    } as unknown as PrismaService);
    await state.refresh();
    await state.refresh();
    expect(isBlockedAccount('user_robot')).toBe(true);
  });
});

describe('attack mode', () => {
  const stateWith = async (value: unknown) => {
    const state = new ProtectionState({
      platformSetting: { findUnique: jest.fn().mockResolvedValue({ value }) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaService);
    await state.refresh();
    return state;
  };

  it('is off without a readable setting, and once its end has passed', async () => {
    expect(attackModeOf({ since: 'x' })).toBeNull();
    const until = new Date(Date.now() + 1000);
    const state = await stateWith({ since: daysAgo(1), until });
    expect(state.attackMode()).not.toBeNull();
    expect(state.attackMode(until)).toBeNull();
  });

  it('divides the request limit of new accounts only', async () => {
    const request = (sub?: string) => ({
      ip: '203.0.113.7',
      headers: { authorization: sub && `Bearer ${token(sub)}` },
    });
    const protection = (on: boolean) => ({
      attackMode: () => (on ? { since: new Date(), until: new Date() } : null),
      isNewAccount: async (id: string) => id === 'user_new',
    });
    await expect(
      globalLimit(request('user_new'), config, protection(true)),
    ).resolves.toBe(60);
    for (const [sub, on] of [
      ['user_new', false],
      ['user_old', true],
      [undefined, true],
    ] as const) {
      await expect(globalLimit(request(sub), config, protection(on))).resolves.toBe(300);
    }
  });
});

describe('isNewAccount', () => {
  const ask = (user: unknown) =>
    new ProtectionState({
      user: { findUnique: jest.fn().mockResolvedValue(user) },
    } as unknown as PrismaService).isNewAccount('user_1');
  const client = { role: 'client', chefProfile: null };

  it.each([
    ['a client of 6 days', { ...client, createdAt: daysAgo(6) }, true],
    ['a client of 8 days', { ...client, createdAt: daysAgo(8) }, false],
    ['an account not known here yet', null, true],
    ['an admin', { role: 'admin', chefProfile: null, createdAt: daysAgo(1) }, false],
    [
      'a batch cooker waiting for approval',
      { role: 'chef', chefProfile: { isVerified: false }, createdAt: daysAgo(1) },
      true,
    ],
    [
      'an approved batch cooker',
      { role: 'chef', chefProfile: { isVerified: true }, createdAt: daysAgo(1) },
      false,
    ],
  ])('%s', async (_label, user, expected) => {
    await expect(ask(user)).resolves.toBe(expected);
  });
});

describe('AiAllowance', () => {
  const build = (opts: { attacked?: boolean; isNew?: (id: string) => boolean } = {}) =>
    new AiAllowance(new HitCounter(noRedis), {
      attackMode: () => (opts.attacked ? {} : null),
      isNewAccount: async (id: string) => opts.isNew?.(id) ?? false,
    } as unknown as ProtectionState);
  const take = async (ai: AiAllowance, id: string, times: number) => {
    for (let i = 0; i < times; i++) await ai.take(id, 'planificateur');
  };
  const LIMIT = { response: { code: 'AI_DAILY_LIMIT' }, status: 429 };

  it('gives a new account fewer calls a day than the others', async () => {
    const ai = build({ isNew: (id) => id === 'new' });
    await take(ai, 'new', AI_DAILY_LIMITS.newAccount);
    await expect(ai.take('new', 'planificateur')).rejects.toMatchObject(LIMIT);
    await take(ai, 'old', AI_DAILY_LIMITS.account);
    await expect(ai.take('old', 'planificateur')).rejects.toMatchObject(LIMIT);
  });

  it('caps all new accounts together, without touching the others', async () => {
    const ai = build({ isNew: (id) => id.startsWith('new') });
    const accounts = AI_DAILY_LIMITS.allNewAccounts / AI_DAILY_LIMITS.newAccount;
    for (let i = 0; i < accounts; i++) {
      await take(ai, `new-${i}`, AI_DAILY_LIMITS.newAccount);
    }
    await expect(ai.take('new-last', 'planificateur')).rejects.toMatchObject(LIMIT);
    await expect(ai.take('old', 'planificateur')).resolves.toBeUndefined();
  });

  it('stops new accounts everywhere during an attack', async () => {
    const ai = build({ attacked: true, isNew: (id) => id === 'new' });
    const paused = { response: { code: 'AI_PAUSED' } };
    await expect(ai.take('new', 'planificateur')).rejects.toMatchObject(paused);
    await expect(ai.take('new', 'recettes')).rejects.toMatchObject(paused);
    await expect(ai.take('old', 'planificateur')).resolves.toBeUndefined();
  });
});

describe('AttackWatch', () => {
  const build = (counts: { signUps?: number; setting?: unknown } = {}) => {
    const send = jest.fn().mockResolvedValue(undefined);
    const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
    const none = { count: jest.fn().mockResolvedValue(0) };
    const prisma = {
      user: { count: jest.fn().mockResolvedValue(counts.signUps ?? 0) },
      chefApplication: none,
      contactMessage: none,
      heldChefApplication: { ...none, deleteMany: jest.fn() },
      platformSetting: {
        findUnique: jest.fn().mockResolvedValue(counts.setting ?? null),
        deleteMany,
      },
    } as unknown as PrismaService;
    const watch = new AttackWatch(
      prisma,
      new HitCounter(noRedis),
      { send } as unknown as TeamAlertsService,
      { record: jest.fn() } as unknown as AuditService,
      { attackMode: () => null, refresh: jest.fn() } as unknown as ProtectionState,
    );
    return { watch, send, deleteMany };
  };

  it('e-mails the team once when refusals reach the level, not before', async () => {
    const { watch, send } = build();
    for (let i = 1; i < WATCH_THRESHOLDS.refused; i++) watch.answered(404);
    for (let i = 0; i < 50; i++) watch.answered(200);
    await settle();
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 50; i++) watch.answered(401);
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    await watch.run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('e-mails the team once about sign-ups, however often the job runs', async () => {
    const { watch, send } = build({ signUps: WATCH_THRESHOLDS.signUps });
    await watch.run();
    await watch.run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].title).toBe('Beaucoup d’inscriptions');
  });

  it('ends attack mode after its last hour, and says so', async () => {
    const row = (until: Date) => ({
      value: { since: daysAgo(1), until },
      updatedAt: daysAgo(1),
    });
    const running = build({ setting: row(new Date(Date.now() + DAY_MS)) });
    await running.watch.run();
    expect(running.deleteMany).not.toHaveBeenCalled();

    const over = build({ setting: row(new Date(Date.now() - 1000)) });
    await over.watch.run();
    expect(over.deleteMany).toHaveBeenCalledTimes(1);
    expect(over.send.mock.calls[0][0].title).toBe('Mode attaque terminé');
  });
});

describe('ProtectionService.blocked', () => {
  it('lists the blocked accounts, with the batch cooker profile when there is one', async () => {
    const row = {
      id: 'u1',
      fullName: 'Alex Test',
      email: 'alex@exemple.fr',
      role: 'chef',
      blockedAt: new Date(),
      blockedReason: 'Comptes créés en série.',
    };
    const findMany = jest.fn().mockResolvedValue([
      { ...row, chefProfile: { id: 'c1' } },
      { ...row, id: 'u2', role: 'client', chefProfile: null },
    ]);
    const prisma = { user: { findMany, count: jest.fn().mockResolvedValue(2) } };
    const none = {} as never;
    const service = new ProtectionService(prisma as never, none, none, none, none);

    const page = await service.blocked({ page: 1, limit: 5 });

    expect(page.data.map((account) => account.chefProfileId)).toEqual(['c1', null]);
    expect(page.meta.total).toBe(2);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { blockedAt: { not: null }, deletedAt: null },
        take: 5,
      }),
    );
  });
});
