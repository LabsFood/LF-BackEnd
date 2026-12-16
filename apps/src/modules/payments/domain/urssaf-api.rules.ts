import type { DossierProblem, UrssafDossier } from './urssaf-dossier.rules';
import { FRANCE_INSEE } from './urssaf-dossier.rules';
import { parisMinute } from '../../../common/paris-time';

/**
 * When the client accepted the registration, from method 020's `APPAREILLAGE_VALIDE`
 * description: « Transmission de DP possible depuis le 16/12/2026 17:02:11 », Paris
 * time (doc v1.30.18, 4.8). `null` when the text carries no such date.
 */
export function transmissionSince(description: string | null | undefined): Date | null {
  const m = /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/.exec(
    description ?? '',
  );
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss] = m;
  const day = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd)));
  if (Number.isNaN(day.getTime())) return null;
  const at = parisMinute(day, Number(hh) * 60 + Number(mi));
  return new Date(at.getTime() + Number(ss ?? 0) * 1000);
}

/**
 * What URSSAF's "tiers de prestation" API (v1.30.18) wants, derived from what we hold.
 * Pure: no call, no log. The dossier is validated by `urssaf-dossier.rules.ts` first;
 * these rules add what only the API checks (A-Z names, structured address, formats).
 */

/** `ENF`-style natures are numbers in the referential: 120 = préparation de repas à domicile. */
export const NATURE_MEAL_PREPARATION = '120';

const iso = (day: string) => `${day}T00:00:00.000Z`;
const euros = (cents: number) => Number((cents / 100).toFixed(2));

/** The API takes A-Z only: no accent, no ligature. */
export function foldAscii(value: string): string {
  return value
    .replace(/’/g, "'")
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'Oe')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

/* ── Street: "12 bis rue des Lilas" → numeroVoie, lettreVoie, codeTypeVoie, libelleVoie ── */

export interface StreetFields {
  numeroVoie?: string;
  lettreVoie?: string;
  codeTypeVoie?: string;
  libelleVoie?: string;
  complement?: string;
}

/** The common types of the URSSAF referential (§4.7), longest first when matching. */
const STREET_TYPES: ReadonlyArray<readonly [string, string]> = [
  ['zone industrielle', 'ZI'],
  ['vieux chemin', 'VCH'],
  ['rond point', 'RP'],
  ['grand rue', 'GR'],
  ['petite rue', 'PR'],
  ['lieu dit', 'LD'],
  ['allee', 'ALL'],
  ['all', 'ALL'],
  ['avenue', 'AV'],
  ['av', 'AV'],
  ['batiment', 'BAT'],
  ['boulevard', 'BD'],
  ['bld', 'BD'],
  ['bd', 'BD'],
  ['chaussee', 'CHS'],
  ['chemin', 'CHE'],
  ['che', 'CHE'],
  ['cite', 'CI'],
  ['clos', 'CL'],
  ['cours', 'C'],
  ['domaine', 'DOM'],
  ['esplanade', 'ESP'],
  ['faubourg', 'FG'],
  ['fg', 'FG'],
  ['galerie', 'GAL'],
  ['hameau', 'HAM'],
  ['immeuble', 'IMB'],
  ['impasse', 'IMP'],
  ['imp', 'IMP'],
  ['jardin', 'JAR'],
  ['lotissement', 'LOT'],
  ['mail', 'ML'],
  ['maison', 'MAI'],
  ['montee', 'MTE'],
  ['parc', 'PAR'],
  ['parvis', 'PA'],
  ['passage', 'PAS'],
  ['pas', 'PAS'],
  ['pavillon', 'PAV'],
  ['place', 'PL'],
  ['pl', 'PL'],
  ['pont', 'PO'],
  ['porte', 'POR'],
  ['port', 'PT'],
  ['quai', 'Q'],
  ['quartier', 'QU'],
  ['residence', 'RES'],
  ['route', 'RTE'],
  ['rte', 'RTE'],
  ['rue', 'R'],
  ['ruelle', 'RUL'],
  ['sentier', 'SEN'],
  ['square', 'SQ'],
  ['traverse', 'TRA'],
  ['villa', 'VLA'],
  ['voie', 'VO'],
]
  .map(([word, code]) => [word, code] as const)
  .sort((a, b) => b[0].length - a[0].length);

const LETTERS: Record<string, string> = {
  bis: 'B',
  ter: 'T',
  quater: 'Q',
  quinquies: 'C',
};

const STREET_NAME_MAX = 28;
const COMPLEMENT_MAX = 38;

