import {
  bankAccountProblems,
  bicMatchesIban,
  holderCheck,
  normalizeBankAccount,
} from './bank-account.rules';

describe('bank account rules', () => {
  const valid = normalizeBankAccount({
    holderName: '  Atelier  Nadia Batch SAS ',
    iban: 'fr76 3000 6000 0112 3456 7890 189',
    bic: 'agri frpp xxx',
  });

  it('normalises spaces and case', () => {
    expect(valid).toEqual({
      holderName: 'Atelier Nadia Batch SAS',
      iban: 'FR7630006000011234567890189',
      bic: 'AGRIFRPPXXX',
    });
  });

  it('accepts a valid French account', () => {
    expect(bankAccountProblems(valid)).toEqual([]);
  });

  it('refuses a wrong checksum, a bad BIC and an empty holder', () => {
    expect(
      bankAccountProblems({
        holderName: '',
        iban: 'FR7630006000011234567890188',
        bic: 'AG',
      }),
    ).toEqual([
      { field: 'holderName', code: 'REQUIRED' },
      { field: 'iban', code: 'INVALID_IBAN' },
      { field: 'bic', code: 'INVALID_BIC' },
    ]);
  });

  it('refuses an account outside the SEPA zone', () => {
    // A valid Brazilian IBAN (checksum ok), not payable by SEPA transfer.
    expect(
      bankAccountProblems({
        holderName: 'Nadia B',
        iban: 'BR1800360305000010009795493C1',
        bic: 'CEFXBRSPXXX',
      }),
    ).toEqual([{ field: 'iban', code: 'IBAN_OUTSIDE_SEPA' }]);
  });

  it('matches the holder on the legal name, legal form and accents aside', () => {
    expect(holderCheck('ATELIER NADIA BATCH', ['Atelier Nadia Batch SAS'])).toBe('match');
    expect(holderCheck('M. Bénard Nadia', [null, 'Nadia Benard'])).toBe('match');
    expect(holderCheck('Société Untel', ['Atelier Nadia Batch SAS'])).toBe('mismatch');
    expect(holderCheck('Atelier Nadia', [null, ''])).toBe('unknown');
  });

  it('checks the BIC country against the IBAN, Monaco accepting French banks', () => {
    expect(bicMatchesIban('AGRIFRPPXXX', 'FR')).toBe(true);
    expect(bicMatchesIban('AGRIFRPPXXX', 'MC')).toBe(true);
    expect(bicMatchesIban('DEUTDEFFXXX', 'FR')).toBe(false);
  });
});
