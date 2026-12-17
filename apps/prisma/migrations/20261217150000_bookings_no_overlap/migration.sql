-- No double booking, whatever the route (MajorD 17/12). The API checks the batch
-- cooker's other prestations before it writes, but two requests in the same instant
-- both pass that check: the database refuses the second. Same statuses as
-- `HOLDS_SLOT` (`domain/booking-status.ts`); a cancelled or completed prestation
-- holds no time. Touching ends are allowed: 9 h – 12 h then 12 h – 15 h.
--
-- Fails on purpose if production already holds an overlap. Find them first:
--   SELECT a.reference, b.reference, a.provider_id, a.starts_at, b.starts_at
--   FROM bookings a JOIN bookings b
--     ON a.provider_id = b.provider_id AND a.id < b.id
--    AND tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at)
--   WHERE a.status IN ('pending','confirmed','shopping','cooking','delivered','disputed')
--     AND b.status IN ('pending','confirmed','shopping','cooking','delivered','disputed');
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "bookings" ADD CONSTRAINT "ex_bookings_chef_no_overlap" EXCLUDE USING gist (
  "provider_id" WITH =,
  tstzrange("starts_at", "ends_at") WITH &&
) WHERE ("status" IN ('pending', 'confirmed', 'shopping', 'cooking', 'delivered', 'disputed'));
