import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { COMMUNES_OUTSIDE_FRANCE, communeKey } from '../common/commune.rules';
import { type LatLon } from '../common/distance';
import { RedisService } from '../redis/redis.service';

/**
 * Every current French commune, in memory, so that a list or a search never
 * waits on geo.api.gouv.fr (2026-12-01: a candidate from Mougins found nothing
 * when the browser's own call to the official base failed).
 *
 * Two sources, the same data (INSEE COG + La Poste postcodes, by Etalab):
 * - at boot, the copy shipped with `@etalab/decoupage-administratif`, so the list
 *   is there even when the official base is down;
 * - once a week, geo.api.gouv.fr, so a merger or a renamed commune shows up
 *   without a release. Weekly, not daily: communes change once or twice a year,
 *   and the call weighs a few MB. A refresh that fails, or looks truncated, keeps
 *   the current list, and is tried again the next morning.
 *
 * The refreshed list is kept in Redis (MajorD, 29/12): a restart, a deploy or a second
 * replica starts from it, without asking geo.api.gouv.fr. Without Redis, the shipped
 * copy answers until the next refresh.
 */

export interface CatalogCommune {
  name: string;
  insee: string;
  department: string;
  region: string;
  postcodes: string[];
  population: number;
  /** ISO 3166-1 alpha-2; absent means France. `MC` for Monaco. */
  country?: string;
  /** Where a radius is measured from and to; absent for the rare commune without one. */
  centre?: LatLon;
}

interface Indexed extends CatalogCommune {
  key: string;
}

const UPSTREAM_URL =
  'https://geo.api.gouv.fr/communes?fields=nom,code,codeDepartement,codeRegion,codesPostaux,population,centre';
const TIMEOUT_MS = 30_000;
const SAVED_KEY = 'lf:v1:communes';
/** Long past a week: an official base down for months still leaves the last list. */
const SAVED_TTL_SECONDS = 180 * 24 * 3600;
/** A little under a week, so that the job of the seventh morning finds it due. */
const DUE_AFTER_MS = 6.5 * 24 * 3600 * 1000;
const zip = promisify(gzip);
const unzip = promisify(gunzip);
/** About 34 900 communes today: far fewer means a truncated answer, not a reform. */
const MIN_COMMUNES = 30_000;

/** The shipped copy, shaped as the package publishes it. */
interface PackagedCommune {
  code: string;
  nom: string;
  type: string;
  departement?: string;
  region?: string;
  codesPostaux?: string[];
  population?: number;
}

/** The upstream answer, shaped as geo.api.gouv.fr returns it. */
interface UpstreamCommune {
  code: string;
  nom: string;
  codeDepartement?: string;
  codeRegion?: string;
  codesPostaux?: string[];
  population?: number;
  /** GeoJSON point: longitude first. */
  centre?: { coordinates?: unknown };
}

/**
 * Places served outside France (Monaco), added to whichever list is current: the
 * weekly refresh replaces the French communes, never these.
 */
const OUTSIDE_FRANCE: CatalogCommune[] = COMMUNES_OUTSIDE_FRANCE.map((c) => ({
  name: c.nom,
  insee: c.code,
  department: c.codeDepartement,
  region: c.codeRegion,
  postcodes: [...c.codesPostaux],
  population: c.population,
  country: c.country,
  centre: c.centre,
}));

