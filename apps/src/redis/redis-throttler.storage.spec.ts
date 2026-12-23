import type { RedisService } from './redis.service';
import { RedisThrottlerStorage } from './redis-throttler.storage';

const build = (evaluate: jest.Mock, configured = true) =>
  new RedisThrottlerStorage({
    configured,
    getClient: () => ({ eval: evaluate }),
  } as unknown as RedisService);

const hit = (storage: RedisThrottlerStorage, limit = 2) =>
  storage.increment('key', 60_000, limit, 60_000, 'global');

describe('RedisThrottlerStorage', () => {
  let storage: RedisThrottlerStorage;
  afterEach(() => storage.onApplicationShutdown());

  it('answers what Redis counted', async () => {
    storage = build(jest.fn().mockResolvedValue([2, 41_200, 0]));
    await expect(hit(storage)).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 42,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('refuses past the limit, with the time left', async () => {
    storage = build(jest.fn().mockResolvedValue([3, 60_000, 1]));
    await expect(hit(storage)).resolves.toMatchObject({
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it.each([
    ['is down', jest.fn().mockRejectedValue(new Error('down'))],
    ['does not answer', jest.fn(() => new Promise(() => undefined))],
  ])('still limits, in memory, when Redis %s', async (_case, evaluate) => {
    storage = build(evaluate as jest.Mock);
    await expect(hit(storage, 1)).resolves.toMatchObject({ isBlocked: false });
    await expect(hit(storage, 1)).resolves.toMatchObject({ isBlocked: true });
  });

  it('never calls Redis without REDIS_URL', async () => {
    const evaluate = jest.fn();
    storage = build(evaluate, false);
    await expect(hit(storage)).resolves.toMatchObject({ totalHits: 1 });
    expect(evaluate).not.toHaveBeenCalled();
  });
});
