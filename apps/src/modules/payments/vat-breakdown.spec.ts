import { vatBreakdown } from './vat-breakdown';

describe('vatBreakdown', () => {
  it('splits a TTC amount like the invoices do', () => {
    const b = vatBreakdown(15000, 1000);
    expect(b.ht).toBe(
      (136.36).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }),
    );
    expect(b.vat).toBe(
      (13.64).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }),
    );
    expect(b.rate).toBe('10 %');
  });

  it('writes a decimal rate the French way', () => {
    expect(vatBreakdown(10550, 550).rate).toBe('5,5 %');
  });
});
