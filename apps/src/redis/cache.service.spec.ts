import { CacheService, CACHE_PREFIX, stableKey } from './cache.service';
import { RedisService } from './redis.service';

function harness(opts: { configured?: boolean; get?: jest.Mock } = {}) {
  const client = {
    get: opts.get ?? jest.fn(async () => null),
    set: jest.fn(async () => 'OK'),
    incr: jest.fn(async () => 1),
  };
  const redis = {
    configured: opts.configured ?? true,
    getClient: () => client,
  } as unknown as RedisService;
  return { client, cache: new CacheService(redis) };
}

describe('CacheService', () => {
  it('loads from Postgres and stores the answer with its TTL on a miss', async () => {
    const { client, cache } = harness();
    const load = jest.fn(async () => ({ week: '2026-W50' }));
    await expect(cache.wrap('vitrine:week:', 60, load)).resolves.toEqual({
      week: '2026-W50',
    });
    expect(load).toHaveBeenCalledTimes(1);
    await new Promise(setImmediate);
    expect(client.set).toHaveBeenCalledWith(
      `${CACHE_PREFIX}vitrine:0:week:`,
      '{"week":"2026-W50"}',
      'EX',
      60,
    );
  });

  it('answers from Redis on a hit, without loading', async () => {
    const { cache } = harness({ get: jest.fn(async () => '{"cached":true}') });
    const load = jest.fn();
    await expect(cache.wrap('k', 60, load)).resolves.toEqual({ cached: true });
    expect(load).not.toHaveBeenCalled();
  });

  it('falls back to Postgres when Redis fails', async () => {
    const { cache } = harness({
      get: jest.fn(async () => Promise.reject(new Error('down'))),
    });
    await expect(cache.wrap('k', 60, async () => 'fresh')).resolves.toBe('fresh');
  });

  it('falls back to Postgres when Redis is too slow', async () => {
    const { cache } = harness({ get: jest.fn(() => new Promise(() => undefined)) });
    await expect(cache.wrap('k', 60, async () => 'fresh')).resolves.toBe('fresh');
  });

  it('never touches Redis without REDIS_URL', async () => {
    const { client, cache } = harness({ configured: false });
    await expect(cache.wrap('k', 60, async () => 'fresh')).resolves.toBe('fresh');
    await cache.invalidate('vitrine:');
    expect(client.get).not.toHaveBeenCalled();
    expect(client.incr).not.toHaveBeenCalled();
  });

  it('does not cache a failed load', async () => {
    const { client, cache } = harness();
    await expect(
      cache.wrap('k', 60, async () => Promise.reject(new Error('404'))),
    ).rejects.toThrow('404');
    expect(client.set).not.toHaveBeenCalled();
  });

  it('drops a group at once, a load begun before the write included', async () => {
    const store = new Map<string, string>();
    const { client, cache } = harness({
      get: jest.fn(async (key: string) => store.get(key) ?? null),
    });
    client.set.mockImplementation((async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }) as never);
    client.incr.mockImplementation((async (key: string) => {
      store.set(key, String(Number(store.get(key) ?? 0) + 1));
      return 1;
    }) as never);
    const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

    let finish: (value: string) => void = () => undefined;
    const slow = cache.wrap('vitrine:a', 60, () => new Promise((r) => (finish = r)));
    await settled();
    await cache.invalidate('vitrine:');
    finish('before the write');
    await expect(slow).resolves.toBe('before the write');
    await settled();

    await expect(cache.wrap('vitrine:a', 60, async () => 'after')).resolves.toBe('after');
    await settled();
    await expect(cache.wrap('vitrine:a', 60, async () => 'no')).resolves.toBe('after');
  });
});

describe('stableKey', () => {
  it('ignores the order of the query and of a list, and empty values', () => {
    expect(stableKey({ region: '93', diets: ['vegan', 'halal'], q: '' })).toBe(
      stableKey({ diets: ['halal', 'vegan'], region: '93' }),
    );
    expect(stableKey({ region: '93' })).not.toBe(stableKey({ region: '11' }));
  });
});
