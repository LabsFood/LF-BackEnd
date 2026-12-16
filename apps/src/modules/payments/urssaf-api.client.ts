import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

import type { InscriptionBody, PaymentRequestBody } from './domain/urssaf-api.rules';
import { traceRecorder } from './urssaf-trace';

/** What a call to the API looked like, for the test book. Never carries a credential. */
export interface UrssafExchange {
  at: string;
  method: 'GET' | 'POST';
  /** Relative to `URSSAF_API_BASE_URL`. */
  path: string;
  query?: Record<string, string>;
  requestId: string;
  requestBody?: unknown;
  status: number;
  responseBody?: unknown;
  durationMs: number;
}

export interface TransmissionStatus {
  idClient: string;
  nomNaissance?: string;
  nomUsage?: string;
  prenoms?: string;
  statut: { etat: 'OK' | 'KO' | string; code: string; description?: string };
}

export interface TransmittedPaymentRequest {
  idClient?: string;
  idDemandePaiement?: string;
  numFactureTiers?: string;
  statut?: string;
  errors?: Array<{ code: string; message?: string; description?: string }>;
}

export interface SearchedPaymentRequest {
  idDemandePaiement: string;
  demandePaiement?: unknown;
  statut?: { code: string; libelle?: string };
  infoRejet?: { code: string; commentaire?: string };
  infoVirement?: { mntVirement: number; dateVirement?: string };
}

export interface PaymentRequestSearch {
  idDemandePaiements?: string[];
  numFactureTiers?: string[];
  dateDebut?: string;
  dateFin?: string;
}

export interface UrssafApiConfig {
  baseUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  applicationId?: string;
  idTiersFacturation?: string;
}

/** `applicationId` stays optional: URSSAF's archive gives none (see `call`). */
type ResolvedApiConfig = Omit<Required<UrssafApiConfig>, 'applicationId'> &
  Pick<UrssafApiConfig, 'applicationId'>;

/** A failed call. `code` is URSSAF's own (`ERR_CMPT_BLOQUE`…) or one of ours. */
export class UrssafApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly description?: string,
  ) {
    super(message);
    this.name = 'UrssafApiError';
  }

  /** Worth trying again later: the quota, the network, a server error. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

const SCOPE = 'homeplus.tiersprestations';
const LOG_TEXT_MAX = 300;
const TIMEOUT_MS = 15_000;
const MAX_QUOTA_RETRIES = 2;
/** A token is renewed a minute before it runs out. */
const TOKEN_MARGIN_MS = 60_000;

/** URSSAF's error text for the logs: no email, no long run of digits or letters+digits
 * (IBAN, idClient, phone), cut to 300 characters. `undefined` stays out of the line. */
