import Fastify from 'fastify';

import {
  DEFAULT_CACHE_CONTROL,
  PUBLIC_SHORT_CACHE,
  registerDefaultCacheControl,
} from './cache-headers';

describe('registerDefaultCacheControl', () => {
  const app = Fastify();
  registerDefaultCacheControl(app);
  app.get('/me', async () => ({ email: 'x' }));
  app.get('/menus/week', async (_req, reply) => {
    reply.header('cache-control', PUBLIC_SHORT_CACHE);
    return { data: [] };
  });
  afterAll(() => app.close());

  it('marks a route that says nothing private and never stored', async () => {
    const res = await app.inject({ url: '/me' });
    expect(res.headers['cache-control']).toBe(DEFAULT_CACHE_CONTROL);
  });

  it('keeps the header a public route sets', async () => {
    const res = await app.inject({ url: '/menus/week' });
    expect(res.headers['cache-control']).toBe(PUBLIC_SHORT_CACHE);
  });
});
