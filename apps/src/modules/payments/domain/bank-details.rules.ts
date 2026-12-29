import { institutionsOf } from './french-banks';

/**
 * Whether an IBAN and a BIC name the same account, as URSSAF is believed to check it: it
 * refuses with `ERR_COORDONNEES_BANCAIRES` without saying more (seen 29/12/2026). Both are
 * normalised, and their shape is already checked. Pure.
 */

/** French territories have their own BIC country and keep an IBAN in FR. */
const FRENCH_BIC_COUNTRIES = new Set('FR MC GP MQ GF RE YT PM BL MF NC PF WF'.split(' '));
/** Crown dependencies bank with an IBAN in GB. */
const BRITISH_BIC_COUNTRIES = new Set(['GB', 'JE', 'GG', 'IM']);

/** France and Monaco: bank (5), branch (5), account (11), RIB key (2). */
const RIB = /^(?:FR|MC)\d{2}(\d{5})(\d{5})([A-Z0-9]{11})(\d{2})$/;

/** The RIB key's own values for letters: A-I are 1-9, J-R 1-9, S-Z 2-9. */
const ribDigit = (char: string): number => {
  if (/\d/.test(char)) return Number(char);
  const rank = char.charCodeAt(0) - 65;
  return rank < 18 ? (rank % 9) + 1 : rank - 16;
};

/**
 * The RIB key inside a French or Monegasque IBAN. The IBAN's own two digits can be right on
 * an invented account; this second key catches most of those. True for any other country.
 */
export function ribKeyOk(iban: string): boolean {
  if (!/^(?:FR|MC)/.test(iban)) return true;
  const rib = RIB.exec(iban);
  if (!rib) return false;
  let rest = 0;
  for (const char of rib[1] + rib[2] + rib[3] + rib[4]) {
    rest = (rest * 10 + ribDigit(char)) % 97;
  }
  return rest === 0;
}

/**
 * Whether the BIC is one of the IBAN's bank: same country, and for a French or Monegasque
 * account the same institution. A bank we do not know is accepted.
 */
export function bicOfIbanBank(bic: string, iban: string): boolean {
  const country = iban.slice(0, 2);
  const bicCountry = bic.slice(4, 6);
  if (country === 'GB') return BRITISH_BIC_COUNTRIES.has(bicCountry);
  if (country !== 'FR' && country !== 'MC') return bicCountry === country;
  if (!FRENCH_BIC_COUNTRIES.has(bicCountry)) return false;
  return institutionsOf(iban.slice(4, 9))?.has(bic.slice(0, 4)) ?? true;
}
