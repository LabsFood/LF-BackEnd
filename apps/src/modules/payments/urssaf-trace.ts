import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import type { UrssafExchange } from './urssaf-api.client';

const logger = new Logger('UrssafTrace');

/**
 * The test book recorder: each exchange with URSSAF (request and answer, never a
 * credential) in its own JSON file, named so they sort in call order. Sandbox only:
 * the environment refuses `URSSAF_TRACE_DIR` with `live`, as bodies hold identities.
 */
export function traceRecorder(dir: string): (exchange: UrssafExchange) => void {
  return (exchange) => {
    const name = [
      exchange.at.replace(/[:.]/g, '-'),
      exchange.method,
      exchange.path.replace(/^\/+/, '').replace(/\//g, '-'),
      exchange.requestId.slice(0, 8),
    ].join('_');
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(exchange, null, 2)}\n`);
    } catch (error) {
      logger.warn({
        event: 'urssaf.trace_failed',
        requestId: exchange.requestId,
        error: (error as Error).name,
      });
    }
  };
}
