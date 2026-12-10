# Caching

Study and phasing: the Claude Doc « Étude cache Redis — Lab’s Food » (18/11, updated 08/12).

## HTTP headers

- Every response is `Cache-Control: private, no-store` unless its route says otherwise
  (`registerDefaultCacheControl`, `apps/src/common/http/cache-headers.ts`). Errors keep that
  default, so a 404 or a 500 is never cached.
- The public site's reads opt in with `PUBLIC_SHORT_CACHE`
  (`public, max-age=60, stale-while-revalidate=300`): `GET /menus/week`, `GET /chefs/:id`,
  `GET /chefs/by-slug/:slug`, `GET /city-pages`. `/referentials/*` keep their 24 h.

## Redis (read-through)

`CacheService.wrap(key, ttl, load)` (`apps/src/redis/cache.service.ts`):

- Keys `lf:v1:cache:<key>`, each with a TTL. Bump `v1` when a cached shape changes.
- Without `REDIS_URL`, or when Redis errors or takes more than 50 ms, the loader runs and
  Postgres answers. A failed load is never cached.
- The same four public reads are cached 60 s under `vitrine:`.
- `InvalidateVitrineInterceptor` (global) drops every `vitrine:` key after any successful
  `POST`/`PUT`/`PATCH`/`DELETE`, messaging, notifications and contact forms aside. Crons (holds
  expired, chefs auto-suspended) are caught by the TTL. A booking always checks the slot again
  in Postgres, so a stale `slotsLeft` can never sell a slot twice.

## Never cached

Payments, URSSAF, webhooks, KYC and chef documents, availability and computed prices
(`/chefs/:id/availability`, `/service-offers/:id/price`), `/me` and every per-user read. Never
write a token, an IBAN, a tax number or an identity document to Redis.

## Railway

Use the private `*.railway.internal` address for `REDIS_URL`, one Redis per environment, and
`maxmemory-policy volatile-lru` (every cache key has a TTL; the messaging counters are not
evicted first).
