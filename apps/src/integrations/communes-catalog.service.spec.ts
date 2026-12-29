import { RedisService } from '../redis/redis.service';
import {
  CommunesCatalogService,
  fromPackage,
  fromUpstream,
} from './communes-catalog.service';

const upstreamRow = (i: number) => ({
  nom: `Commune ${i}`,
  code: String(10000 + i),
  codeDepartement: '01',
  codeRegion: '84',
  codesPostaux: ['01000'],
  population: i,
});

describe('CommunesCatalogService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('ships every current commune, Mougins included, without the network', () => {
    const catalog = new CommunesCatalogService();

    const mougins = catalog.search('Mougins');
    expect(mougins[0]).toMatchObject({ name: 'Mougins', insee: '06085', region: '93' });
    expect(catalog.byPostcode('06250').map((c) => c.name)).toEqual(['Mougins']);
    // A delegated commune (Courcouronnes, merged into Évry) is not offered on its own.
    expect(catalog.byRegion('11').some((c) => c.name === 'Courcouronnes')).toBe(false);
    expect(catalog.byRegion('11').length).toBeGreaterThan(1200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('replaces the list with the official base once a week', async () => {
    const catalog = CommunesCatalogService.withRows([]);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => Array.from({ length: 30_000 }, (_, i) => upstreamRow(i)),
    });

    await expect(catalog.refresh()).resolves.toBe(true);
    expect(catalog.byRegion('84')).toHaveLength(30_000);
  });

  it('serves Monaco (98000, country MC) with PACA, and keeps it through a refresh', async () => {
    const monaco = {
      name: 'Monaco',
      insee: '99138',
      department: 'MC',
      region: '93',
      country: 'MC',
    };
    const shipped = new CommunesCatalogService();
    expect(shipped.search('monac')[0]).toMatchObject(monaco);
    expect(shipped.byPostcode('98000')).toEqual([expect.objectContaining(monaco)]);
    expect(shipped.byRegion('93')).toContainEqual(expect.objectContaining(monaco));

    const catalog = CommunesCatalogService.withRows([]);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => Array.from({ length: 30_000 }, (_, i) => upstreamRow(i)),
    });
    await expect(catalog.refresh()).resolves.toBe(true);
    expect(catalog.byPostcode('98000')).toEqual([expect.objectContaining(monaco)]);
    expect(catalog.byRegion('84')).toHaveLength(30_000);
  });

  it('keeps the current list when the answer looks truncated', async () => {
    const catalog = CommunesCatalogService.withRows(fromUpstream([upstreamRow(1)]) ?? []);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => Array.from({ length: 50 }, (_, i) => upstreamRow(i)),
    });

    await expect(catalog.refresh()).resolves.toBe(false);
    expect(catalog.byRegion('84')).toHaveLength(1);
  });

  it('keeps the current list when the official base is down', async () => {
    const catalog = CommunesCatalogService.withRows(fromUpstream([upstreamRow(1)]) ?? []);
    fetchMock.mockRejectedValue(new Error('fetch failed'));
    await expect(catalog.refresh()).resolves.toBe(false);

    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(catalog.refresh()).resolves.toBe(false);

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ error: 'nope' }) });
    await expect(catalog.refresh()).resolves.toBe(false);

    expect(catalog.byRegion('84')).toHaveLength(1);
  });

  it('keeps the refreshed list in Redis: a restart needs no official base', async () => {
    const store = new Map<string, Buffer>();
    const redis = {
      configured: true,
      getClient: () => ({
        set: async (key: string, value: Buffer) => void store.set(key, value),
        getBuffer: async (key: string) => store.get(key) ?? null,
      }),
    } as unknown as RedisService;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => Array.from({ length: 30_000 }, (_, i) => upstreamRow(i)),
    });
    await expect(new CommunesCatalogService(redis).refresh()).resolves.toBe(true);

    fetchMock.mockReset().mockRejectedValue(new Error('fetch failed'));
    const restarted = new CommunesCatalogService(redis);
    await expect(restarted.restore()).resolves.toBe(true);
    expect(restarted.byInsee('10007')?.name).toBe('Commune 7');
    // A week has not passed: the morning job asks nothing.
    await restarted.refreshWhenDue();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers from the shipped copy with neither Redis nor the official base', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'));
    const redis = {
      configured: true,
      getClient: () => ({ getBuffer: async () => Promise.reject(new Error('down')) }),
    } as unknown as RedisService;
    const catalog = new CommunesCatalogService(redis);
    await catalog.refreshWhenDue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(catalog.byInsee('06085')?.centre).toBeDefined();
  });

  it('reads only current communes from the shipped copy', () => {
    expect(
      fromPackage([
        {
          code: '91228',
          nom: 'Évry-Courcouronnes',
          type: 'commune-actuelle',
          departement: '91',
          region: '11',
        },
        {
          code: '91182',
          nom: 'Courcouronnes',
          type: 'commune-deleguee',
          departement: '91',
          region: '11',
        },
      ]).map((c) => c.name),
    ).toEqual(['Évry-Courcouronnes']);
  });
});
