/**
 * The URSSAF bac-à-sable test book scenario, with fictitious data and no database:
 * 010 register a client → 020 its status → 050 a payment request → 070 its status.
 * Each exchange is written to the trace dir (one JSON file per call), then poured
 * into the cahier template (docs/payments/urssaf-cahier-de-tests-sandbox.md), written
 * as `cahier-de-tests-sandbox.md` beside the traces.
 *
 *   npm run urssaf:sandbox -- --email you+sbx1@labsfood.fr   # whole scenario, new client
 *   npm run urssaf:sandbox -- --id-client <id>                # 020 → 070, client already registered
 *   npm run urssaf:sandbox -- --render <dir>                  # fill the cahier from traces the
 *                                                             # API wrote (URSSAF_TRACE_DIR)
 *
 * Reads apps/.env: URSSAF_GATEWAY=sandbox, the URSSAF_* credentials,
 * SAP_DECLARATION_NUMBER. Refuses any other gateway mode.
 */
import 'dotenv/config';

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import { parisToday, ymd } from '../src/common/paris-time';
import { configLoader } from '../src/config/config.loader';
import {
  inscriptionProblems,
  paymentRequestProblems,
  toInscriptionBody,
  toPaymentRequestBody,
} from '../src/modules/payments/domain/urssaf-api.rules';
import type { UrssafDossier } from '../src/modules/payments/domain/urssaf-dossier.rules';
import { htOf, SERVICE_VAT_RATE_BPS } from '../src/modules/payments/payouts/net-price';
import { sasIdentity } from '../src/modules/payments/sas-identity';
import {
  UrssafApiClient,
  UrssafApiError,
  type UrssafExchange,
} from '../src/modules/payments/urssaf-api.client';
import { fillCahier, traceRecorder } from '../src/modules/payments/urssaf-trace';

const run = new Date();
const stamp = run.toISOString().replace(/[-:]/g, '').slice(0, 13); // 20261208T1015

const TEMPLATE = join(__dirname, '../../docs/payments/urssaf-cahier-de-tests-sandbox.md');

/**
 * A fictitious client, as URSSAF asks. Only the email is real (`--email`): URSSAF
 * sends it the account activation that ends the test. A new address per run (for
 * example `you+sbx2@…`) keeps 010 from meeting an already registered client.
 */
const DOSSIER: UrssafDossier = {
  civility: 'F',
  birthName: 'Testeur',
  firstNames: 'Camille',
  birthDate: '1985-06-15',
  birthCountryCode: '99100',
  birthDepartmentCode: '092',
  birthCommuneCode: '92050',
  birthCommuneName: 'Nanterre',
  mobilePhone: '0612345678',
  email: '',
  address: {
    line1: '10 avenue de la Republique',
    postalCode: '92000',
    city: 'Nanterre',
    countryCode: '99100',
  },
  iban: 'FR7630006000011234567890189',
  bic: 'AGRIFRPPXXX',
  accountHolder: 'Camille Testeur',
};
const COMMUNE = { code: '92050', label: 'Nanterre' };
const AMOUNT_TTC_CENTS = 18000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** One step: its answer, or `undefined` once the failure is printed (the trace stays). */
async function step<T>(label: string, call: () => Promise<T>): Promise<T | undefined> {
  try {
    const answer = await call();
    console.log(`✓ ${label}`);
    return answer;
  } catch (error) {
    if (!(error instanceof UrssafApiError)) throw error;
    console.log(`✗ ${label}: ${error.status} ${error.code} ${error.message}`);
    return undefined;
  }
}

/** Fills the cahier template from every trace of `dir`, written beside them. */
function render(dir: string): string {
  const exchanges = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as UrssafExchange);
  const template = readFileSync(TEMPLATE, 'utf8');
  const file = join(dir, 'cahier-de-tests-sandbox.md');
  writeFileSync(file, fillCahier(template, exchanges));
  console.log(`\n${exchanges.length} échanges versés dans ${file}`);
  return file;
}

async function main() {
  if (process.env.URSSAF_GATEWAY !== 'sandbox') {
    throw new Error(
      'Set URSSAF_GATEWAY=sandbox: this scenario only runs on the bac-à-sable.',
    );
  }
  const config = new ConfigService(configLoader());
  const email = arg('email');
  if (!arg('id-client') && !email) {
    throw new Error(
      'Give --email: URSSAF sends the activation to it, so it must be a real inbox you read.',
    );
  }
  const out = arg('out') ?? join(process.env.URSSAF_TRACE_DIR ?? 'urssaf-traces', stamp);
  const client = new UrssafApiClient(config);
  client.onExchange = traceRecorder(out);

  let idClient = arg('id-client');
  if (!idClient) {
    const dossier = { ...DOSSIER, email: email ?? '' };
    const problems = inscriptionProblems(dossier, COMMUNE);
    if (problems.length) throw new Error(`Fixture refused: ${JSON.stringify(problems)}`);
    const { body } = toInscriptionBody(dossier, COMMUNE);
    idClient = (await step('010 inscription', () => client.registerClient(body)))
      ?.idClient;
  }

  if (idClient) {
    const id = idClient;
    await step('020 statut de l’inscription', () =>
      client.transmissionStatus({ idClient: id }),
    );

    const today = ymd(parisToday(run));
    const input = {
      idClient: id,
      clientBirthDate: DOSSIER.birthDate,
      invoiceNumber: `LF-SBX-${stamp}`,
      invoiceDate: today,
      serviceDate: ymd(parisToday(new Date(run.getTime() - 86_400_000))),
      chefNovaCode: sasIdentity().sapDeclarationNumber ?? '',
      totalTtcCents: AMOUNT_TTC_CENTS,
      totalHtCents: htOf(AMOUNT_TTC_CENTS, SERVICE_VAT_RATE_BPS),
      today,
    };
    const problems = paymentRequestProblems(input);
    if (problems.length) throw new Error(`Request refused: ${JSON.stringify(problems)}`);
    const idTiers = config.get<string>('urssaf.api.idTiersFacturation') ?? '';
    const sent = await step('050 demande de paiement', () =>
      client.transmitPaymentRequests([toPaymentRequestBody(input, idTiers)]),
    );

    const idDemande = sent?.[0]?.idDemandePaiement;
    await step('070 statut de la demande', () =>
      client.searchPaymentRequests(
        idDemande
          ? { idDemandePaiements: [idDemande] }
          : { numFactureTiers: [input.invoiceNumber] },
      ),
    );
  }

  mkdirSync(out, { recursive: true });
  render(out);
}

const toRender = arg('render');
(toRender ? Promise.resolve(render(toRender)) : main()).catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
