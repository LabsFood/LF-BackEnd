import type { FastifyInstance } from 'fastify';

/**
 * Public reads that are the same for every visitor: a minute fresh, then served
 * stale for up to five while the browser refetches. Never on a route whose
 * answer depends on who asks.
 */
export const PUBLIC_SHORT_CACHE = 'public, max-age=60, stale-while-revalidate=300';

/** What every response gets unless its route says otherwise. */
export const DEFAULT_CACHE_CONTROL = 'private, no-store';

/**
 * No response is cached by default: payments, URSSAF, documents, profiles and
 * bookings must never be kept by a browser or a proxy. A route opts in with
 * `@Header('Cache-Control', …)`, which this hook leaves alone. Errors never carry
 * the route's header, so a 404 or a 500 is never cached either.
 */
export function registerDefaultCacheControl(fastify: FastifyInstance): void {
  fastify.addHook('onSend', (_request, reply, payload, done) => {
    if (!reply.hasHeader('cache-control')) {
      reply.header('cache-control', DEFAULT_CACHE_CONTROL);
    }
    done(null, payload);
  });
}