const plain = (value: string) =>
  value
    .replace(/[^A-Za-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function parseStreet(line1: string): { fields: StreetFields; warnings: string[] } {
  const text = plain(foldAscii(line1));
  const head = /^(\d{1,4})\s*(bis|ter|quater|quinquies|[a-z])?\b\s*(.*)$/i.exec(text);
  const number = head && !/^0+$/.test(head[1]!) ? head[1]! : undefined;
  const letter =
    number && head![2]
      ? (LETTERS[head![2].toLowerCase()] ?? head![2].toUpperCase())
      : undefined;
  const body = head ? head[3]! : text;

  const lower = body.toLowerCase();
  const type = STREET_TYPES.find(
    ([word]) => lower === word || lower.startsWith(`${word} `),
  );
  const name = type ? body.slice(type[0].length).trim() : '';
  if (!type || !name) return { fields: { complement: text }, warnings: [] };

  const fields: StreetFields = {
    ...(number ? { numeroVoie: number } : {}),
    ...(letter ? { lettreVoie: letter } : {}),
    codeTypeVoie: type[1],
    libelleVoie: name.slice(0, STREET_NAME_MAX).trim(),
  };
  return {
    fields,
    warnings: name.length > STREET_NAME_MAX ? ['STREET_NAME_TRUNCATED'] : [],
  };
}

/* ── Method 010: register a client ───────────────────────────────────────────── */

export interface AddressCommune {
  /** INSEE code of the commune of the postal address. */
  code: string;
  label: string;
}

export interface InscriptionBody {
  civilite: '1' | '2';
  nomNaissance: string;
  nomUsage?: string;
  prenoms: string;
  dateNaissance: string;
  lieuNaissance: {
    codePaysNaissance: string;
    departementNaissance?: string;
    communeNaissance?: { codeCommune: string; libelleCommune: string };
  };
  numeroTelephonePortable: string;
  adresseMail: string;
  adressePostale: StreetFields & {
    lieuDit?: string;
    libelleCommune: string;
    codeCommune: string;
    codePostal: string;
    codePays: string;
  };
  coordonneeBancaire: { bic: string; iban: string; titulaire: string };
}

const NAME_ASCII = /^[A-Za-z]+(?:[ '-][A-Za-z]+)*$/;
const EMAIL_API =
  /^[a-zA-Z0-9%+_-]+(\.[a-zA-Z0-9%+_-]+)*@([a-zA-Z0-9-]*[a-zA-Z0-9]\.)+[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9]$/;
const COMMUNE_CODE = /^(\d{5}|2[AB]\d{3})$/;

/** Last three characters of the INSEE code; overseas: 0 + the last two. */
function birthCommuneCode(department: string, communeCode: string): string {
  return department.startsWith('97')
    ? `0${communeCode.slice(-2)}`
    : communeCode.slice(-3);
}

export function toInscriptionBody(
  d: UrssafDossier,
  commune: AddressCommune,
): { body: InscriptionBody; warnings: string[] } {
  const street = parseStreet(d.address.line1);
  const extra = d.address.line2 ? plain(foldAscii(d.address.line2)) : '';
  const streetParsed = street.fields.libelleVoie !== undefined;

  const born = d.birthCountryCode === FRANCE_INSEE;
  const lieuNaissance: InscriptionBody['lieuNaissance'] = {
    codePaysNaissance: d.birthCountryCode,
  };
  if (born && d.birthDepartmentCode && d.birthCommuneCode) {
    lieuNaissance.departementNaissance = d.birthDepartmentCode;
    lieuNaissance.communeNaissance = {
      codeCommune: birthCommuneCode(d.birthDepartmentCode, d.birthCommuneCode),
      libelleCommune: foldAscii(d.birthCommuneName ?? '').slice(0, 50),
    };
  }

  const address: InscriptionBody['adressePostale'] = {
    ...street.fields,
    ...(extra
      ? streetParsed
        ? { complement: extra.slice(0, COMPLEMENT_MAX) }
        : { lieuDit: extra.slice(0, COMPLEMENT_MAX) }
      : {}),
    libelleCommune: plain(foldAscii(commune.label)).slice(0, 50),
    codeCommune: commune.code,
    codePostal: d.address.postalCode,
    codePays: d.address.countryCode,
  };

  return {
    body: {
      civilite: d.civility === 'M' ? '1' : '2',
      nomNaissance: foldAscii(d.birthName),
      ...(d.usageName ? { nomUsage: foldAscii(d.usageName) } : {}),
      prenoms: foldAscii(d.firstNames),
      dateNaissance: iso(d.birthDate),
      lieuNaissance,
      numeroTelephonePortable: d.mobilePhone,
      adresseMail: d.email,
      adressePostale: address,
      coordonneeBancaire: { bic: d.bic, iban: d.iban, titulaire: d.accountHolder },
    },
    warnings: street.warnings,
  };
}

/** What the API would refuse that the dossier rules let through. */
export function inscriptionProblems(
  d: UrssafDossier,
  commune: AddressCommune,
): DossierProblem[] {
  const problems: DossierProblem[] = [];
  const flag = (field: string, code: string) => problems.push({ field, code });

  if (!NAME_ASCII.test(foldAscii(d.birthName))) flag('birthName', 'INVALID_NAME');
  if (d.usageName && !NAME_ASCII.test(foldAscii(d.usageName)))
    flag('usageName', 'INVALID_NAME');
  if (!NAME_ASCII.test(foldAscii(d.firstNames))) flag('firstNames', 'INVALID_NAME');
  if (!EMAIL_API.test(d.email)) flag('email', 'INVALID_EMAIL');
  if (!COMMUNE_CODE.test(commune.code)) flag('address.communeCode', 'REQUIRED');

  const street = parseStreet(d.address.line1);
  if (!d.address.line1.trim()) flag('address.line1', 'REQUIRED');
  if ((street.fields.complement?.length ?? 0) > COMPLEMENT_MAX)
    flag('address.line1', 'TOO_LONG');
  if ((d.address.line2?.length ?? 0) > COMPLEMENT_MAX) flag('address.line2', 'TOO_LONG');
  return problems;
}

/* ── Method 050: transmit a payment request ──────────────────────────────────── */

export interface PaymentRequestInput {
  /** URSSAF's `idClient`, returned by method 010. */
  idClient: string;
  /** `YYYY-MM-DD`. */
  clientBirthDate: string;
  invoiceNumber: string;
  invoiceDate: string;
  serviceDate: string;
  /**
   * When the session started and ended (ISO instants). URSSAF compares the start,
   * hour included, with the moment the client accepted the registration
   * (`ERR_LIEN_PARTICULIER_PRESTATAIRE`, doc v1.30.18 p. 46): midnight of the
   * service day would fall before a registration made the same day. Without them,
   * midnight of `serviceDate`.
   */
  serviceStartsAt?: string;
  serviceEndsAt?: string;
  /** The chef's NOVA (`SAP` + 9 digits) or SIRET (`SIR` + 14 digits) number. */
  chefNovaCode: string;
  totalTtcCents: number;
  totalHtCents: number;
  /** `YYYY-MM-DD`, injected so the rule stays pure. */
  today: string;
}

export interface PaymentRequestBody {
  idTiersFacturation: string;
  idClient: string;
  dateNaissanceClient: string;
  numFactureTiers: string;
  dateFacture: string;
  dateDebutEmploi: string;
  dateFinEmploi: string;
  mntFactureTTC: number;
  mntFactureHT: number;
  inputPrestations: Array<{
    codeNature: string;
    quantite: number;
    unite: 'FORFAIT' | 'HEURE';
    mntUnitaireTTC: number;
    mntPrestationTTC: number;
    mntPrestationHT: number;
    mntPrestationTVA: number;
    dateDebutEmploi: string;
    dateFinEmploi: string;
    complement2: string;
  }>;
}

export function toPaymentRequestBody(
  p: PaymentRequestInput,
  idTiersFacturation: string,
): PaymentRequestBody {
  const ttc = euros(p.totalTtcCents);
  return {
    idTiersFacturation,
    idClient: p.idClient,
    dateNaissanceClient: iso(p.clientBirthDate),
    numFactureTiers: p.invoiceNumber,
    dateFacture: iso(p.invoiceDate),
    dateDebutEmploi: p.serviceStartsAt ?? iso(p.serviceDate),
    dateFinEmploi: p.serviceEndsAt ?? p.serviceStartsAt ?? iso(p.serviceDate),
    mntFactureTTC: ttc,
    mntFactureHT: euros(p.totalHtCents),
    inputPrestations: [
      {
        codeNature: NATURE_MEAL_PREPARATION,
        quantite: 1,
        unite: 'FORFAIT',
        mntUnitaireTTC: ttc,
        mntPrestationTTC: ttc,
        mntPrestationHT: euros(p.totalHtCents),
        mntPrestationTVA: euros(p.totalTtcCents - p.totalHtCents),
        dateDebutEmploi: p.serviceStartsAt ?? iso(p.serviceDate),
        dateFinEmploi: p.serviceEndsAt ?? p.serviceStartsAt ?? iso(p.serviceDate),
        complement2: p.chefNovaCode,
      },
    ],
  };
}

const INTERVENANT = /^(SAP\d{9}|SIR\d{14})$/;
const INVOICE_NUMBER_MAX = 50;

export function paymentRequestProblems(p: PaymentRequestInput): DossierProblem[] {
  const problems: DossierProblem[] = [];
  const flag = (field: string, code: string) => problems.push({ field, code });

  if (!INTERVENANT.test(p.chefNovaCode)) flag('chefNovaCode', 'INVALID_NOVA');
  if (!p.invoiceNumber) flag('invoiceNumber', 'REQUIRED');
  else if (p.invoiceNumber.length > INVOICE_NUMBER_MAX) flag('invoiceNumber', 'TOO_LONG');
  if (p.invoiceDate > p.today) flag('invoiceDate', 'IN_THE_FUTURE');
  if (p.serviceDate > p.today) flag('serviceDate', 'IN_THE_FUTURE');
  if (p.serviceDate > p.invoiceDate) flag('serviceDate', 'AFTER_INVOICE');
  if (p.totalTtcCents <= 0) flag('totalTtcCents', 'NOT_POSITIVE');
  if (p.totalHtCents > p.totalTtcCents) flag('totalHtCents', 'ABOVE_TOTAL');
  return problems;
}

/* ── Answers ─────────────────────────────────────────────────────────────────── */

export type PaymentFate =
  'in_progress' | 'paid' | 'refused' | 'cancelled' | 'unpaid' | 'unknown';

/**
 * §4.3. URSSAF pays the chef (70) whatever the client's debit does, so `unpaid`
 * (60, 120, 260) never reverses a payment: it raises a debt to watch.
 */
export function paymentFateFromStatus(code: string): PaymentFate {
  switch (code) {
    case '10':
    case '20':
    case '30':
    case '50':
      return 'in_progress';
    case '70':
    case '270':
      return 'paid';
    case '40':
      return 'refused';
    case '110':
    case '111':
    case '112':
      return 'cancelled';
    case '60':
    case '120':
    case '260':
      return 'unpaid';
    default:
      return 'unknown';
  }
}

export type LinkState = 'active' | 'pending' | 'blocked';

/** §4.8: method 020. Only `OK` opens the link; an unknown `KO` keeps waiting. */
export function linkStateFromTransmission(s: { etat: string; code: string }): LinkState {
  if (s.etat === 'OK') return 'active';
  if (s.code === 'PARTICULIER_BLOQUE' || s.code === 'MANDAT_ECHU') return 'blocked';
  return 'pending';
}

/* ── Method 050's answer, one per request ───────────────────────────────────── */

export type TransmissionResult =
  | { kind: 'accepted'; id: string }
  /** The invoice number is already known to URSSAF: method 070 gives its id. */
  | { kind: 'duplicate' }
  | { kind: 'rejected'; codes: string[]; reason: string };

export function transmissionResult(
  item:
    | {
        idDemandePaiement?: string;
        errors?: Array<{ code: string; message?: string; description?: string }>;
      }
    | undefined,
): TransmissionResult {
  if (item?.idDemandePaiement) return { kind: 'accepted', id: item.idDemandePaiement };
  const errors = item?.errors ?? [];
  if (errors.some((e) => e.code === 'ERR_FACTURE_DOUBLON')) return { kind: 'duplicate' };
  return {
    kind: 'rejected',
    codes: errors.map((e) => e.code),
    reason: errors.length
      ? `URSSAF ${errors.map((e) => `${e.code}: ${e.message ?? e.description ?? ''}`).join('; ')}`
      : 'URSSAF gave no answer for this request.',
  };
}

/* ── Method 070: what to do with a request's status ─────────────────────────── */

export interface RequestOutcome {
  /** `null`: nothing to settle yet. */
  settle: 'paid' | 'refused' | null;
  /** The client's debit failed: a debt to follow up, never a reversed payment. */
  unpaid: boolean;
  reason?: string;
}

export function requestOutcome(info: {
  statut?: { code: string; libelle?: string };
  infoRejet?: { code: string; commentaire?: string };
  infoVirement?: { mntVirement: number };
}): RequestOutcome {
  const code = info.statut?.code ?? '';
  switch (paymentFateFromStatus(code)) {
    case 'paid':
      return { settle: 'paid', unpaid: false };
    case 'unpaid':
      // The transfer to the SAS is what settles it, whatever the client's debit did.
      return { settle: info.infoVirement ? 'paid' : null, unpaid: true };
    case 'refused':
    case 'cancelled': {
      const why = info.infoRejet
        ? [info.infoRejet.code, info.infoRejet.commentaire].filter(Boolean).join(' ')
        : (info.statut?.libelle ?? '');
      return { settle: 'refused', unpaid: false, reason: `URSSAF ${code}: ${why}` };
    }
    default:
      return { settle: null, unpaid: false };
  }
}

/**
 * Refusals about the client's own URSSAF account rather than the request: their link
 * closes, so the advance stops being offered until they register again. An admin can
 * reopen it (`POST /admin/urssaf-links/{id}/decision`).
 *
 * ponytail: URSSAF publishes no error catalogue; these two codes are the ones known.
 * Add codes as the sandbox and production show them; the admin override covers a miss.
 */
const LINK_CLOSING_CODES = new Set(['ERR_CMPT_BLOQUE', 'ERR_MANDAT_ECHU']);

export function closesLink(codes: string[]): boolean {
  return codes.some((code) => LINK_CLOSING_CODES.has(code));
}
