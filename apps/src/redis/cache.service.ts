import { Injectable, Logger } from '@nestjs/common';

import { RedisService } from './redis.service';

/** Every cache key lives under this prefix. Bump `v1` when a cached shape changes. */
export const CACHE_PREFIX = 'lf:v1:cache:';

/** The current generation of a group of keys (`vitrine:`); it has no TTL. */
const generationKey = (group: string) => `${CACHE_PREFIX}generation:${group}`;

/** How long a read waits for Redis before going to Postgres instead. */
const READ_TIMEOUT_MS = 50;

/**
 * A read-through cache in Redis, for public reads only.
 *
 * Never put a per-user answer, a payment, an URSSAF status, a KYC document, an
 * availability or a price used to charge in here: see docs/caching.md.
 *
 * Redis is a speed-up, never a dependency. Without `REDIS_URL`, or while Redis is
 * slow or down, `wrap` calls the loader and the request is served from Postgres.
 * Keys are `<group>:<rest>`, and a group is dropped as a whole.
 * Every key carries a TTL, so the `volatile-lru` policy can evict it and a missed
 * invalidation heals by itself.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  /** Loads in flight in this process: concurrent misses on one key share one load. */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly redis: RedisService) {}

  async wrap<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    if (!this.redis.configured) return load();
    const group = key.slice(0, key.indexOf(':') + 1);
    const generation = await this.read(generationKey(group));
    // Redis did not answer: nothing is read from it, nor written under a guess.
    if (generation === undefined) return load();
    const fullKey = `${CACHE_PREFIX}${group}${generation ?? '0'}:${key.slice(group.length)}`;

    const cached = await this.read(fullKey);
    if (cached) {
      try {
        const value = JSON.parse(cached) as T;
        this.logger.debug({ event: 'cache.hit', key });
        return value;
      } catch {
        // A corrupt entry is a miss.
      }
    }
    this.logger.debug({ event: 'cache.miss', key });

    const pending = this.inFlight.get(fullKey) as Promise<T> | undefined;
    if (pending) return pending;
    const loading = load()
      .then((value) => {
        void this.write(fullKey, value, ttlSeconds);
        return value;
      })
      .finally(() => this.inFlight.delete(fullKey));
    this.inFlight.set(fullKey, loading);
    return loading;
  }

  /**
   * Drops every key of a group (`vitrine:`) at once, by moving to the next
   * generation: the old keys are never read again and leave with their TTL. One
   * command whatever Redis holds, and a load begun before the write cannot come back
   * as fresh. Call it after the write is committed. Never throws: the TTL is the
   * safety net.
   */
  async invalidate(group: string): Promise<void> {
    if (!this.redis.configured) return;
    try {
      await this.redis.getClient().incr(generationKey(group));
      this.logger.debug({ event: 'cache.invalidate', group });
    } catch (err) {
      this.logger.warn(
        `Cache invalidation of ${group} failed: ${(err as Error).message}`,
      );
    }
  }

  /** `null`: no such key. `undefined`: Redis is down or too slow. */
  private async read(key: string): Promise<string | null | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.redis.getClient().get(key),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), READ_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.logger.warn(`Cache read failed: ${(err as Error).message}`);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private async write(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.getClient().set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn(`Cache write failed: ${(err as Error).message}`);
    }
  }
}

/**
 * A query as a cache key: keys sorted, empty values dropped, so `?b=1&a=2` and
 * `?a=2&b=1` share an entry.
 */
export function stableKey(query: object): string {
  return Object.entries(query)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, value]) =>
        `${key}=${Array.isArray(value) ? [...value].map(String).sort().join(',') : String(value)}`,
    )
    .join('&');
}
