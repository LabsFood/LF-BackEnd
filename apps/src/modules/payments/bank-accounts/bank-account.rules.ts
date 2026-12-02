import { ibanChecksumOk } from '../domain/urssaf-dossier.rules';

/**
 * The checks on a RIB a batch cooker deposits. Pure: the service seals, stores and
 * decides, this file only says what is wrong and what the console should look at.
 */

const IBAN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const BIC = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;

/**
 * The SEPA zone: Lab's Food pays by SEPA credit transfer, so an account outside it
 * cannot receive a payout. Monaco (MC) included, served like France.
 */
export const SEPA_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'CH',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GB',
  'GI',
  'GR',
  'HR',
  'HU',
  'IE',
  'IS',
  'IT',
  'LI',
  'LT',
  'LU',
  'LV',
  'MC',
  'MT',
  'NL',
  'NO',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
  'SM',
  'VA',
  'AD',
]);

export interface BankAccountInput {
  holderName: string;
  iban: string;
  bic: string;
}

export type BankAccountProblemCode =
  'REQUIRED' | 'INVALID_IBAN' | 'IBAN_OUTSIDE_SEPA' | 'INVALID_BIC';

export interface BankAccountProblem {
  field: keyof BankAccountInput;
  code: BankAccountProblemCode;
}

export function normalizeBankAccount(input: BankAccountInput): BankAccountInput {
  return {
    holderName: input.holderName.trim().replace(/\s+/g, ' '),
    iban: input.iban.replace(/[\s.-]/g, '').toUpperCase(),
    bic: input.bic.replace(/\s/g, '').toUpperCase(),
  };
}

/** Takes a normalised input; returns every problem, empty when it can be saved. */
export function bankAccountProblems(input: BankAccountInput): BankAccountProblem[] {
  const problems: BankAccountProblem[] = [];
  if (input.holderName.length < 2)
    problems.push({ field: 'holderName', code: 'REQUIRED' });
  if (!IBAN.test(input.iban) || !ibanChecksumOk(input.iban)) {
    problems.push({ field: 'iban', code: 'INVALID_IBAN' });
  } else if (!SEPA_COUNTRIES.has(input.iban.slice(0, 2))) {
    problems.push({ field: 'iban', code: 'IBAN_OUTSIDE_SEPA' });
  }
  if (!BIC.test(input.bic)) problems.push({ field: 'bic', code: 'INVALID_BIC' });
  return problems;
}

/** Legal forms and civilities that never decide whether two names are the same holder. */
const NOISE = new Set([
  'SAS',
  'SASU',
  'SARL',
  'EURL',
  'SA',
  'SCI',
  'SNC',
  'EI',
  'EIRL',
  'SELARL',
  'AE',
  'MICRO',
  'ENTREPRISE',
  'ENTREPRENEUR',
  'AUTO',
  'M',
  'MR',
  'MME',
  'MLLE',
  'MONSIEUR',
  'MADAME',
  'STE',
  'SOCIETE',
  'STE.',
  'ET',
  'DE',
  'DU',
  'DES',
  'LA',
  'LE',
  'LES',
]);

/** Upper case, no accents, no punctuation, no legal form: the words that name the holder. */
export function nameTokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word.length > 0 && !NOISE.has(word));
}

export type HolderCheck = 'match' | 'mismatch' | 'unknown';

/**
 * Whether the holder typed is the business on file: the legal name, or for a sole
 * trader the person's own name (a micro-entrepreneur's account is often in their
 * name). Same words in any order. `unknown` when the legal identity is not filled in.
 */
export function holderCheck(
  holderName: string,
  candidates: (string | null | undefined)[],
): HolderCheck {
  const known = candidates.filter((c): c is string => Boolean(c?.trim()));
  if (known.length === 0) return 'unknown';
  const holder = [...nameTokens(holderName)].sort().join(' ');
  if (!holder) return 'mismatch';
  return known.some((c) => [...nameTokens(c)].sort().join(' ') === holder)
    ? 'match'
    : 'mismatch';
}

/** The BIC's country (letters 5-6) is the IBAN's, or Monaco banks with a French BIC. */
export function bicMatchesIban(bic: string, ibanCountry: string): boolean {
  const bicCountry = bic.slice(4, 6);
  return bicCountry === ibanCountry || (ibanCountry === 'MC' && bicCountry === 'FR');
}
