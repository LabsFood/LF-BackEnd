/**
 * Writes the OpenAPI document of this code, without a database nor any key.
 *
 *   npm run openapi:export -- openapi.json
 *
 * Read by the CI job that compares it with production (docs/compatibilite-api.md).
 */
import { writeFileSync } from 'node:fs';

import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from '../src/app.module';
import { buildOpenApiDocument } from '../src/swagger';

async function run() {
  // `preview`: the controllers are read, nothing is built nor connected.
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
    { preview: true, logger: ['error'] },
  );
  const file = process.argv[2] ?? 'openapi.json';
  const document = buildOpenApiDocument(app);
  writeFileSync(file, JSON.stringify(document, null, 2));
  process.stdout.write(`${file}: ${Object.keys(document.paths).length} paths\n`);
  process.exit(0);
}

void run();
