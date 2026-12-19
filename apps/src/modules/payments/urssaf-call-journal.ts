import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import { currentRequest } from '../../common/logging/request-context';
import { PrismaService } from '../../prisma/prisma.service';

/** Who a call to URSSAF was about. Ids only. */
export interface UrssafCallSubject {
  userId?: string;
  paymentIds?: string[];
}

/** One finished call, as `UrssafApiClient` reports it. No body, ever. */
export interface UrssafCallEntry {
  at: Date;
  operation: '010' | '020' | '050' | '070' | 'token';
  method: 'GET' | 'POST';
  path: string;
  httpStatus: number;
  errorCode?: string;
  /** Already scrubbed by `scrubForLog`. */
  errorMessage?: string;
  durationMs: number;
  attempts: number;
  urssafRequestId: string;
  subject?: UrssafCallSubject;
}

/** Rows older than this are deleted: long enough to follow a payment to its end. */
const RETENTION_DAYS = 180;

/**
 * Writes `urssaf_calls`, the journal the console reads. Best-effort: a write that
 * fails is logged and never fails the call to URSSAF it describes.
 */
@Injectable()
export class UrssafCallJournal {
  private readonly logger = new Logger(UrssafCallJournal.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async record(entry: UrssafCallEntry): Promise<void> {
    try {
      await this.prisma.urssafCall.create({
        data: {
          at: entry.at,
          mode: this.config.get<string>('urssaf.gateway', 'disabled'),
          operation: entry.operation,
          method: entry.method,
          path: entry.path,
          httpStatus: entry.httpStatus,
          outcome: entry.errorCode ? 'failed' : 'ok',
          errorCode: entry.errorCode?.slice(0, 64),
          errorMessage: entry.errorMessage?.slice(0, 300),
          durationMs: entry.durationMs,
          attempts: entry.attempts,
          urssafRequestId: entry.urssafRequestId,
          correlationId: currentRequest()?.requestId?.slice(0, 64) ?? null,
          userId: entry.subject?.userId ?? null,
          paymentIds: entry.subject?.paymentIds ?? [],
        },
      });
    } catch (error) {
      this.logger.warn({
        event: 'urssaf.journal_failed',
        urssafRequestId: entry.urssafRequestId,
        error: (error as Error).name,
      });
    }
  }

  /** Daily, 04:30 UTC. */
  @Cron('30 4 * * *', { name: 'urssaf-calls-purge' })
  async purge(): Promise<number> {
    try {
      const { count } = await this.prisma.urssafCall.deleteMany({
        where: { at: { lt: new Date(Date.now() - RETENTION_DAYS * 86_400_000) } },
      });
      this.logger.log({ event: 'job.urssaf_calls_purge', count });
      return count;
    } catch (error) {
      this.logger.error({ event: 'job.urssaf_calls_purge_failed' }, stackOf(error));
      return 0;
    }
  }
}
