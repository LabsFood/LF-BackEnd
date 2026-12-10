import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';

import { Commune, matchCommune, outsideFranceByPostcode } from '../common/commune.rules';
import { CatalogCommune, CommunesCatalogService } from './communes-catalog.service';

/** Official address base (Géoplateforme geocoder, the BAN's successor), public, no key. */
const GEOCODER = 'data.geopf.fr';
const GEOCODER_API = `https://${GEOCODER}/geocodage`;
/**
 * Below this a match is a stranger's street, not a typo: 0.32 is a lieu-dit,
 * 0.38 a flat with its building, 0.42 « bld » for « boulevard »; gibberish has no
 * match at all. Deliberately loose: a real address refused costs a booking, a
 * doubtful one accepted costs a phone call. Raise it if fake streets slip through.
 */
const MIN_STREET_SCORE = 0.3;
const TIMEOUT_MS = 5000;
/** Answers worth a second try: the upstream is overloaded, not refusing. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);

/** How the geocoder failed, as the response and the log line say it. */
type GeoFailure = 'timeout' | 'unreachable' | 'http-error' | 'invalid-response';

const FAILED: Record<GeoFailure, string> = {
  timeout: `did not answer within ${TIMEOUT_MS / 1000} s, twice`,
  unreachable: 'could not be reached',
  'http-error': 'answered with an error',
  'invalid-response': 'sent an answer that could not be read',
};

/** `AbortSignal.timeout` rejects with a `TimeoutError`, while connecting or reading. */
const isTimeout = (error: unknown): boolean =>
  (error as { name?: unknown } | null)?.name === 'TimeoutError';

/** `fetch failed (ENOTFOUND)`: the message, and the socket's code when there is one. */
const detailOf = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === 'string' ? `${message} (${code})` : message;
};

/**
 * One more try when the geocoder does not answer, or answers that it is
 * overloaded: public services' slow moments last seconds. Each try has its own
 * timeout; an answer that is not an overload is returned as is.
 */
async function fetchOnceMore(url: string): Promise<Response> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!RETRY_STATUSES.has(response.status)) return response;
  } catch {
    // Timed out or unreachable: the second try decides.
  }
  return fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** A catalogue row in the shape the commune rules read. */
const toCommune = (c: CatalogCommune): Commune => ({
  nom: c.name,
  code: c.insee,
  codeDepartement: c.department,
  codeRegion: c.region,
  ...(c.country && { country: c.country }),
});

/**
 * Checks addresses and towns against the official bases.
 *
 * Towns and postcodes are read from the in-memory copy of the commune base
 * (`CommunesCatalogService`: shipped with the release, refreshed every Monday from
 * geo.api.gouv.fr), never live: a slow geo.api.gouv.fr refused candidatures on
 * 10/12. Only the street (`checkStreet`) asks the Géoplateforme geocoder live; it
 * fails closed — 504 if too slow, 502 otherwise, `GEO_UNAVAILABLE` with `upstream`
 * and `reason` — so a failure of the geocoder never reads as one of ours.
 */
