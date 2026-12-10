import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';

import { CommunesCatalogService } from './communes-catalog.service';
import { GeoService } from './geo.service';

describe('GeoService', () => {
  const montreuil = {
    nom: 'Montreuil',
    code: '93048',
    codeDepartement: '93',
    codeRegion: '11',
  };
  const nice = { nom: 'Nice', code: '06088', codeDepartement: '06', codeRegion: '93' };
  const catalog = CommunesCatalogService.withRows([
    {
      name: 'Montreuil',
      insee: '93048',
      department: '93',
      region: '11',
      postcodes: ['93100'],
      population: 111_000,
    },
    {
      name: 'Nice',
      insee: '06088',
      department: '06',
      region: '93',
      postcodes: ['06000', '06100'],
      population: 342_000,
    },
  ]);
  let fetchMock: jest.SpyInstance;
  const geo = new GeoService(catalog);

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const answer = (status: number, body: unknown) =>
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

  describe('towns come from the in-memory copy, never live (10/12)', () => {
    it('answers the communes a postcode serves without calling geo.api.gouv.fr', async () => {
      await expect(geo.communesByPostcode('93100')).resolves.toEqual([montreuil]);
      await expect(geo.communesByPostcode('00000')).resolves.toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('answers every commune of a region without calling geo.api.gouv.fr', async () => {
      await expect(geo.communesByRegion('11')).resolves.toEqual([montreuil]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('still answers while geo.api.gouv.fr is down', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      await expect(
        geo.assertCommune('93100', 'Montreuil', 'addressCity'),
      ).resolves.toEqual(montreuil);
    });
  });

  describe('Monaco — 98000 is Monaco, not France, and the official base has none', () => {
    const monaco = {
      nom: 'Monaco',
      code: '99138',
      codeDepartement: 'MC',
      codeRegion: '93',
      country: 'MC',
    };

    it('answers 98000', async () => {
      await expect(geo.communesByPostcode('98000')).resolves.toEqual([monaco]);
      await expect(geo.assertCommune('98000', 'monaco', 'addressCity')).resolves.toEqual(
        monaco,
      );
    });

    it('adds Monaco to Provence-Alpes-Côte d’Azur, and to no other region', async () => {
      await expect(geo.communesByRegion('93')).resolves.toEqual([monaco, nice]);
      await expect(geo.communesByRegion('11')).resolves.toEqual([montreuil]);
    });

    it('does not look for a street of Monaco in the French address base', async () => {
      await expect(
        geo.checkStreet('1 avenue Princesse Grace', '98000', 'addressLine'),
      ).resolves.toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('assertCommune — one check for every address the API stores', () => {
    it('refuses a town the postcode does not serve, naming those it does', async () => {
      const error = await geo
        .assertCommune('93100', 'Marseille', 'addressCity')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect((error as UnprocessableEntityException).getResponse()).toEqual({
        code: 'ADDRESS_CITY_MISMATCH',
        message: 'addressCity is not a commune of postcode 93100.',
        communes: ['Montreuil'],
      });
    });

    it('accepts the commune however it is typed, and returns it', async () => {
      await expect(
        geo.assertCommune(' 93100 ', 'montreuil', 'addressCity'),
      ).resolves.toEqual(montreuil);
    });

    it.each([
      [undefined, 'Montreuil'],
      ['93100', null],
      ['', ''],
    ])(
      'has nothing to check while half the address is missing (%p, %p)',
      async (postcode, city) => {
        await expect(
          geo.assertCommune(postcode, city, 'addressCity'),
        ).resolves.toBeUndefined();
      },
    );
  });

  describe('a failure of the street geocoder is reported as one', () => {
    let logged: jest.SpyInstance;
    beforeEach(() => {
      logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => logged.mockRestore());

    const street = () => geo.checkStreet('12 rue de la Paix', '75002', 'addressLine');
    const failure = (): Promise<HttpException> =>
      street().then(
        () => {
          throw new Error('expected the lookup to fail');
        },
        (e: unknown) => e as HttpException,
      );
    const timeout = () =>
      Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      });
    const found = () =>
      new Response(JSON.stringify({ features: [{ properties: { score: 0.9 } }] }), {
        status: 200,
      });

    it('504 after two calls that do not answer in time', async () => {
      fetchMock.mockRejectedValue(timeout());

      const error = await failure();
      expect(error).toBeInstanceOf(GatewayTimeoutException);
      expect(error.getResponse()).toMatchObject({
        code: 'GEO_UNAVAILABLE',
        upstream: 'data.geopf.fr',
        reason: 'timeout',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('tries once more when the first call times out, and uses the second answer', async () => {
      fetchMock.mockRejectedValueOnce(timeout()).mockResolvedValueOnce(found());
      await expect(street()).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('tries once more on an overloaded answer (503), never on a plain error (500)', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(found());
      await expect(street()).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      fetchMock.mockClear();
      answer(500, { message: 'Internal' });
      const error = await failure();
      expect(error).toBeInstanceOf(BadGatewayException);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('logs the upstream, the lookup, the cause and the time taken — never the address', async () => {
      fetchMock.mockRejectedValue(
        new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
      );

      await failure();
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'geo.lookup_failed',
          upstream: 'data.geopf.fr',
          lookup: 'street',
          reason: 'unreachable',
          detail: 'fetch failed (ECONNRESET)',
          durationMs: expect.any(Number),
        }),
      );
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Paix|75002/);
    });
  });

  describe('checkStreet — the street must exist in the postcode, spelling forgiven', () => {
    const hit = (score: number) => ({ features: [{ properties: { score } }] });

    it('asks the Géoplateforme for the best match of the street in the postcode', async () => {
      answer(200, hit(0.9));

      await geo.checkStreet('12 rue de la Paix', ' 75002 ', 'addressLine');

      const url = new URL(String(fetchMock.mock.calls[0][0]));
      expect(url.origin + url.pathname).toBe('https://data.geopf.fr/geocodage/search');
      expect(url.searchParams.get('q')).toBe('12 rue de la Paix');
      expect(url.searchParams.get('postcode')).toBe('75002');
      expect(url.searchParams.get('limit')).toBe('1');
    });

    it.each([0.32, 0.4, 0.83])(
      'accepts a loose match (score %p): typos, lieux-dits',
      async (score) => {
        answer(200, hit(score));
        await expect(geo.checkStreet('rue Hoche', '93100', 'addressLine')).resolves.toBe(
          true,
        );
      },
    );

    it.each([
      ['nothing found', { features: [] }],
      ['a match too weak to be that street', hit(0.2)],
    ])(
      'keeps an address with %s, with a warning that names neither',
      async (_why, body) => {
        const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        answer(200, body);

        await expect(
          geo.checkStreet('azerty qwerty', '33000', 'addressLine'),
        ).resolves.toBe(false);
        const [[line]] = warned.mock.calls as unknown as [[Record<string, unknown>]];
        expect(line).toMatchObject({
          event: 'geo.street_not_found',
          field: 'addressLine',
        });
        expect(JSON.stringify(line)).not.toMatch(/azerty|33000/);
        warned.mockRestore();
      },
    );

    it.each([
      [undefined, '75002'],
      ['12 rue de la Paix', null],
      ['  ', '75002'],
    ])(
      'has nothing to check while half the address is missing (%p, %p)',
      async (line, postcode) => {
        await expect(geo.checkStreet(line, postcode, 'addressLine')).resolves.toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it('fails closed, naming the Géoplateforme, and never logs the street or postcode', async () => {
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      fetchMock.mockResolvedValue(new Response('down', { status: 503 }));

      const error = await geo
        .checkStreet('12 rue de la Paix', '75002', 'addressLine')
        .catch((e: HttpException) => e);

      expect(error).toBeInstanceOf(BadGatewayException);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'GEO_UNAVAILABLE',
        upstream: 'data.geopf.fr',
        reason: 'http-error',
      });
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'geo.lookup_failed', lookup: 'street' }),
      );
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Paix|75002/);
      logged.mockRestore();
    });

    it('fails closed on an answer that is not a list of matches', async () => {
      answer(200, { nope: true });
      await expect(
        geo.checkStreet('12 rue de la Paix', '75002', 'addressLine'),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });
  });
});
