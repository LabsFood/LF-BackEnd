import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import { TAGS } from '../../common/swagger/tags';
import {
  CatalogCommune,
  CommunesCatalogService,
  departmentName,
} from '../../integrations/communes-catalog.service';
import {
  isMetropolitanRegion,
  METROPOLITAN_REGIONS,
} from './domain/chef-onboarding.rules';
import {
  ALLERGENS,
  COMPUTED_DIETS,
  DIETS,
  DISH_CATEGORIES,
} from '../dishes/domain/dishes.rules';
import { UNITS } from '../dishes/domain/units.rules';
import { STEP_TYPES } from '../dishes/domain/recipes.rules';
import { LANGUAGES } from '../users/dto/chef-profile.dto';

/**
 * Metropolitan regions, INSEE codes (FLOW-01 §9.4).
 *
 * Served from the API so the frontend can drop its hard-coded copy. A static list
 * rather than a table: it changes when France reorganises its regions, which is
 * not a release cadence worth a migration.
 */
export { METROPOLITAN_REGIONS };

/** A dropdown reads alphabetically; French collation puts « Île » under I. */
const byLabel = <T extends { label: string }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.label.localeCompare(b.label, 'fr'));

/** What a list of communes sends: what `interventionZones[].cities` takes, and the region. */
const shaped = (c: CatalogCommune) => ({
  name: c.name,
  insee: c.insee,
  department: c.department,
  region: c.region,
  country: c.country ?? 'FR',
});

/**
 * What a search sends: the same, plus what tells two namesakes apart on screen (a
 * postcode, the department in words). The URSSAF dossier's birth commune reads it.
 */
const found = (c: CatalogCommune) => ({
  ...shaped(c),
  postcode: c.postcodes[0] ?? null,
  departmentName: departmentName(c.department),
});

const METRO_CODES: ReadonlySet<string> = new Set(METROPOLITAN_REGIONS.map((r) => r.code));
const POSTCODE = /^\d{5}$/;

@ApiTags(TAGS.referentials)
@Controller('referentials')
export class ReferentialsController {
  constructor(private readonly catalog: CommunesCatalogService) {}

  @Get('regions')
  @ApiOperation({
    summary: 'List the regions a batch cooker can cover',
    description:
      'The 13 regions of metropolitan France, with their official INSEE code. The ' +
      'candidature form shows these labels and sends the `code` in ' +
      '`interventionZones[].regionCode`; any other code is refused. Public.',
  })
  @ApiOkResponse({
    description: 'Every region, as code and label.',
    schema: {
      example: {
        regions: [
          { code: '11', label: 'Île-de-France' },
          { code: '84', label: 'Auvergne-Rhône-Alpes' },
          { code: '93', label: "Provence-Alpes-Côte d'Azur" },
        ],
      },
    },
  })
  regions() {
    return { regions: byLabel(METROPOLITAN_REGIONS) };
  }

  @Get('regions/:code/communes')
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({
    summary: 'List every commune of a region',
    description:
      'All the communes of a metropolitan region (code from `GET /referentials/regions`), ' +
      'alphabetical, from the official commune base (INSEE COG, refreshed weekly from ' +
      'geo.api.gouv.fr, served from memory). Monaco (`99138`, department and country ' +
      "`MC`) comes with Provence-Alpes-Côte d'Azur. `name` and `insee` are what " +
      '`interventionZones[].cities` takes. 404 `REGION_NOT_FOUND` for any other code. Public.',
  })
  @ApiParam({ name: 'code', example: '11' })
  @ApiOkResponse({
    description: 'Every commune, as name, INSEE code, department and region.',
    schema: {
      example: {
        communes: [
          {
            name: 'Arpajon',
            insee: '91021',
            department: '91',
            region: '11',
            country: 'FR',
          },
        ],
      },
    },
  })
  communes(@Param('code') code: string) {
    if (!isMetropolitanRegion(code)) {
      throw new NotFoundException({
        code: 'REGION_NOT_FOUND',
        message: `"${code}" is not a metropolitan region code; see GET /referentials/regions.`,
      });
    }
    return { communes: this.catalog.byRegion(code).map(shaped) };
  }

  @Get('communes')
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({
    summary: 'Find communes by name or by postcode',
    description:
      'Exactly one of `q` or `postcode`. `q` (2 characters at least) searches every ' +
      'commune of metropolitan France by name, accents, case and hyphens aside: a name ' +
      'that starts with it first, then the most populated; 20 at most. `scope=france` ' +
      'widens it to overseas France (a birthplace). `postcode` lists ' +
      'the communes a postcode serves, anywhere in France (none for an unknown one). ' +
      'Monaco (98000, `country` `MC`) is found both ways. ' +
      'From the official commune base, refreshed weekly, served from memory: never ' +
      'waits on geo.api.gouv.fr. 400 `COMMUNES_QUERY_INVALID` otherwise. Public.',
  })
  @ApiQuery({ name: 'q', required: false, example: 'moug' })
  @ApiQuery({ name: 'postcode', required: false, example: '06250' })
  @ApiQuery({ name: 'scope', required: false, enum: ['metro', 'france'] })
  @ApiOkResponse({
    description:
      'The communes found, as name, INSEE code, department and region, with a ' +
      'postcode (the first one) and the department name.',
    schema: {
      example: {
        communes: [
          {
            name: 'Mougins',
            insee: '06085',
            department: '06',
            region: '93',
            country: 'FR',
            postcode: '06250',
            departmentName: 'Alpes-Maritimes',
          },
        ],
      },
    },
  })
  findCommunes(
    @Query('q') q?: string,
    @Query('postcode') postcode?: string,
    @Query('scope') scope?: string,
  ) {
    const text = q?.trim() ?? '';
    const code = postcode?.trim() ?? '';
    if (code && !text && POSTCODE.test(code)) {
      return { communes: this.catalog.byPostcode(code).map(found) };
    }
    if (text.length >= 2 && text.length <= 80 && !code) {
      const regions = scope === 'france' ? undefined : METRO_CODES;
      return { communes: this.catalog.search(text, { regions }).map(found) };
    }
    throw new BadRequestException({
      code: 'COMMUNES_QUERY_INVALID',
      message: 'Pass either q (2 to 80 characters) or postcode (5 digits), not both.',
    });
  }

