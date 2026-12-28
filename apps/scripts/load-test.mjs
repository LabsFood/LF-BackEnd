/**
 * Load test of a LOCAL API: how many people it serves at once before it slows down.
 *
 *   npm run load:test -- [--urls http://localhost:8000[,http://localhost:8001]]
 *                        [--steps 50,100,200] [--seconds 15] [--think 3000]
 *
 * Each simulated person is a signed-in client who opens a screen (the calls below, sent
 * together, as the site does), then reads it for about `--think` ms. Several `--urls`
 * share the people out, as Railway does between replicas. See docs/ops/test-de-charge.md.
 *
 * It creates its accounts (`load_user_*`) in the local database and removes them after.
 */
import { parseArgs } from 'node:util';

import pg from 'pg';

const { values } = parseArgs({
  options: {
    urls: { type: 'string', default: 'http://localhost:8000' },
    steps: { type: 'string', default: '50,100,200,400' },
    seconds: { type: 'string', default: '15' },
    think: { type: 'string', default: '3000' },
  },
});
const urls = values.urls.split(',');
const steps = values.steps.split(',').map(Number);
const seconds = Number(values.seconds);
const think = Number(values.think);
const database =
  process.env.LOAD_TEST_DB_URL ?? 'postgresql://lf:lf@localhost:5432/lf_backend';

for (const url of [...urls, database]) {
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
    throw new Error(`Local only: ${new URL(url).hostname} is refused.`);
  }
}

/** The calls of the screens a client opens most. */
const SCREENS = [
  ['/me', '/me/notifications?limit=20', '/me/conversations/unread-count', '/me/bookings'],
  ['/me', '/me/conversations'],
  ['/menus/week', '/city-pages', '/referentials/allergens'],
  ['/me/profile', '/pricing-rules'],
];

const PREFIX = 'load_user_';
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** Read without a signature check, by a local API on the placeholder Clerk key only. */
const tokenOf = (sub) => `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub })}.x`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function person(index, until, samples) {
  const headers = { authorization: `Bearer ${tokenOf(PREFIX + index)}` };
  const base = urls[index % urls.length];
  await sleep(Math.random() * think);
  for (let turn = index; Date.now() < until; turn += 1) {
    await Promise.all(
      SCREENS[turn % SCREENS.length].map(async (path) => {
        const started = performance.now();
        let status = 0;
        try {
          const response = await fetch(base + path, { headers });
          await response.arrayBuffer();
          status = response.status;
        } catch {
          // Counted as an error: status 0.
        }
        samples.push({ ms: performance.now() - started, status });
      }),
    );
    await sleep(think * (0.5 + Math.random()));
  }
}

const db = new pg.Client({ connectionString: database });
await db.connect();
try {
  await db.query(
    `INSERT INTO users (id, clerk_user_id, email, role)
     SELECT gen_random_uuid(), $1 || n, $1 || n || '@example.com', 'client'
     FROM generate_series(0, $2::int - 1) n ON CONFLICT DO NOTHING`,
    [PREFIX, Math.max(...steps)],
  );
  const rows = [];
  for (const people of steps) {
    const samples = [];
    const until = Date.now() + seconds * 1000;
    await Promise.all(
      Array.from({ length: people }, (_, i) => person(i, until, samples)),
    );
    const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
    const at = (q) => Math.round(sorted[Math.floor((sorted.length - 1) * q)]);
    rows.push({
      people,
      'requests/s': Math.round(samples.length / seconds),
      'p50 ms': at(0.5),
      'p95 ms': at(0.95),
      errors: samples.filter((s) => s.status === 0 || s.status >= 500).length,
      'refused (429)': samples.filter((s) => s.status === 429).length,
      'other 4xx': samples.filter(
        (s) => s.status >= 400 && s.status < 500 && s.status !== 429,
      ).length,
    });
  }
  console.table(rows);
} finally {
  await db.query('DELETE FROM users WHERE clerk_user_id LIKE $1', [
    `${PREFIX.replaceAll('_', '\\_')}%`,
  ]);
  await db.end();
}
