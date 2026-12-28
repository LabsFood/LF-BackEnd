import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';

import { RedisService } from './redis.service';

type Hit = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/** How long a request waits for Redis before it is counted in this process. */
const TIMEOUT_MS = 50;
const PREFIX = 'lf:v1:throttle:';

/**
 * One fixed window per key. A refused caller stays refused for `blockDuration`, and the
 * window starts again after it. In one script, so that two replicas never read the same
 * count and a key never stays without a TTL.
 * Returns [hits, ms left in the window, 1 when refused].
 */
const INCREMENT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if hits == tonumber(ARGV[2]) + 1 then redis.call('PEXPIRE', KEYS[1], ARGV[3]) end
return { hits, redis.call('PTTL', KEYS[1]), hits > tonumber(ARGV[2]) and 1 or 0 }
`;

/**
 * The rate limits, counted in Redis so that they hold across replicas.
 *
 * Without `REDIS_URL`, or while Redis is slow or down, each replica counts on its own:
 * a looser limit is better than refusing everyone because Redis is down.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly local = new ThrottlerStorageService();
  private down = false;

  constructor(private readonly redis: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<Hit> {
    if (this.redis.configured) {
      try {
        const [hits, leftMs, refused] = await this.count(key, ttl, limit, blockDuration);
        this.down = false;
        const seconds = Math.max(0, Math.ceil(leftMs / 1000));
        return {
          totalHits: hits,
          timeToExpire: seconds,
          isBlocked: refused === 1,
          timeToBlockExpire: refused === 1 ? seconds : 0,
        };
      } catch (error) {
        // Once per outage: this runs on every request.
        if (!this.down) {
          this.down = true;
          this.logger.warn(
            `Rate limits fell back to memory: ${(error as Error).message}`,
          );
        }
      }
    }
    return this.local.increment(key, ttl, limit, blockDuration, throttlerName);
  }

  onApplicationShutdown(): void {
    this.local.onApplicationShutdown();
  }

  private async count(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<[number, number, number]> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return (await Promise.race([
        this.redis
          .getClient()
          .eval(INCREMENT, 1, PREFIX + key, ttl, limit, blockDuration),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis timed out')), TIMEOUT_MS);
        }),
      ])) as [number, number, number];
    } finally {
      clearTimeout(timer);
    }
  }
}