  @Get('allergens')
  @ApiOperation({
    summary: 'List the 14 regulated allergens',
    description:
      'The allergens food law requires to be declared, in the order of the ' +
      'regulation. A dish sends the `code` in `allergens`; anything else goes in ' +
      '`customAllergens`. Public.',
  })
  @ApiOkResponse({
    description: 'Every allergen, as code and label.',
    schema: {
      example: {
        allergens: [
          { code: 'gluten', label: 'Céréales contenant du gluten' },
          { code: 'milk', label: 'Lait' },
        ],
      },
    },
  })
  allergens() {
    return { allergens: ALLERGENS };
  }

  @Get('diets')
  @ApiOperation({
    summary: 'List the diets a dish can claim',
    description:
      'A dish sends the `code` in `diets`; anything else goes in `customDiets`. The ' +
      'public menu filter takes the same codes. Public.',
  })
  @ApiOkResponse({
    description: 'Every diet, as code and label.',
    schema: {
      example: {
        diets: [
          { code: 'vegetarian', label: 'Végétarien' },
          { code: 'gluten-free', label: 'Sans gluten' },
        ],
      },
    },
  })
  diets() {
    return { diets: byLabel(DIETS) };
  }

  @Get('dish-categories')
  @ApiOperation({
    summary: 'List the dish categories',
    description: 'The seven dish types (Recettes §4.1), for `category`. Public.',
  })
  @ApiOkResponse({
    description: 'Every category, as code and label.',
    schema: {
      example: {
        categories: [
          { code: 'main', label: 'Plat complet' },
          { code: 'starter', label: 'Entrée' },
          { code: 'soup', label: 'Soupe' },
          { code: 'side', label: 'Accompagnement' },
          { code: 'dessert', label: 'Dessert' },
          { code: 'breakfast', label: 'Petit-déjeuner ou goûter' },
          { code: 'sauce', label: 'Sauce ou base' },
        ],
      },
    },
  })
  categories() {
    return { categories: DISH_CATEGORIES };
  }

  @Get('units')
  @ApiOperation({
    summary: 'List the units of a recipe line',
    description:
      'The 14 units an ingredient line takes in `unit` (Recettes §4.12), with the ' +
      'label shown for one and the `plural` shown from two. Public.',
  })
  @ApiOkResponse({
    description: 'Every unit, as code, label and plural.',
    schema: {
      example: {
        units: [
          { code: 'g', label: 'g', plural: 'g' },
          { code: 'clove', label: 'gousse', plural: 'gousses' },
        ],
      },
    },
  })
  units() {
    return { units: UNITS };
  }

  @Get('computed-diets')
  @ApiOperation({
    summary: 'List the diets computed from the common ingredient list',
    description:
      'Recettes §4.8: what an ingredient of the common list may suit, and what a ' +
      'dish shows when all its ingredients share it. Public.',
  })
  @ApiOkResponse({
    description: 'Every diet, as code and label.',
    schema: { example: { diets: [{ code: 'vegan', label: 'Végétalien' }] } },
  })
  computedDiets() {
    return { diets: byLabel(COMPUTED_DIETS) };
  }

  @Get('step-types')
  @ApiOperation({
    summary: 'List the step types of a recipe',
    description:
      'What a recipe step is (Recettes §4.5), for `steps[].type`. A step without a ' +
      'type keeps the recipe from being ready. Public.',
  })
  @ApiOkResponse({
    description: 'Every type, as code and label.',
    schema: {
      example: {
        stepTypes: [
          { code: 'preparation', label: 'Préparation' },
          { code: 'cuisson', label: 'Cuisson' },
        ],
      },
    },
  })
  stepTypes() {
    return { stepTypes: STEP_TYPES };
  }

  @Get('languages')
  @ApiOperation({
    summary: 'List the languages a batch cooker can speak',
    description:
      'ISO 639-1 codes. A batch cooker sends the `code` in `languages` on ' +
      '`PATCH /me/chef-profile`; any other code is refused. The public pages give ' +
      'the codes, labelled from here. Public.',
  })
  @ApiOkResponse({
    description: 'Every language, as code and label.',
    schema: {
      example: {
        languages: [
          { code: 'fr', label: 'Français' },
          { code: 'en', label: 'Anglais' },
        ],
      },
    },
  })
  languages() {
    return { languages: byLabel(LANGUAGES) };
  }
}
