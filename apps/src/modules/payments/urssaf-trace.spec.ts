import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import type { UrssafExchange } from './urssaf-api.client';
import { fillCahier, traceMarkdown, traceRecorder } from './urssaf-trace';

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

describe('traceMarkdown', () => {
  it('shows the request and the answer of a call', () => {
    const md = traceMarkdown(EXCHANGE);
    expect(md).toContain('POST /demandePaiement/rechercher → HTTP 200');
    expect(md).toContain('`abcdef12-3456-7890-abcd-ef1234567890`');
    expect(md).toContain('"idDemandePaiements": [\n    "dp-1"\n  ]');
  });

  it('shows the query of a GET and says when a body is empty', () => {
    const md = traceMarkdown({
      ...EXCHANGE,
      method: 'GET',
      path: '/particulier',
      query: { idClient: 'c-1' },
      requestBody: undefined,
    });
    expect(md).toContain('`idClient=c-1`');
    expect(md).toContain('_(vide)_');
  });
});

describe('fillCahier', () => {
  const at = (s: number) => `2026-12-08T10:00:0${s}.000Z`;
  const search = (s: number) => ({ ...EXCHANGE, at: at(s), requestId: `req-${s}` });

  it('puts each call under its marker, the last three of a kind', () => {
    const exchanges = [1, 2, 3, 4].map(search);
    const filled = fillCahier(
      'avant\n<!-- trace: POST /demandePaiement/rechercher -->\naprès',
      exchanges,
    );
    expect(filled).not.toContain('<!-- trace:');
    expect(filled).not.toContain('req-1');
    expect(filled).toContain('req-4');
    expect(filled).toContain('1 appel plus ancien omis');
    expect(filled.indexOf('req-2')).toBeLessThan(filled.indexOf('req-4'));
  });

  it('says so when a call is missing', () => {
    expect(fillCahier('<!-- trace: POST /particulier -->', [EXCHANGE])).toContain(
      'Aucune trace pour POST /particulier',
    );
  });
});
