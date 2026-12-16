import type { UrssafDossier } from './urssaf-dossier.rules';
import {
  closesLink,
  foldAscii,
  inscriptionProblems,
  linkStateFromTransmission,
  parseStreet,
  paymentFateFromStatus,
  paymentRequestProblems,
  requestOutcome,
  toInscriptionBody,
  transmissionResult,
  toPaymentRequestBody,
  transmissionSince,
} from './urssaf-api.rules';

const DOSSIER: UrssafDossier = {
  civility: 'F',
  birthName: 'Marchand',
  usageName: null,
  firstNames: 'Sophie Anne',
  birthDate: '1981-04-12',
  birthCountryCode: '99100',
  birthDepartmentCode: '075',
  birthCommuneCode: '75056',
  birthCommuneName: 'Paris',
  mobilePhone: '0612345678',
  email: 'sophie@exemple.fr',
  address: {
    line1: '12 rue des Lilas',
    line2: 'Bâtiment B',
    postalCode: '75011',
    city: 'Paris',
    countryCode: '99100',
  },
  iban: 'FR7630006000011234567890189',
  bic: 'AGRIFRPP',
  accountHolder: 'Sophie Marchand',
};
const COMMUNE = { code: '75111', label: 'PARIS 11' };

describe('foldAscii', () => {
  it('drops accents and ligatures: the API accepts A-Z only in names', () => {
    expect(foldAscii("Éloïse-Anaïs d'Ô")).toBe("Eloise-Anais d'O");
    expect(foldAscii('Œuvre Æ ß')).toBe('Oeuvre AE ss');
  });
});

describe('parseStreet', () => {
  it('splits number, type code and name', () => {
    expect(parseStreet('12 rue des Lilas')).toEqual({
      fields: { numeroVoie: '12', codeTypeVoie: 'R', libelleVoie: 'des Lilas' },
      warnings: [],
    });
  });

  it('reads the letter after the number (bis, ter, quater)', () => {
    expect(parseStreet('8 bis avenue de la République').fields).toEqual({
      numeroVoie: '8',
      lettreVoie: 'B',
      codeTypeVoie: 'AV',
      libelleVoie: 'de la Republique',
    });
    expect(parseStreet('4ter bd Saint-Germain').fields).toMatchObject({
      numeroVoie: '4',
      lettreVoie: 'T',
      codeTypeVoie: 'BD',
    });
  });

  it('knows two-word street types', () => {
    expect(parseStreet('5 zone industrielle Nord').fields).toMatchObject({
      codeTypeVoie: 'ZI',
      libelleVoie: 'Nord',
    });
  });

  it('puts what it cannot split in the complement, never invents a type', () => {
    expect(parseStreet('Le Beyssat')).toEqual({
      fields: { complement: 'Le Beyssat' },
      warnings: [],
    });
  });

  it('truncates a name over 28 characters and says so', () => {
    const { fields, warnings } = parseStreet(
      '1 rue de la Fédération des Travailleurs du Livre',
    );
    expect(fields.libelleVoie).toHaveLength(28);
    expect(warnings).toEqual(['STREET_NAME_TRUNCATED']);
  });

  it('ignores a number of zeros', () => {
    expect(parseStreet('0 rue Verte').fields.numeroVoie).toBeUndefined();
  });
});

