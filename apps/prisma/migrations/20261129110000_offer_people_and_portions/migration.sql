-- A batch cooker sets, offer by offer, the people and the portions the price covers and
-- what one more costs (decision of 29/11). Null on existing offers: people keep following
-- "booking_supplements", portions stay free. Existing bookings had no portion line.
-- Additive and replayable.
ALTER TABLE "service_offers"
  ADD COLUMN IF NOT EXISTS "included_persons" INTEGER,
  ADD COLUMN IF NOT EXISTS "extra_person_cents" INTEGER,
  ADD COLUMN IF NOT EXISTS "included_portions" INTEGER,
  ADD COLUMN IF NOT EXISTS "extra_portion_cents" INTEGER;

ALTER TABLE "bookings"
  ADD COLUMN IF NOT EXISTS "extra_portions_cents" INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_service_offers_people_and_portions'
  ) THEN
    ALTER TABLE "service_offers"
      ADD CONSTRAINT "ck_service_offers_people_and_portions" CHECK (
        ("included_persons" IS NULL OR "included_persons" BETWEEN 1 AND 20)
        AND ("extra_person_cents" IS NULL OR "extra_person_cents" BETWEEN 0 AND 100000)
        AND ("included_portions" IS NULL OR "included_portions" BETWEEN 1 AND 50)
        AND ("extra_portion_cents" IS NULL OR "extra_portion_cents" BETWEEN 0 AND 100000)
        -- Free portions have no price.
        AND ("extra_portion_cents" IS NULL OR "included_portions" IS NOT NULL)
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_bookings_extra_portions'
  ) THEN
    ALTER TABLE "bookings"
      ADD CONSTRAINT "ck_bookings_extra_portions" CHECK ("extra_portions_cents" >= 0);
  END IF;
END $$;
