import { correctedLabels, correctionOf } from './urssaf-correction.rules';

const FORM = {
  civility: 'M' as const,
  birthName: 'Benali',
  usageName: null,
  firstNames: 'Karim Samir',
  birthDate: '1985-02-03',
  birthCountryCode: '99100',
  birthDepartmentCode: '034',
  birthCommuneCode: '34172',
  birthCommuneName: 'Montpellier',
  mobilePhone: '0612345678',
  email: 'karim.benali.@exemple.fr',
  address: {
    line1: 'Appartement 4, 12 rue des Lilas du Vieux Moulin',
    line2: null as string | null,
    postalCode: '34000',
    city: 'Montpellier',
    countryCode: '99100',
  },
};
const address = (line1: string, line2: string | null) => ({
  ...FORM,
  address: { ...FORM.address, line1, line2 },
});

describe('correctionOf', () => {
  it('sees nothing in an unchanged form, an empty line being no line', () => {
    expect(correctionOf(FORM, address(FORM.address.line1, ''), true).fields).toEqual([]);
  });

  it.each([
    ['a hyphen', { ...FORM, firstNames: 'Karim-Samir' }],
    ['a missing space', address('Appartement 4 ,12 rue des Lilas du Vieux Moulin', null)],
    ['lines split', address('12 rue des Lilas du Vieux Moulin', 'Appartement 4')],
  ])('takes %s as a slip of form', (_, after) => {
    expect(correctionOf(FORM, after, true).formOnly).toBe(true);
  });

  it.each([
    ['another name', { ...FORM, firstNames: 'Karim' }],
    ['another street number', address('12 rue des Lilas du Vieux Moulin', 'Appt 4')],
    ['digits passed over', address('2 rue des Lilas du Vieux Moulin', 'Appartement 41')],
    ['numbers swapped', address('4 rue des Lilas du Vieux Moulin', 'Appartement 12')],
    ['a birth date', { ...FORM, birthDate: '1985-03-02' }],
  ])('needs the agreement for %s', (_, after) => {
    expect(correctionOf(FORM, after, true).formOnly).toBe(false);
  });

  it('touches a dot in an e-mail only when URSSAF refuses it as written', () => {
    const after = { ...FORM, email: 'karim.benali@exemple.fr' };
    expect(correctionOf(FORM, after, true)).toEqual({
      fields: ['email'],
      formOnly: true,
    });
    expect(correctionOf(FORM, after, false).formOnly).toBe(false);
  });
});

it('names the fields in French, once each', () => {
  expect(correctedLabels(['email', 'birthCommuneCode', 'birthCommuneName'])).toBe(
    'e-mail, lieu de naissance',
  );
});
