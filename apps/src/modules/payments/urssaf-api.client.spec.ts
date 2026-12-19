import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { scrubForLog, UrssafApiClient, UrssafApiError } from './urssaf-api.client';
import type { UrssafCallJournal } from './urssaf-call-journal';

const API = {
  baseUrl: 'https://api.example.test/atp/v1/tiersPrestations',
  tokenUrl: 'https://auth.example.test/token',
  clientId: 'the-client-id',
  clientSecret: 'the-client-secret',
  applicationId: 'the-app-id',
  idTiersFacturation: 'labsfood.fr',
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const token = (value = 'tok-1', expiresIn = 3600) =>
  json(200, { access_token: value, expires_in: expiresIn });

function setup(responses: Response[]) {
  const fetchMock = jest.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
  const journal = { record: jest.fn().mockResolvedValue(undefined) };
  const client = new UrssafApiClient(
    {
      get: (key: string) => (key === 'urssaf.api' ? API : undefined),
    } as unknown as ConfigService,
    journal as unknown as UrssafCallJournal,
  );
  client.sleep = () => Promise.resolve();
  const exchanges: unknown[] = [];
  client.onExchange = (e) => exchanges.push(e);
  return { client, fetchMock, exchanges, journal };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
});
afterEach(() => jest.restoreAllMocks());

