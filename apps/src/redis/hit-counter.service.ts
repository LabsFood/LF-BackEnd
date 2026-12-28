import { Injectable, Logger } from '@nestjs/common';

import { RedisService } from './redis.service';

/** How long a request waits for Redis before it is counted in this process. */
const TIMEOUT_MS = 50;
const PREFIX = 'lf:v1:hits:';
/** In memory, expired keys are swept past this many. */
const SWEEP_ABOVE = 5_000;

/** In one script: a key never stays without a TTL. */
const INCREMENT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return hits
`;

/**
 * Counts events under a key, shared between replicas through Redis. Without Redis, or
 * while it is slow or down, each replica counts on its own.
 */
@Injectable()
export class HitCounter {
  private readonly logger = new Logger(HitCounter.name);
  private readonly local = new Map<string, { hits: number; expiresAt: number }>();
  private down = false;

  constructor(private readonly redis: RedisService) {}

  /** Adds one, and returns the count so far. The key disappears `ttlMs` after its first hit. */
  async hit(key: string, ttlMs: number): Promise<number> {
    const shared = await this.orNull(() =>
      this.redis.getClient().eval(INCREMENT, 1, PREFIX + key, ttlMs),
    );
    return shared === null ? this.hitLocal(key, ttlMs) : Number(shared);
  }

  async read(key: string): Promise<number> {
    const shared = await this.orNull(async () =>
      Number((await this.redis.getClient().get(PREFIX + key)) ?? 0),
    );
    if (shared !== null) return shared;
    const entry = this.local.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.hits : 0;
  }

  private hitLocal(key: string, ttlMs: number): number {
    const now = Date.now();
    const entry = this.local.get(key);
    if (entry && entry.expiresAt > now) return ++entry.hits;
    if (this.local.size > SWEEP_ABOVE) {
      for (const [k, v] of this.local) if (v.expiresAt <= now) this.local.delete(k);
    }
    this.local.set(key, { hits: 1, expiresAt: now + ttlMs });
    return 1;
  }

  private async orNull<T>(ask: () => Promise<T>): Promise<T | null> {
    if (!this.redis.configured) return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const answer = await Promise.race([
        ask(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis timed out')), TIMEOUT_MS);
        }),
      ]);
      this.down = false;
      return answer;
    } catch (error) {
      if (!this.down) {
        this.down = true;
        this.logger.warn(`Counts fell back to memory: ${(error as Error).message}`);
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
