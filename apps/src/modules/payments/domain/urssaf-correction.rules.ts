import type { UrssafDossier } from './urssaf-dossier.rules';

/**
 * What an admin may change in a client's URSSAF form (MajorD, 28/12): a slip of form (a
 * comma, a space, an address line put in the other one) at once; anything else only with
 * the client's agreement. The bank account is never part of it. Pure.
 */

/** The dossier without the account URSSAF debits, which only the client changes. */
export type CorrectableDossier = Omit<UrssafDossier, 'iban' | 'bic' | 'accountHolder'>;

const FIELDS: Record<string, (d: CorrectableDossier) => string | null | undefined> = {
  civility: (d) => d.civility,
  birthName: (d) => d.birthName,
  usageName: (d) => d.usageName,
  firstNames: (d) => d.firstNames,
  birthDate: (d) => d.birthDate,
  birthCountryCode: (d) => d.birthCountryCode,
  birthDepartmentCode: (d) => d.birthDepartmentCode,
  birthCommuneCode: (d) => d.birthCommuneCode,
  birthCommuneName: (d) => d.birthCommuneName,
  mobilePhone: (d) => d.mobilePhone,
  email: (d) => d.email,
  'address.line1': (d) => d.address.line1,
  'address.line2': (d) => d.address.line2,
  'address.postalCode': (d) => d.address.postalCode,
  'address.city': (d) => d.address.city,
  'address.countryCode': (d) => d.address.countryCode,
};

/** Letters and digits only; two numbers side by side stay two numbers (`4, 12` ≠ `41 2`). */
const bare = (value: string | null | undefined) =>
  (value ?? '')
    .toLowerCase()
    .replace(/(\d)[^\p{L}\p{N}]+(?=\d)/gu, '$1|')
    .replace(/[^\p{L}\p{N}|]/gu, '');

/** The same words, lines possibly swapped: « Appt 4, 12 rue X » → « 12 rue X » + « Appt 4 ». */
function sameAddress(a: CorrectableDossier['address'], b: CorrectableDossier['address']) {
  const before = bare(`${a.line1} ${a.line2 ?? ''}`);
  return (
    bare(`${b.line1} ${b.line2 ?? ''}`) === before ||
    bare(`${b.line2 ?? ''} ${b.line1}`) === before
  );
}

export function correctionOf(
  before: CorrectableDossier,
  after: CorrectableDossier,
  /** URSSAF refuses the email as written: only then is a dot in it a slip. */
  emailRefused: boolean,
): { fields: string[]; formOnly: boolean } {
  const fields = Object.keys(FIELDS).filter(
    (f) => (FIELDS[f](before) || null) !== (FIELDS[f](after) || null),
  );
  const formOnly = fields.every((f) => {
    if (f === 'address.line1' || f === 'address.line2') {
      return sameAddress(before.address, after.address);
    }
    if (f === 'email' && !emailRefused) return false;
    return bare(FIELDS[f](before)) === bare(FIELDS[f](after));
  });
  return { fields, formOnly };
}

const LABELS: Record<string, string> = {
  civility: 'civilité',
  birthName: 'nom de naissance',
  usageName: 'nom d’usage',
  firstNames: 'prénoms',
  birthDate: 'date de naissance',
  mobilePhone: 'mobile',
  email: 'e-mail',
  'address.line1': 'adresse',
  'address.line2': 'complément d’adresse',
  'address.postalCode': 'code postal',
  'address.city': 'commune',
  'address.countryCode': 'pays',
};

/** The fields in French, for the client's e-mail: names only, never what they hold. */
export const correctedLabels = (fields: string[]): string =>
  [...new Set(fields.map((f) => LABELS[f] ?? 'lieu de naissance'))].join(', ');
