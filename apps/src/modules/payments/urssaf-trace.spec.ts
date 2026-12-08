import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import type { UrssafExchange } from './urssaf-api.client';
import { traceRecorder } from './urssaf-trace';

const EXCHANGE: UrssafExchange = {
  at: '2026-12-08T10:15:30.123Z',
  method: 'POST',
  path: '/demandePaiement/rechercher',
  requestId: 'abcdef12-3456-7890-abcd-ef1234567890',
  requestBody: { idDemandePaiements: ['dp-1'] },
  status: 200,
  responseBody: { infoDemandePaiements: [] },
  durationMs: 42,
};

describe('traceRecorder', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'urssaf-trace-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes each exchange to its own file, in call order', () => {
    const record = traceRecorder(join(dir, 'nested'));
    record(EXCHANGE);
    record({
      ...EXCHANGE,
      at: '2026-12-08T10:15:31.000Z',
      method: 'GET',
      path: '/particulier',
    });

    const files = readdirSync(join(dir, 'nested')).sort();
    expect(files).toEqual([
      '2026-12-08T10-15-30-123Z_POST_demandePaiement-rechercher_abcdef12.json',
      '2026-12-08T10-15-31-000Z_GET_particulier_abcdef12.json',
    ]);
    expect(JSON.parse(readFileSync(join(dir, 'nested', files[0]), 'utf8'))).toEqual(
      EXCHANGE,
    );
  });

  it('never breaks the call when the trace cannot be written', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const file = join(dir, 'a-file');
    writeFileSync(file, '');
    expect(() => traceRecorder(file)(EXCHANGE)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'urssaf.trace_failed' }),
    );
    warn.mockRestore();
  });
});
