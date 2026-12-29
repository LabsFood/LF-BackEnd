import { bicOfIbanBank, ribKeyOk } from './bank-details.rules';
import { ibanChecksumOk } from './urssaf-dossier.rules';

const CREDIT_AGRICOLE = 'FR7630006000011234567890189';
const LA_POSTE = 'FR1420041010050500013M02606'; // the IBAN registry's example, with a letter

/** The IBAN of any 23 characters, with the two digits that make its checksum pass. */
const withChecksum = (country: string, bban: string) => {
  for (let key = 2; key <= 98; key++) {
    const iban = `${country}${String(key).padStart(2, '0')}${bban}`;
    if (ibanChecksumOk(iban)) return iban;
  }
  throw new Error('no key');
};

describe('bank-details rules', () => {
  it('checks the RIB key, letters included', () => {
    expect(ribKeyOk(CREDIT_AGRICOLE)).toBe(true);
    expect(ribKeyOk(LA_POSTE)).toBe(true);
    expect(ribKeyOk('MC5811222000010123456789030')).toBe(true);
  });

  it('refuses an invented French account whose IBAN checksum is right', () => {
    const invented = withChecksum('FR', '30006000011234567890188');
    expect(ibanChecksumOk(invented)).toBe(true);
    expect(ribKeyOk(invented)).toBe(false);
  });

  it('refuses a French IBAN of the wrong length, and leaves other countries alone', () => {
    expect(ribKeyOk(CREDIT_AGRICOLE.slice(0, -1))).toBe(false);
    expect(ribKeyOk('DE89370400440532013000')).toBe(true);
  });

  it('takes any branch of the bank, with or without XXX', () => {
    for (const bic of ['AGRIFRPP', 'AGRIFRPPXXX', 'AGRIFRPP882']) {
      expect(bicOfIbanBank(bic, CREDIT_AGRICOLE)).toBe(true);
    }
    expect(bicOfIbanBank('PSSTFRPPPAR', LA_POSTE)).toBe(true);
  });

  it('refuses another bank, a misspelt one and another country', () => {
    expect(bicOfIbanBank('BNPAFRPPXXX', CREDIT_AGRICOLE)).toBe(false);
    expect(bicOfIbanBank('BNAPFRPPXXX', CREDIT_AGRICOLE)).toBe(false);
    expect(bicOfIbanBank('AGRIDEFF', CREDIT_AGRICOLE)).toBe(false);
    expect(bicOfIbanBank('AGRIFRPP', 'DE89370400440532013000')).toBe(false);
  });

  it('accepts a bank it does not know, and overseas and Monaco BICs', () => {
    expect(bicOfIbanBank('ABCDFRPP', withChecksum('FR', '99999000011234567890100'))).toBe(
      true,
    );
    const bnp = withChecksum('FR', '30004000011234567890100');
    for (const bic of ['BNPAGPGX', 'BNPAMCM1', 'BNPAFRPP']) {
      expect(bicOfIbanBank(bic, bnp)).toBe(true);
    }
  });
});