const index = (rows: CatalogCommune[]): Indexed[] =>
  [
    ...rows.filter((c) => !OUTSIDE_FRANCE.some((o) => o.insee === c.insee)),
    ...OUTSIDE_FRANCE,
  ]
    .map((c) => ({ ...c, key: communeKey(c.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

export function fromPackage(rows: readonly PackagedCommune[]): CatalogCommune[] {
  return rows
    .filter((c) => c.type === 'commune-actuelle' && c.departement && c.region)
    .map((c) => ({
      name: c.nom,
      insee: c.code,
      department: c.departement!,
      region: c.region!,
      postcodes: c.codesPostaux ?? [],
      population: c.population ?? 0,
      centre: centreShipped(c.code),
    }));
}

/** The centres shipped with the release, by INSEE code (`scripts/communes-centres.mjs`). */
let shippedCentres: Record<string, LatLon> | null = null;
function centreShipped(insee: string): LatLon | undefined {
  shippedCentres ??= JSON.parse(
    readFileSync(join(__dirname, '../assets/communes-centres.json'), 'utf8'),
  ) as Record<string, LatLon>;
  return shippedCentres[insee];
}

/** `{ type: 'Point', coordinates: [lon, lat] }` as latitude first, or nothing. */
function centreOf(point: UpstreamCommune['centre']): LatLon | undefined {
  const [lon, lat] = Array.isArray(point?.coordinates) ? point.coordinates : [];
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lat, lon] : undefined;
}

export function fromUpstream(body: unknown): CatalogCommune[] | null {
  if (!Array.isArray(body)) return null;
  const rows: CatalogCommune[] = [];
  for (const c of body as Partial<UpstreamCommune>[]) {
    if (typeof c?.nom !== 'string' || typeof c.code !== 'string') return null;
    // A collectivity without a region (Saint-Barthélemy…) has nothing to offer here.
    if (typeof c.codeDepartement !== 'string' || typeof c.codeRegion !== 'string')
      continue;
    rows.push({
      name: c.nom,
      insee: c.code,
      department: c.codeDepartement,
      region: c.codeRegion,
      postcodes: Array.isArray(c.codesPostaux) ? c.codesPostaux : [],
      population: typeof c.population === 'number' ? c.population : 0,
      centre: centreOf(c.centre) ?? centreShipped(c.code),
    });
  }
  return rows;
}

function loadPackaged(): CatalogCommune[] {
  const path = require.resolve('@etalab/decoupage-administratif/data/communes.json');
  return fromPackage(JSON.parse(readFileSync(path, 'utf8')) as PackagedCommune[]);
}

let departmentNames: Map<string, string> | null = null;

/**
 * « Seine-et-Marne » for `77`, from the same shipped base; `null` for a code it
 * does not hold (Monaco). Two communes of one name are told apart by it.
 */
export function departmentName(code: string): string | null {
  if (!departmentNames) {
    const path =
      require.resolve('@etalab/decoupage-administratif/data/departements.json');
    const rows = JSON.parse(readFileSync(path, 'utf8')) as {
      code: string;
      nom: string;
    }[];
    departmentNames = new Map(rows.map((d) => [d.code, d.nom]));
  }
  return departmentNames.get(code) ?? null;
}

@Injectable()
export class CommunesCatalogService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CommunesCatalogService.name);
  private rows: Indexed[] | null = null;
  /** The same rows by INSEE code and by name, built once per list. */
  private lookups: {
    of: Indexed[];
    byInsee: Map<string, Indexed>;
    byKey: Map<string, Indexed[]>;
  } | null = null;
  private source: 'package' | 'upstream' = 'package';
  /** When the current list was read from the official base; 0 for the shipped copy. */
  private fetchedAt = 0;

  constructor(@Optional() private readonly redis?: RedisService) {}

  /** Never holds the start: the shipped copy answers meanwhile. */
  onApplicationBootstrap(): void {
    if (this.redis?.configured) void this.restore({ attempts: 5 });
  }

  /** For tests: start from a known list instead of the shipped copy. */
  static withRows(rows: CatalogCommune[]): CommunesCatalogService {
    const catalog = new CommunesCatalogService();
    catalog.rows = index(rows);
    return catalog;
  }

  /** Read on first use: the copy is a few MB of JSON, not worth a slower boot. */
  private all(): Indexed[] {
    if (!this.rows) this.rows = index(loadPackaged());
    return this.rows;
  }

  private lookup() {
    const rows = this.all();
    if (this.lookups?.of !== rows) {
      const byKey = new Map<string, Indexed[]>();
      for (const c of rows) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
      this.lookups = { of: rows, byInsee: new Map(rows.map((c) => [c.insee, c])), byKey };
    }
    return this.lookups;
  }

  /** A commune by its INSEE code. */
  byInsee(insee: string): CatalogCommune | undefined {
    const found = this.lookup().byInsee.get(insee);
    return found && strip(found);
  }

  /** Every commune of exactly this name (accents, case and hyphens aside). */
  named(name: string): CatalogCommune[] {
    return (this.lookup().byKey.get(communeKey(name)) ?? []).map(strip);
  }

  /**
   * The communes a free text designates, for a search box: a postcode, a full name,
   * or its first whole words (« aix » → Aix-en-Provence, « la seyne » → La
   * Seyne-sur-Mer). Never part of a word: the same box searches dishes. The most
   * populated first, `limit` at most.
   */
  designated(text: string, limit = 30): CatalogCommune[] {
    const q = communeKey(text);
    if (/^\d{5}$/.test(q)) return this.byPostcode(q);
    if (q.length < 3) return [];
    return this.all()
      .filter((c) => c.key === q || c.key.startsWith(`${q} `))
      .sort((a, b) => b.population - a.population)
      .slice(0, limit)
      .map(strip);
  }

  /** Every commune of a region, alphabetically. */
  byRegion(regionCode: string): CatalogCommune[] {
    return this.all()
      .filter((c) => c.region === regionCode)
      .map(strip);
  }

  /** The communes a postcode serves, alphabetically; none for an unknown postcode. */
  byPostcode(postcode: string): CatalogCommune[] {
    return this.all()
      .filter((c) => c.postcodes.includes(postcode))
      .map(strip);
  }

  /**
   * Communes whose name contains the text, accents, case and hyphens aside
   * (« st jean » finds « Saint-Jean-… » only if typed in full: no alias table).
   * A name that starts with the text comes first, then a word of it, then the
   * rest; the most populated first within each. `regions` limits the search.
   */
  search(
    text: string,
    { limit = 20, regions }: { limit?: number; regions?: ReadonlySet<string> } = {},
  ): CatalogCommune[] {
    const q = communeKey(text);
    if (q.length < 2) return [];
    const rank = (key: string): number =>
      key.startsWith(q) ? 0 : key.includes(` ${q}`) ? 1 : key.includes(q) ? 2 : -1;
    return this.all()
      .filter((c) => !regions || regions.has(c.region))
      .map((c) => ({ c, r: rank(c.key) }))
      .filter(({ r }) => r >= 0)
      .sort((a, b) => a.r - b.r || b.c.population - a.c.population)
      .slice(0, limit)
      .map(({ c }) => strip(c));
  }

  /**
   * Every morning, 4:20 Paris time: reads the official base when the list is a week
   * old, so a failure is made up for the next day and not the next week. A list
   * another replica just read is taken from Redis.
   */
  @Cron('20 4 * * *', { name: 'communes-refresh', timeZone: 'Europe/Paris' })
  async refreshWhenDue(): Promise<void> {
    if (Date.now() - this.fetchedAt < DUE_AFTER_MS) return;
    await this.restore();
    if (Date.now() - this.fetchedAt < DUE_AFTER_MS) return;
    await this.refresh();
  }

  /** Takes the list kept in Redis when it is newer than ours. Never throws. */
  async restore({ attempts = 1 } = {}): Promise<boolean> {
    if (!this.redis?.configured) return false;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const saved = await this.redis.getClient().getBuffer(SAVED_KEY);
        if (!saved) return false;
        const { fetchedAt, rows } = JSON.parse((await unzip(saved)).toString()) as {
          fetchedAt: number;
          rows: CatalogCommune[];
        };
        if (rows.length < MIN_COMMUNES || fetchedAt <= this.fetchedAt) return false;
        this.use(rows, fetchedAt);
        this.logger.log({ event: 'communes.restored', count: rows.length, fetchedAt });
        return true;
      } catch (error) {
        // At start the connection may not be up yet: a command then fails at once.
        if (attempt < attempts) await new Promise((next) => setTimeout(next, 2000));
        else
          this.logger.warn({
            event: 'communes.restore_failed',
            reason: error instanceof Error ? error.message : String(error),
          });
      }
    }
    return false;
  }

  private use(rows: CatalogCommune[], fetchedAt: number): void {
    this.rows = index(rows);
    this.source = 'upstream';
    this.fetchedAt = fetchedAt;
  }

  private async save(rows: CatalogCommune[]): Promise<void> {
    if (!this.redis?.configured) return;
    try {
      const saved = await zip(JSON.stringify({ fetchedAt: this.fetchedAt, rows }));
      await this.redis.getClient().set(SAVED_KEY, saved, 'EX', SAVED_TTL_SECONDS);
    } catch (error) {
      this.logger.warn({
        event: 'communes.save_failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The official base, now. Never throws: a failure is logged and the current list
   * stays.
   */
  async refresh(): Promise<boolean> {
    const started = Date.now();
    try {
      const response = await fetch(UPSTREAM_URL, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        return this.refreshFailed(started, `http ${response.status}`);
      }
      const rows = fromUpstream(await response.json());
      if (!rows) return this.refreshFailed(started, 'invalid-response');
      if (rows.length < MIN_COMMUNES) {
        return this.refreshFailed(started, `only ${rows.length} communes`);
      }
      this.use(rows, Date.now());
      await this.save(rows);
      this.logger.log({
        event: 'communes.refreshed',
        count: rows.length,
        durationMs: Date.now() - started,
      });
      return true;
    } catch (error) {
      return this.refreshFailed(
        started,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private refreshFailed(started: number, reason: string): false {
    this.logger.warn({
      event: 'communes.refresh_failed',
      reason,
      kept: this.source,
      durationMs: Date.now() - started,
    });
    return false;
  }
}

const strip = ({ key: _key, ...c }: Indexed): CatalogCommune => c;
