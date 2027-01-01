/**
 * Writes `src/assets/communes-centres.json`: the centre of every French commune,
 * `{ "06085": [43.6018, 7.0056] }`, latitude first. Source: geo.api.gouv.fr (Etalab,
 * Licence Ouverte 2.0). The copy the API starts with; the weekly refresh of
 * `CommunesCatalogService` reads the same base afterwards. Run it once a year:
 *
 *   node scripts/communes-centres.mjs
 */
import { writeFileSync } from 'node:fs';

const response = await fetch('https://geo.api.gouv.fr/communes?fields=code,centre');
if (!response.ok) throw new Error(`geo.api.gouv.fr answered ${response.status}`);
const communes = await response.json();
const round = (degrees) => Math.round(degrees * 1e4) / 1e4; // about 10 m
const centres = Object.fromEntries(
  communes
    .filter((c) => c.centre?.coordinates)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((c) => [c.code, [round(c.centre.coordinates[1]), round(c.centre.coordinates[0])]]),
);
const count = Object.keys(centres).length;
if (count < 30_000) throw new Error(`Only ${count} communes: nothing written.`);
writeFileSync(
  new URL('../src/assets/communes-centres.json', import.meta.url),
  `${JSON.stringify(centres)}\n`,
);
console.log(`${count} communes written.`);
