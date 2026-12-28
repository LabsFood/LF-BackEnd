import { Global, Module } from '@nestjs/common';

import { CacheService } from './cache.service';
import { HitCounter } from './hit-counter.service';
import { RedisThrottlerStorage } from './redis-throttler.storage';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [RedisService, CacheService, HitCounter, RedisThrottlerStorage],
  exports: [RedisService, CacheService, HitCounter, RedisThrottlerStorage],
})
export class RedisModule {}