export function scrubForLog(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text
    .replace(/[\w.+%-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\b(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,}\b/g, '[id]')
    .slice(0, LOG_TEXT_MAX);
}

/**
 * The HTTP client of URSSAF's "tiers de prestation" API (OAuth2 client credentials).
 * Knows nothing of our domain: `UrssafGateway` maps our data onto these calls.
 *
 * Logs the call and its status, never a body: bodies hold identities and IBANs.
 * `onExchange` is the one place bodies leave, for the sandbox test book.
 */
@Injectable()
export class UrssafApiClient {
  private readonly logger = new Logger(UrssafApiClient.name);
  private token: { value: string; expiresAt: number } | null = null;

  /** Test book recorder, set by `URSSAF_TRACE_DIR` (never in `live`); receives each final answer. */
  onExchange?: (exchange: UrssafExchange) => void;
  /** Replaced in specs so a 429 does not wait. */
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  constructor(private readonly config: ConfigService) {
    const traceDir = config.get<string>('urssaf.api.traceDir');
    if (traceDir) this.onExchange = traceRecorder(traceDir);
  }

  /** Method 010. */
  registerClient(body: InscriptionBody): Promise<{ idClient: string }> {
    return this.call('POST', '/particulier', { body });
  }

  /** Method 020. */
  transmissionStatus(
    by: { idClient: string } | { adresseMail: string },
  ): Promise<TransmissionStatus> {
    return this.call('GET', '/particulier', { query: by });
  }

  /** Method 050 (10 requests at most per call). */
  transmitPaymentRequests(
    bodies: PaymentRequestBody[],
  ): Promise<TransmittedPaymentRequest[]> {
    return this.call('POST', '/demandePaiement', { body: bodies });
  }

  /** Method 070. */
  searchPaymentRequests(
    search: PaymentRequestSearch,
  ): Promise<{ errors?: unknown[]; infoDemandePaiements?: SearchedPaymentRequest[] }> {
    return this.call('POST', '/demandePaiement/rechercher', { body: search });
  }

  private settings(): ResolvedApiConfig {
    const api = this.config.get<UrssafApiConfig>('urssaf.api') ?? {};
    const {
      baseUrl,
      tokenUrl,
      clientId,
      clientSecret,
      applicationId,
      idTiersFacturation,
    } = api;
    if (!baseUrl || !tokenUrl || !clientId || !clientSecret) {
      throw new UrssafApiError(
        0,
        'URSSAF_NOT_CONFIGURED',
        'The URSSAF API credentials are not set on this server.',
      );
    }
    return {
      baseUrl,
      tokenUrl,
      clientId,
      clientSecret,
      applicationId: applicationId?.trim() || undefined,
      idTiersFacturation: idTiersFacturation ?? '',
    };
  }

  private async accessToken(api: ResolvedApiConfig): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - TOKEN_MARGIN_MS) {
      return this.token.value;
    }
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      scope: SCOPE,
      client_id: api.clientId,
      client_secret: api.clientSecret,
    });
    let response: Response;
    try {
      response = await fetch(api.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn({
        event: 'urssaf.token_unreachable',
        error: (error as Error).name,
      });
      throw new UrssafApiError(0, 'URSSAF_UNREACHABLE', 'URSSAF cannot be reached.');
    }
    const data = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!response.ok || !data.access_token) {
      this.logger.warn({ event: 'urssaf.token_refused', status: response.status });
      throw new UrssafApiError(
        response.status,
        'URSSAF_AUTH_FAILED',
        'URSSAF refused our credentials.',
      );
    }
    this.token = {
      value: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 300) * 1000,
    };
    return this.token.value;
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { query?: Record<string, string>; body?: unknown } = {},
  ): Promise<T> {
    const api = this.settings();
    const query = options.query
      ? `?${new URLSearchParams(options.query).toString()}`
      : '';
    const requestId = randomUUID();
    const started = Date.now();
    let renewed = false;
    let quotaRetries = 0;

    for (;;) {
      const token = await this.accessToken(api);
      let response: Response;
      try {
        response = await fetch(`${api.baseUrl}${path}${query}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            // The bac-à-sable answers 500 ERREUR_TECHNIQUE when this header is sent
            // (16/12/2026): only sent when URSSAF gives us a value.
            ...(api.applicationId ? { 'recouv.application.id': api.applicationId } : {}),
            'x-request-id': requestId,
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        this.logger.warn({
          event: 'urssaf.unreachable',
          method,
          path,
          requestId,
          error: (error as Error).name,
        });
        throw new UrssafApiError(0, 'URSSAF_UNREACHABLE', 'URSSAF cannot be reached.');
      }

      if (response.status === 401 && !renewed) {
        renewed = true;
        this.token = null;
        continue;
      }
      if (response.status === 429 && quotaRetries < MAX_QUOTA_RETRIES) {
        quotaRetries += 1;
        const wait = Number(response.headers.get('retry-after'));
        await this.sleep(
          (Number.isFinite(wait) && wait > 0 ? wait : quotaRetries) * 1000,
        );
        continue;
      }

      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }
      const durationMs = Date.now() - started;
      this.onExchange?.({
        at: new Date(started).toISOString(),
        method,
        path,
        ...(options.query ? { query: options.query } : {}),
        requestId,
        ...(options.body === undefined ? {} : { requestBody: options.body }),
        status: response.status,
        ...(parsed === undefined ? {} : { responseBody: parsed }),
        durationMs,
      });
      this.logger.log({
        event: 'urssaf.call',
        method,
        path,
        status: response.status,
        requestId,
        durationMs,
      });

      if (response.ok) return parsed as T;
      throw this.errorFrom(response.status, parsed);
    }
  }

  private errorFrom(status: number, body: unknown): UrssafApiError {
    const first = (Array.isArray(body) ? body[0] : body) as
      { code?: string; message?: string; description?: string } | undefined;
    const code = first?.code ?? `HTTP_${status}`;
    // URSSAF's own words are the only clue on a 500 `ERREUR_TECHNIQUE`: logged, scrubbed
    // of anything that could be an address, an IBAN or an identifier.
    this.logger.warn({
      event: 'urssaf.call_failed',
      status,
      code,
      message: scrubForLog(first?.message),
      description: scrubForLog(first?.description),
    });
    return new UrssafApiError(
      status,
      code,
      first?.message ?? first?.description ?? `URSSAF answered ${status}.`,
      first?.description,
    );
  }
}
