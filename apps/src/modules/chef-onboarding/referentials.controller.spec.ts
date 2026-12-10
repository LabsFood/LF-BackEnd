import { BadRequestException, NotFoundException } from '@nestjs/common';

import {
  CatalogCommune,
  CommunesCatalogService,
} from '../../integrations/communes-catalog.service';
import { ReferentialsController } from './referentials.controller';

const labels = (rows: readonly { label: string }[]) => rows.map((r) => r.label);
const sorted = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, 'fr'));

describe('ReferentialsController: lists a dropdown shows', () => {
  const c = (
    name: string,
    insee: string,
    department: string,
    region: string,
    postcodes: string[],
    population: number,
  ): CatalogCommune => ({ name, insee, department, region, postcodes, population });
  const controller = new ReferentialsController(
    CommunesCatalogService.withRows([
      c('Étampes', '91223', '91', '11', ['91150'], 25_000),
      c('Évry-Courcouronnes', '91228', '91', '11', ['91000', '91080'], 67_000),
      c('Arpajon', '91021', '91', '11', ['91290'], 11_000),
      c('Paris', '75056', '75', '11', ['75001'], 2_100_000),
      c('Mougins', '06085', '06', '93', ['06250'], 19_782),
      c('Mouguerre', '64407', '64', '75', ['64990'], 5_500),
      c('Le Mouret', '12160', '12', '76', ['12160'], 500),
      c('Saint-Denis', '97411', '974', '04', ['97400'], 153_000),
    ]),
  );

  it('serves the regions in alphabetical order, Île-de-France under I', () => {
    const out = labels(controller.regions().regions);
    expect(out).toEqual(sorted(out));
    expect(out.indexOf('Île-de-France')).toBeGreaterThan(out.indexOf('Hauts-de-France'));
    expect(out.indexOf('Île-de-France')).toBeLessThan(out.indexOf('Normandie'));
  });

  it('serves every ISO 639-1 language, alphabetically, each with a French name', () => {
    const { languages } = controller.languages();
    const out = labels(languages);
    expect(out).toEqual(sorted(out));
    expect(languages.length).toBeGreaterThanOrEqual(180);
    // A code ICU cannot name comes back as itself: never ship that to a dropdown.
    expect(languages.filter((l) => l.label.toLowerCase() === l.code)).toEqual([]);
    expect(languages.find((l) => l.code === 'fr')?.label).toBe('Français');
    expect(languages.find((l) => l.code === 'wo')?.label).toBe('Wolof');
  });

  it('lists the 14 units with their label and plural (Recettes §4.12)', () => {
    const { units } = controller.units();

    expect(units).toHaveLength(14);
    expect(units).toContainEqual({ code: 'clove', label: 'gousse', plural: 'gousses' });
    expect(units).toContainEqual({ code: 'g', label: 'g', plural: 'g' });
  });

  it('lists the seven dish types (Recettes §4.1)', () => {
    const { categories } = controller.categories();

    expect(categories.map((c) => c.code)).toEqual([
      'main',
      'starter',
      'soup',
      'side',
      'dessert',
      'breakfast',
      'sauce',
    ]);
  });

  it('keeps every code a batch cooker already saved', () => {
    const codes = controller.languages().languages.map((l) => l.code);
    for (const saved of ['fr', 'en', 'es', 'ar', 'zh', 'wo', 'ln', 'bm', 'ff', 'sw']) {
      expect(codes).toContain(saved);
    }
  });

  describe('communes of a region', () => {
    it('lists them all, alphabetically, shaped like an intervention-zone city', () => {
      const { communes } = controller.communes('11');

      expect(communes.map((x) => x.name)).toEqual([
        'Arpajon',
        'Étampes',
        'Évry-Courcouronnes',
        'Paris',
      ]);
      expect(communes[0]).toEqual({
        name: 'Arpajon',
        insee: '91021',
        department: '91',
        region: '11',
        country: 'FR',
      });
    });

    it('refuses a region that is not metropolitan', () => {
      expect(() => controller.communes('04')).toThrow(NotFoundException);
    });
  });

  describe('communes by name or postcode', () => {
    it('finds Mougins from « moug », the name that starts with it first', () => {
      const { communes } = controller.findCommunes('moug');

      expect(communes.map((x) => x.name)).toEqual(['Mougins', 'Mouguerre']);
      expect(communes[0]).toEqual({
        name: 'Mougins',
        insee: '06085',
        department: '06',
        region: '93',
        country: 'FR',
        postcode: '06250',
        departmentName: 'Alpes-Maritimes',
      });
    });

    it('finds Monaco, by name or by 98000, with its country', () => {
      const monaco = {
        name: 'Monaco',
        insee: '99138',
        department: 'MC',
        region: '93',
        country: 'MC',
        postcode: '98000',
        departmentName: null,
      };
      expect(controller.findCommunes('monaco').communes).toContainEqual(monaco);
      expect(controller.findCommunes(undefined, '98000').communes).toEqual([monaco]);
    });

    it('ignores accents, case and hyphens', () => {
      expect(controller.findCommunes('EVRY COUR').communes.map((x) => x.name)).toEqual([
        'Évry-Courcouronnes',
      ]);
    });

    it('finds a word inside the name after the names that start with it', () => {
      expect(controller.findCommunes('mouret').communes.map((x) => x.name)).toEqual([
        'Le Mouret',
      ]);
    });

    it('searches metropolitan France only', () => {
      expect(controller.findCommunes('saint-denis').communes).toEqual([]);
    });

    it('searches overseas France too with scope=france, for a birthplace', () => {
      const [found] = controller.findCommunes(
        'saint-denis',
        undefined,
        'france',
      ).communes;
      expect(found).toMatchObject({
        name: 'Saint-Denis',
        insee: '97411',
        department: '974',
        postcode: '97400',
        departmentName: 'La Réunion',
      });
    });

    it('lists the communes of a postcode, overseas included', () => {
      expect(
        controller.findCommunes(undefined, '06250').communes.map((x) => x.name),
      ).toEqual(['Mougins']);
      expect(controller.findCommunes(undefined, '97400').communes).toHaveLength(1);
      expect(controller.findCommunes(undefined, '99999').communes).toEqual([]);
    });

    it('refuses a query too short, a malformed postcode, or both at once', () => {
      expect(() => controller.findCommunes('m')).toThrow(BadRequestException);
      expect(() => controller.findCommunes(undefined, '6250')).toThrow(
        BadRequestException,
      );
      expect(() => controller.findCommunes('moug', '06250')).toThrow(BadRequestException);
      expect(() => controller.findCommunes()).toThrow(BadRequestException);
    });
  });
});
