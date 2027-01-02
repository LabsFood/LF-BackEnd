import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { drainBackground } from '../common/background';
import { PrismaClient } from '../generated/prisma/client';
import { postgresPoolConfig } from '../supabase/db-connection';

/** 65 minutes: the hourly jobs find the connections of the hour before. */
const IDLE_CONNECTION_MS = 65 * 60 * 1000;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: Pool;

  constructor(config: ConfigService) {
    const pool = new Pool({
      ...postgresPoolConfig(config.getOrThrow<string>('supabase.dbUrl')),
      // node-postgres stops at 10. Supabase answers in about 25 ms, so 10 connections were
      // the first thing to run out in the load test (docs/ops/test-de-charge.md).
      max: config.get<number>('supabase.poolMax', 30),
      // node-postgres closes a connection idle for 10 s, so the jobs that start together
      // (every 10 minutes, on the hour) each opened a new one: 1 to 2 s of TLS handshakes.
      // Past the hour, so the connections of one burst serve the next.
      idleTimeoutMillis: IDLE_CONNECTION_MS,
      // A connection the network dropped in silence is found out before a job takes it.
      keepAlive: true,
      keepAliveInitialDelayMillis: 60_000,
    });
    const adapter = new PrismaPg(pool);
    const log = config.get<boolean>('debug')
      ? (['warn', 'error'] as const)
      : (['error'] as const);
    super({ adapter, log: [...log] });
    this.pool = pool;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma connected to PostgreSQL.');
  }

  /**
   * After the HTTP server has closed, and once the emails and jobs under way are done:
   * closing the connections earlier would cut them between a change and its notice.
   */
  async onApplicationShutdown(): Promise<void> {
    await drainBackground();
    await this.$disconnect();
    await this.pool.end();
  }
}
