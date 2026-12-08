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

/** Shown per kind of call in the cahier: the job polls 070 every 30 min. */
const PER_KIND = 3;

const jsonBlock = (body: unknown) =>
  body === undefined
    ? '_(vide)_'
    : `\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\``;

/** One exchange, as the cahier de tests shows it (French: it goes to URSSAF). */
export function traceMarkdown(e: UrssafExchange): string {
  return [
    `#### ${e.method} ${e.path} → HTTP ${e.status}`,
    '',
    `- Horodatage : ${e.at} (${e.durationMs} ms)`,
    `- x-request-id : \`${e.requestId}\``,
    ...(e.query ? [`- Paramètres : \`${new URLSearchParams(e.query).toString()}\``] : []),
    '',
    '**Requête**',
    '',
    jsonBlock(e.requestBody),
    '',
    '**Réponse**',
    '',
    jsonBlock(e.responseBody),
  ].join('\n');
}

/**
 * Replaces each `<!-- trace: METHOD /path -->` marker of the cahier template with the
 * last calls of that kind, oldest first.
 */
export function fillCahier(template: string, exchanges: UrssafExchange[]): string {
  const sorted = [...exchanges].sort((a, b) => a.at.localeCompare(b.at));
  return template.replace(
    /<!-- trace: (GET|POST) (\S+) -->/g,
    (_marker, method: string, path: string) => {
      const kind = sorted.filter((e) => e.method === method && e.path === path);
      if (kind.length === 0) {
        return `> Aucune trace pour ${method} ${path} : relancer le scénario.`;
      }
      const omitted = kind.length - PER_KIND;
      return [
        ...(omitted > 0
          ? [
              `_${omitted} appel${omitted > 1 ? 's' : ''} plus ancien${omitted > 1 ? 's' : ''} omis._`,
            ]
          : []),
        ...kind.slice(-PER_KIND).map(traceMarkdown),
      ].join('\n\n');
    },
  );
}