describe('toInscriptionBody', () => {
  it('maps the dossier onto method 010', () => {
    expect(toInscriptionBody(DOSSIER, COMMUNE).body).toEqual({
      civilite: '2',
      nomNaissance: 'Marchand',
      prenoms: 'Sophie Anne',
      dateNaissance: '1981-04-12T00:00:00.000Z',
      lieuNaissance: {
        codePaysNaissance: '99100',
        departementNaissance: '075',
        communeNaissance: { codeCommune: '056', libelleCommune: 'Paris' },
      },
      numeroTelephonePortable: '0612345678',
      adresseMail: 'sophie@exemple.fr',
      adressePostale: {
        numeroVoie: '12',
        codeTypeVoie: 'R',
        libelleVoie: 'des Lilas',
        complement: 'Batiment B',
        libelleCommune: 'PARIS 11',
        codeCommune: '75111',
        codePostal: '75011',
        codePays: '99100',
      },
      coordonneeBancaire: {
        bic: 'AGRIFRPP',
        iban: 'FR7630006000011234567890189',
        titulaire: 'Sophie Marchand',
      },
    });
  });

  it('uses 1 for a man and keeps the usage name when there is one', () => {
    const { body } = toInscriptionBody(
      { ...DOSSIER, civility: 'M', usageName: 'Éluard' },
      COMMUNE,
    );
    expect(body.civilite).toBe('1');
    expect(body.nomUsage).toBe('Eluard');
  });

  it('takes the last three characters of the commune code, even for Corsica', () => {
    const { body } = toInscriptionBody(
      { ...DOSSIER, birthDepartmentCode: '02A', birthCommuneCode: '2A004' },
      COMMUNE,
    );
    expect(body.lieuNaissance.communeNaissance?.codeCommune).toBe('004');
  });

  it('writes the overseas commune as 0 + its last two characters', () => {
    const { body } = toInscriptionBody(
      { ...DOSSIER, birthDepartmentCode: '971', birthCommuneCode: '97105' },
      COMMUNE,
    );
    expect(body.lieuNaissance.communeNaissance?.codeCommune).toBe('005');
  });

  it('sends no department or commune for a birth abroad', () => {
    const { body } = toInscriptionBody(
      {
        ...DOSSIER,
        birthCountryCode: '99350',
        birthDepartmentCode: null,
        birthCommuneCode: null,
        birthCommuneName: null,
      },
      COMMUNE,
    );
    expect(body.lieuNaissance).toEqual({ codePaysNaissance: '99350' });
  });

  it('turns a +33 mobile into what the pattern accepts and cuts the label at 50', () => {
    const { body } = toInscriptionBody(
      { ...DOSSIER, mobilePhone: '+33612345678' },
      { code: '75111', label: 'X'.repeat(60) },
    );
    expect(body.numeroTelephonePortable).toBe('+33612345678');
    expect(body.adressePostale.libelleCommune).toHaveLength(50);
  });
});

describe('inscriptionProblems', () => {
  it('is empty for a good dossier', () => {
    expect(inscriptionProblems(DOSSIER, COMMUNE)).toEqual([]);
  });

  it('refuses a name that is empty once accents are gone', () => {
    expect(inscriptionProblems({ ...DOSSIER, birthName: '12' }, COMMUNE)).toContainEqual({
      field: 'birthName',
      code: 'INVALID_NAME',
    });
  });

  it('refuses an email the API pattern rejects', () => {
    expect(
      inscriptionProblems({ ...DOSSIER, email: "o'neil@exemple.fr" }, COMMUNE),
    ).toContainEqual({ field: 'email', code: 'INVALID_EMAIL' });
  });

  it('refuses a complement that cannot fit in 38 characters', () => {
    expect(
      inscriptionProblems(
        {
          ...DOSSIER,
          address: { ...DOSSIER.address, line1: 'Résidence', line2: 'x'.repeat(39) },
        },
        COMMUNE,
      ),
    ).toContainEqual({ field: 'address.line2', code: 'TOO_LONG' });
  });

  it('needs the INSEE code of the address commune', () => {
    expect(inscriptionProblems(DOSSIER, { code: '', label: 'PARIS' })).toContainEqual({
      field: 'address.communeCode',
      code: 'REQUIRED',
    });
  });
});

const PAYMENT = {
  idClient: 'af0be430-908a-11eb-a8b3-0242ac130003',
  clientBirthDate: '1981-04-12',
  invoiceNumber: 'LF-2026-000123',
  invoiceDate: '2026-12-05',
  serviceDate: '2026-12-04',
  chefNovaCode: 'SAP530655042',
  totalTtcCents: 12000,
  totalHtCents: 10000,
  today: '2026-12-06',
};

