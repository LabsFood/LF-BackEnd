import { CacheService, CACHE_PREFIX, stableKey } from './cache.service';
import { RedisService } from './redis.service';

function harness(opts: { configured?: boolean; get?: jest.Mock } = {}) {
  const client = {
    get: opts.get ?? jest.fn(async () => null),
    set: jest.fn(async () => 'OK'),
    scan: jest.fn(async () => [
      '0',
      [`${CACHE_PREFIX}vitrine:a`, `${CACHE_PREFIX}vitrine:b`],
    ]),
    del: jest.fn(async () => 2),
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
      `${CACHE_PREFIX}vitrine:week:`,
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
    expect(client.scan).not.toHaveBeenCalled();
  });

  it('does not cache a failed load', async () => {
    const { client, cache } = harness();
    await expect(
      cache.wrap('k', 60, async () => Promise.reject(new Error('404'))),
    ).rejects.toThrow('404');
    expect(client.set).not.toHaveBeenCalled();
  });

  it('deletes every key under a prefix', async () => {
    const { client, cache } = harness();
    await cache.invalidate('vitrine:');
    expect(client.scan).toHaveBeenCalledWith(
      '0',
      'MATCH',
      `${CACHE_PREFIX}vitrine:*`,
      'COUNT',
      100,
    );
    expect(client.del).toHaveBeenCalledWith(
      `${CACHE_PREFIX}vitrine:a`,
      `${CACHE_PREFIX}vitrine:b`,
    );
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
