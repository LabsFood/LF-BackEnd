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
- The same four public reads are cached 5 minutes under `vitrine:`.
- `InvalidateVitrineInterceptor` (global) drops the whole `vitrine:` group after a successful
  `POST`/`PUT`/`PATCH`/`DELETE`, except the writes that change no public page
  (`UNRELATED_WRITES`: messaging, notifications, a client's menu, fridge, shopping list…).
  A new write is dropping by default: add it to the list only once checked.
- Dropping a group is one `INCR` of its generation, which is part of every key: no scan of
  Redis, and an answer worked out before the write is never served after it. Crons (holds
  expired, chefs auto-suspended) are caught by the TTL. A booking always checks the slot again
  in Postgres, so a stale `slotsLeft` can never sell a slot twice.

## The communes

`CommunesCatalogService` answers from memory, never from the network. The list ships with the
package, is read again from geo.api.gouv.fr once a week (checked every morning, so a failure
is made up for the next day) and the last good one is kept in Redis (`lf:v1:communes`,
gzipped, 180 days): a restart or another replica takes it from there. With geo.api.gouv.fr
and Redis both down, the shipped copy answers.

## Never cached

Payments, URSSAF, webhooks, KYC and chef documents, availability and computed prices
(`/chefs/:id/availability`, `/service-offers/:id/price`), `/me` and every per-user read. Never
write a token, an IBAN, a tax number or an identity document to Redis.

## Railway

Use the private `*.railway.internal` address for `REDIS_URL`, one Redis per environment, and
`maxmemory-policy volatile-lru` (every cache key has a TTL; the messaging counters are not
evicted first).