describe('toPaymentRequestBody', () => {
  it('maps one prestation of meal preparation onto method 050', () => {
    expect(toPaymentRequestBody(PAYMENT, 'labsfood.fr')).toEqual({
      idTiersFacturation: 'labsfood.fr',
      idClient: PAYMENT.idClient,
      dateNaissanceClient: '1981-04-12T00:00:00.000Z',
      numFactureTiers: 'LF-2026-000123',
      dateFacture: '2026-12-05T00:00:00.000Z',
      dateDebutEmploi: '2026-12-04T00:00:00.000Z',
      dateFinEmploi: '2026-12-04T00:00:00.000Z',
      mntFactureTTC: 120,
      mntFactureHT: 100,
      inputPrestations: [
        {
          codeNature: '120',
          quantite: 1,
          unite: 'FORFAIT',
          mntUnitaireTTC: 120,
          mntPrestationTTC: 120,
          mntPrestationHT: 100,
          mntPrestationTVA: 20,
          dateDebutEmploi: '2026-12-04T00:00:00.000Z',
          dateFinEmploi: '2026-12-04T00:00:00.000Z',
          complement2: 'SAP530655042',
        },
      ],
    });
  });

  it('carries the amounts as euros with two decimals', () => {
    const body = toPaymentRequestBody(
      { ...PAYMENT, totalTtcCents: 12345, totalHtCents: 12345 },
      'x',
    );
    expect(body.mntFactureTTC).toBe(123.45);
    expect(body.inputPrestations[0]?.mntPrestationTVA).toBe(0);
  });
});

describe('paymentRequestProblems', () => {
  it('is empty for a good request', () => {
    expect(paymentRequestProblems(PAYMENT)).toEqual([]);
  });

  it.each([
    ['chefNovaCode', { chefNovaCode: 'NOVA1' }, 'INVALID_NOVA'],
    ['invoiceNumber', { invoiceNumber: 'x'.repeat(51) }, 'TOO_LONG'],
    ['invoiceDate', { invoiceDate: '2026-12-07' }, 'IN_THE_FUTURE'],
    ['serviceDate', { serviceDate: '2026-12-07' }, 'IN_THE_FUTURE'],
    [
      'serviceDate',
      { serviceDate: '2026-12-06', invoiceDate: '2026-12-05' },
      'AFTER_INVOICE',
    ],
    ['totalHtCents', { totalHtCents: 13000 }, 'ABOVE_TOTAL'],
    ['totalTtcCents', { totalTtcCents: 0, totalHtCents: 0 }, 'NOT_POSITIVE'],
  ])('refuses a bad %s', (field, patch, code) => {
    expect(paymentRequestProblems({ ...PAYMENT, ...patch })).toContainEqual({
      field,
      code,
    });
  });

  it('accepts a SIRET-style intervenant number', () => {
    expect(
      paymentRequestProblems({ ...PAYMENT, chefNovaCode: 'SIR53065504200001' }),
    ).toEqual([]);
  });
});

describe('paymentFateFromStatus', () => {
  it.each([
    ['10', 'in_progress'],
    ['20', 'in_progress'],
    ['30', 'in_progress'],
    ['50', 'in_progress'],
    ['70', 'paid'],
    ['270', 'paid'],
    ['40', 'refused'],
    ['110', 'cancelled'],
    ['111', 'cancelled'],
    ['112', 'cancelled'],
    ['60', 'unpaid'],
    ['120', 'unpaid'],
    ['260', 'unpaid'],
    ['999', 'unknown'],
  ])('reads status %s as %s', (code, fate) => {
    expect(paymentFateFromStatus(code)).toBe(fate);
  });
});

describe('linkStateFromTransmission', () => {
  it('activates the link when URSSAF accepts the transmission', () => {
    expect(linkStateFromTransmission({ etat: 'OK', code: 'APPAREILLAGE_VALIDE' })).toBe(
      'active',
    );
  });

  it('waits for the client while the registration is not accepted', () => {
    expect(linkStateFromTransmission({ etat: 'KO', code: 'APPAREILLAGE_EC' })).toBe(
      'pending',
    );
    expect(linkStateFromTransmission({ etat: 'KO', code: 'APPAREILLAGE_NF' })).toBe(
      'pending',
    );
  });

  it('flags a blocked account or an expired mandate', () => {
    expect(linkStateFromTransmission({ etat: 'KO', code: 'PARTICULIER_BLOQUE' })).toBe(
      'blocked',
    );
    expect(linkStateFromTransmission({ etat: 'KO', code: 'MANDAT_ECHU' })).toBe(
      'blocked',
    );
  });

  it('never activates on an unknown KO code', () => {
    expect(linkStateFromTransmission({ etat: 'KO', code: 'AUTRE' })).toBe('pending');
  });
});