describe('UrssafApiClient', () => {
  it('asks for a token with the client credentials and reuses it', async () => {
    const { client, fetchMock } = setup([
      token(),
      json(200, { idClient: 'c1' }),
      json(200, { idClient: 'c2' }),
    ]);
    await client.registerClient({} as never);
    await client.registerClient({} as never);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(tokenUrl).toBe(API.tokenUrl);
    const form = new URLSearchParams(tokenInit.body as string);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toBe('homeplus.tiersprestations');
    expect(form.get('client_id')).toBe(API.clientId);
    expect(form.get('client_secret')).toBe(API.clientSecret);

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${API.baseUrl}/particulier`);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok-1');
    expect(headers['recouv.application.id']).toBe(API.applicationId);
    expect(headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('renews an expired token before the call', async () => {
    const { client, fetchMock } = setup([
      token('tok-1', 30),
      json(200, { idClient: 'c1' }),
      token('tok-2'),
      json(200, { idClient: 'c2' }),
    ]);
    await client.registerClient({} as never);
    await client.registerClient({} as never);
    const init = fetchMock.mock.calls[3]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-2');
  });

  it('gets a new token and retries once after a 401', async () => {
    const { client, fetchMock } = setup([
      token('tok-1'),
      json(401, { code: 'UNAUTHORIZED', message: 'expired' }),
      token('tok-2'),
      json(200, { idClient: 'c1' }),
    ]);
    await expect(client.registerClient({} as never)).resolves.toEqual({ idClient: 'c1' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('waits and retries when the quota answers 429', async () => {
    const { client, fetchMock } = setup([
      token(),
      json(429, { code: 'TOO_MANY' }, { 'retry-after': '2' }),
      json(200, { idClient: 'c1' }),
    ]);
    const sleep = jest.fn(() => Promise.resolve());
    client.sleep = sleep;
    await client.registerClient({} as never);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after two 429 retries', async () => {
    const { client } = setup([token(), json(429, {}), json(429, {}), json(429, {})]);
    await expect(client.registerClient({} as never)).rejects.toMatchObject({
      status: 429,
      retryable: true,
    });
  });

  it('turns a business error into a typed error that is not retryable', async () => {
    const { client } = setup([
      token(),
      json(400, {
        code: 'ERR_CMPT_BLOQUE',
        message: 'Compte bloqué',
        description: 'Le compte du particulier est bloqué',
      }),
    ]);
    const error = await client.registerClient({} as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UrssafApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'ERR_CMPT_BLOQUE',
      retryable: false,
      message: 'Compte bloqué',
    });
  });

  it('does not repeat a POST after a server error: a request may have gone through', async () => {
    const { client, fetchMock } = setup([
      token(),
      json(500, { code: 'ERREUR_TECHNIQUE' }),
    ]);
    await expect(client.transmitPaymentRequests([])).rejects.toMatchObject({
      status: 500,
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports a network failure as a retryable error', async () => {
    const { client, fetchMock } = setup([token()]);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client.registerClient({} as never)).rejects.toMatchObject({
      status: 0,
      code: 'URSSAF_UNREACHABLE',
      retryable: true,
    });
  });

  it('reads the transmission status by client id', async () => {
    const { client, fetchMock } = setup([
      token(),
      json(200, {
        idClient: 'c1',
        statut: { etat: 'OK', code: 'APPAREILLAGE_VALIDE', description: 'ok' },
      }),
    ]);
    const status = await client.transmissionStatus({ idClient: 'c1' });
    expect(status.statut.etat).toBe('OK');
    expect(fetchMock.mock.calls[1]![0]).toBe(`${API.baseUrl}/particulier?idClient=c1`);
  });

  it('searches payment requests by invoice number', async () => {
    const { client, fetchMock } = setup([
      token(),
      json(200, { infoDemandePaiements: [] }),
    ]);
    await client.searchPaymentRequests({ numFactureTiers: ['F1'] });
    const init = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(fetchMock.mock.calls[1]![0]).toBe(`${API.baseUrl}/demandePaiement/rechercher`);
    expect(JSON.parse(init.body as string)).toEqual({ numFactureTiers: ['F1'] });
  });

  it('reads ERR_RECHERCHE_VIDE as an empty search, not a failure', async () => {
    const { client } = setup([
      token(),
      json(400, [
        {
          code: 'ERR_RECHERCHE_VIDE',
          message: 'Recherche vide',
          description:
            'Aucune demande de paiement ne correspond aux critères de recherche',
        },
      ]),
    ]);
    await expect(
      client.searchPaymentRequests({ numFactureTiers: ['F1'] }),
    ).resolves.toEqual({ infoDemandePaiements: [] });
  });

  it('still throws any other search error', async () => {
    const { client } = setup([
      token(),
      json(400, [{ code: 'ERR_AUTRE', message: 'Autre' }]),
    ]);
    await expect(
      client.searchPaymentRequests({ numFactureTiers: ['F1'] }),
    ).rejects.toMatchObject({ code: 'ERR_AUTRE' });
  });

  it('hands each exchange to the recorder without the token or the secret', async () => {
    const { client, exchanges } = setup([
      token('tok-secret'),
      json(200, { idClient: 'c1' }),
    ]);
    await client.registerClient({ nomNaissance: 'Marchand' } as never);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({
      method: 'POST',
      path: '/particulier',
      status: 200,
      requestBody: { nomNaissance: 'Marchand' },
      responseBody: { idClient: 'c1' },
    });
    const text = JSON.stringify(exchanges);
    expect(text).not.toContain('tok-secret');
    expect(text).not.toContain(API.clientSecret);
  });

  it('journals each call, without its body, with who it was about', async () => {
    const { client, journal, fetchMock } = setup([
      token(),
      json(200, { idClient: 'c1' }),
    ]);
    await client.registerClient({ nomNaissance: 'Marchand' } as never, { userId: 'u1' });

    const sentId = (fetchMock.mock.calls[1] as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(journal.record).toHaveBeenCalledWith({
      at: expect.any(Date),
      operation: '010',
      method: 'POST',
      path: '/particulier',
      httpStatus: 200,
      errorCode: undefined,
      errorMessage: undefined,
      durationMs: expect.any(Number),
      attempts: 1,
      urssafRequestId: sentId['x-request-id'],
      subject: { userId: 'u1' },
    });
    expect(JSON.stringify(journal.record.mock.calls)).not.toContain('Marchand');
  });

  it('journals a refusal with its scrubbed message and the attempts behind it', async () => {
    const { client, journal } = setup([
      token(),
      json(401, {}),
      token('tok-2'),
      json(429, {}, { 'retry-after': '1' }),
      json(400, { code: 'ERR_CMPT_BLOQUE', message: 'Compte 11000000000104 bloqué' }),
    ]);
    await expect(
      client.transmitPaymentRequests([], { paymentIds: ['p1'] }),
    ).rejects.toMatchObject({ code: 'ERR_CMPT_BLOQUE' });
    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: '050',
        httpStatus: 400,
        errorCode: 'ERR_CMPT_BLOQUE',
        errorMessage: 'Compte [id] bloqué',
        attempts: 3,
        subject: { paymentIds: ['p1'] },
      }),
    );
  });

  it('journals a call URSSAF could not be reached for', async () => {
    const { client, journal, fetchMock } = setup([token()]);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client.transmissionStatus({ idClient: 'c1' })).rejects.toMatchObject({
      code: 'URSSAF_UNREACHABLE',
    });
    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: '020',
        httpStatus: 0,
        errorCode: 'URSSAF_UNREACHABLE',
      }),
    );
  });

  it('refuses to start a call when the API variables are missing', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(jest.fn());
    const client = new UrssafApiClient({ get: () => ({}) } as unknown as ConfigService);
    await expect(client.registerClient({} as never)).rejects.toMatchObject({
      code: 'URSSAF_NOT_CONFIGURED',
    });
  });
});

describe('scrubForLog', () => {
  it('keeps the words, drops addresses and identifiers', () => {
    expect(
      scrubForLog(
        'Client 11000000000104 inconnu (jeanne+x@exemple.fr, FR7630006000011234567890189)',
      ),
    ).toBe('Client [id] inconnu ([email], [id])');
    expect(scrubForLog('Erreur technique')).toBe('Erreur technique');
    expect(scrubForLog(undefined)).toBeUndefined();
    expect(scrubForLog('x'.repeat(400))).toHaveLength(300);
  });

  it("logs URSSAF's message with the failed call", async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { client } = setup([
      token(),
      json(500, { code: 'ERREUR_TECHNIQUE', message: 'Format de date invalide' }),
    ]);
    await expect(client.registerClient({} as never)).rejects.toBeInstanceOf(
      UrssafApiError,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'urssaf.call_failed',
        code: 'ERREUR_TECHNIQUE',
        message: 'Format de date invalide',
      }),
    );
  });
});

describe('recouv.application.id', () => {
  it('is left out when no application id is set', async () => {
    const fetchMock = jest.fn();
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json(200, { idClient: 'c1' }));
    jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
    const client = new UrssafApiClient(
      {
        get: (key: string) =>
          key === 'urssaf.api' ? { ...API, applicationId: '' } : undefined,
      } as unknown as ConfigService,
      { record: jest.fn().mockResolvedValue(undefined) } as unknown as UrssafCallJournal,
    );
    await client.registerClient({} as never);
    const headers = (fetchMock.mock.calls[1] as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(headers).not.toHaveProperty('recouv.application.id');
  });
});