@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);

  constructor(private readonly catalog: CommunesCatalogService) {}

  /**
   * Refuses a town the postcode does not serve (`ADDRESS_CITY_MISMATCH`, naming
   * those it does): `93100` + `Marseille`. `field` names the town in the message.
   * Nothing to check while either half of the address is missing. Returns the
   * commune found, with its INSEE code and region.
   */
  async assertCommune(
    postcode: string | null | undefined,
    city: string | null | undefined,
    field: string,
  ): Promise<Commune | undefined> {
    const code = postcode?.trim();
    if (!code || !city?.trim()) return;
    const communes = await this.communesByPostcode(code);
    const commune = matchCommune(city, communes);
    if (!commune) {
      throw new UnprocessableEntityException({
        code: 'ADDRESS_CITY_MISMATCH',
        message: `${field} is not a commune of postcode ${code}.`,
        communes: communes.map((c) => c.nom),
      });
    }
    return commune;
  }

  /**
   * Whether the official base can place a street in its postcode. Never blocks
   * (2026-11-19): a street it has no trace of (« 5 avenue des Fées Magiques » in
   * 75001) is logged as a warning, the address is kept as typed. Tolerant by design
   * (see `MIN_STREET_SCORE`). Nothing to check while either half is missing.
   */
  async checkStreet(
    line: string | null | undefined,
    postcode: string | null | undefined,
    field: string,
  ): Promise<boolean> {
    const street = line?.trim();
    const code = postcode?.trim();
    if (!street || !code) return true;
    // The French address base has no street of Monaco: nothing to compare with.
    if (outsideFranceByPostcode(code).length > 0) return true;
    const score = await this.bestStreetScore(street, code);
    const found = score !== null && score >= MIN_STREET_SCORE;
    // Never the street or the postcode: they belong to someone's address.
    if (!found) this.logger.warn({ event: 'geo.street_not_found', field, score });
    return found;
  }

  /** The score of the best match of a street within a postcode; null when none. */
  async bestStreetScore(line: string, postcode: string): Promise<number | null> {
    const started = Date.now();
    const query = new URLSearchParams({ q: line, postcode, limit: '1' });
    let response: Response;
    try {
      response = await fetchOnceMore(`${GEOCODER_API}/search?${query}`);
    } catch (error) {
      throw this.failure(
        'street',
        isTimeout(error) ? 'timeout' : 'unreachable',
        started,
        {
          detail: detailOf(error),
        },
      );
    }
    const upstreamStatus = response.status;
    if (!response.ok)
      throw this.failure('street', 'http-error', started, { upstreamStatus });

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw this.failure(
        'street',
        isTimeout(error) ? 'timeout' : 'invalid-response',
        started,
        { upstreamStatus, detail: detailOf(error) },
      );
    }
    const features = (body as { features?: unknown } | null)?.features;
    if (!Array.isArray(features)) {
      throw this.failure('street', 'invalid-response', started, { upstreamStatus });
    }
    const scores = features
      .map((f: { properties?: { score?: unknown } } | null) => f?.properties?.score)
      .filter((score): score is number => typeof score === 'number');
    return scores.length ? Math.max(...scores) : null;
  }

  /**
   * The communes a postcode serves; none for a postcode that does not exist. From
   * the in-memory copy, Monaco (98000) included.
   */
  communesByPostcode(postcode: string): Promise<Commune[]> {
    const outside = outsideFranceByPostcode(postcode);
    if (outside.length > 0) return Promise.resolve(outside);
    return Promise.resolve(this.catalog.byPostcode(postcode).map(toCommune));
  }

  /**
   * Every commune of a region, from the in-memory copy. Monaco comes with
   * Provence-Alpes-Côte d'Azur.
   */
  communesByRegion(regionCode: string): Promise<Commune[]> {
    return Promise.resolve(this.catalog.byRegion(regionCode).map(toCommune));
  }

  /**
   * Logs the failure, then the exception to throw. The log line names the lookup kind,
   * never its value: a postcode belongs to someone's address.
   */
  private failure(
    lookup: 'street',
    reason: GeoFailure,
    started: number,
    extra: { upstreamStatus?: number; detail?: string },
  ) {
    const upstream = GEOCODER;
    const base = 'address base';
    this.logger.error({
      event: 'geo.lookup_failed',
      upstream,
      lookup,
      reason,
      ...extra,
      durationMs: Date.now() - started,
    });
    const body = {
      code: 'GEO_UNAVAILABLE',
      message: `${upstream}, the official ${base}, ${FAILED[reason]}: the address could not be checked and nothing was saved. Try again in a moment.`,
      upstream,
      reason,
      ...(extra.upstreamStatus !== undefined && { upstreamStatus: extra.upstreamStatus }),
    };
    return reason === 'timeout'
      ? new GatewayTimeoutException(body)
      : new BadGatewayException(body);
  }
}