describe('transmissionResult', () => {
  it('keeps the id of a request URSSAF integrated', () => {
    expect(transmissionResult({ idDemandePaiement: 'dp-1', errors: [] })).toEqual({
      kind: 'accepted',
      id: 'dp-1',
    });
  });

  it('reads a duplicate invoice as already sent: the search finds its id', () => {
    expect(
      transmissionResult({
        errors: [{ code: 'ERR_FACTURE_DOUBLON', message: 'Doublon' }],
      }),
    ).toEqual({ kind: 'duplicate' });
  });

  it('gives every code and message of a rejection', () => {
    expect(
      transmissionResult({
        errors: [
          { code: 'ERR_MANDAT_ECHU', message: 'Mandat échu' },
          { code: 'ERR_DATE', description: 'Date de naissance' },
        ],
      }),
    ).toEqual({
      kind: 'rejected',
      codes: ['ERR_MANDAT_ECHU', 'ERR_DATE'],
      reason: 'URSSAF ERR_MANDAT_ECHU: Mandat échu; ERR_DATE: Date de naissance',
    });
  });

  it('never reads an empty answer as accepted', () => {
    expect(transmissionResult(undefined)).toEqual({
      kind: 'rejected',
      codes: [],
      reason: 'URSSAF gave no answer for this request.',
    });
  });
});

describe('requestOutcome', () => {
  it('settles a paid request', () => {
    expect(requestOutcome({ statut: { code: '70' } })).toEqual({
      settle: 'paid',
      unpaid: false,
    });
  });

  it('waits while URSSAF works on it', () => {
    for (const code of ['10', '20', '30', '50', '999']) {
      expect(requestOutcome({ statut: { code } })).toEqual({
        settle: null,
        unpaid: false,
      });
    }
    expect(requestOutcome({})).toEqual({ settle: null, unpaid: false });
  });

  it("fails a refused request with URSSAF's reason", () => {
    expect(
      requestOutcome({
        statut: { code: '40', libelle: 'Refusée' },
        infoRejet: { code: 'REFUS_PARTICULIER', commentaire: 'Contestée' },
      }),
    ).toEqual({
      settle: 'refused',
      unpaid: false,
      reason: 'URSSAF 40: REFUS_PARTICULIER Contestée',
    });
  });

  it('fails a cancelled request', () => {
    expect(requestOutcome({ statut: { code: '110', libelle: 'Annulée' } })).toEqual({
      settle: 'refused',
      unpaid: false,
      reason: 'URSSAF 110: Annulée',
    });
  });

  it('settles an unpaid request once URSSAF has transferred the money, and flags the debt', () => {
    expect(
      requestOutcome({
        statut: { code: '60' },
        infoVirement: { mntVirement: 90 },
      }),
    ).toEqual({ settle: 'paid', unpaid: true });
  });

  it('waits on an unpaid request with no transfer yet, flagged', () => {
    expect(requestOutcome({ statut: { code: '60' } })).toEqual({
      settle: null,
      unpaid: true,
    });
  });
});

describe('closesLink', () => {
  it('closes the client’s link on a refusal about their account or mandate', () => {
    expect(closesLink(['ERR_CMPT_BLOQUE'])).toBe(true);
    expect(closesLink(['ERR_DATE', 'ERR_MANDAT_ECHU'])).toBe(true);
  });

  it('keeps it on a refusal about the request itself', () => {
    expect(closesLink(['ERR_FACTURE_DOUBLON'])).toBe(false);
    expect(closesLink(['PARAM_INVALIDE'])).toBe(false);
    expect(closesLink([])).toBe(false);
  });
});

describe('transmissionSince', () => {
  it('reads the acceptance date of APPAREILLAGE_VALIDE, Paris time', () => {
    expect(
      transmissionSince('Transmission de DP possible depuis le 16/12/2026 17:02:11'),
    ).toEqual(new Date('2026-12-16T16:02:11Z'));
    expect(transmissionSince('… depuis le 01/07/2026 09:30:00')).toEqual(
      new Date('2026-07-01T07:30:00Z'),
    );
  });

  it('gives null when there is no date', () => {
    expect(transmissionSince('Appareillage valide')).toBeNull();
    expect(transmissionSince(undefined)).toBeNull();
  });
});
