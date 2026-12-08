import {
  sentToUrssaf,
  sessionInvoiceProblems,
  type SessionInvoiceInput,
} from './session-invoice.rules';

const VALID: SessionInvoiceInput = {
  invoiceNumber: 'FA-2026-0042',
  invoiceDate: '2026-12-08',
  serviceDay: '2026-12-07',
  today: '2026-12-08',
};

describe('sessionInvoiceProblems', () => {
  it('accepts an invoice dated on or after the session, up to today', () => {
    expect(sessionInvoiceProblems(VALID)).toEqual([]);
    expect(sessionInvoiceProblems({ ...VALID, invoiceDate: '2026-12-07' })).toEqual([]);
  });

  it('wants a number that fits the register', () => {
    expect(sessionInvoiceProblems({ ...VALID, invoiceNumber: '  ' })).toEqual([
      { field: 'invoiceNumber', code: 'REQUIRED' },
    ]);
    expect(sessionInvoiceProblems({ ...VALID, invoiceNumber: 'F'.repeat(33) })).toEqual([
      { field: 'invoiceNumber', code: 'TOO_LONG' },
    ]);
    expect(sessionInvoiceProblems({ ...VALID, invoiceNumber: 'FA 42 é' })).toEqual([
      { field: 'invoiceNumber', code: 'INVALID_CHARACTERS' },
    ]);
  });

  it('refuses a date in the future or before the session (URSSAF refuses both)', () => {
    expect(sessionInvoiceProblems({ ...VALID, invoiceDate: '2026-12-09' })).toEqual([
      { field: 'invoiceDate', code: 'IN_THE_FUTURE' },
    ]);
    expect(sessionInvoiceProblems({ ...VALID, invoiceDate: '2026-12-06' })).toEqual([
      { field: 'invoiceDate', code: 'BEFORE_SERVICE' },
    ]);
    expect(sessionInvoiceProblems({ ...VALID, invoiceDate: '08/12/2026' })).toEqual([
      { field: 'invoiceDate', code: 'INVALID_DATE' },
    ]);
  });
});

describe('sentToUrssaf', () => {
  it('locks the invoice once a request carried it to URSSAF', () => {
    expect(
      sentToUrssaf([
        { method: 'avance_immediate', metadata: { urssafReference: 'dp-1' } },
      ]),
    ).toBe(true);
    expect(
      sentToUrssaf([
        { method: 'avance_immediate', metadata: { externalReference: 'UNI-42' } },
      ]),
    ).toBe(true);
  });

  it('leaves it open while nothing went to URSSAF', () => {
    expect(sentToUrssaf([])).toBe(false);
    expect(
      sentToUrssaf([
        { method: 'cb', metadata: null },
        { method: 'avance_immediate', metadata: { urssafReference: null } },
      ]),
    ).toBe(false);
  });
});
