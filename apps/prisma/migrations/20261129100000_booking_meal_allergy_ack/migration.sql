-- The client may book a dish that raises an allergy alert, knowingly (decision of
-- 29/11): the date they ticked the box, on that dish of that prestation. No allergen is
-- written here. Additive and replayable.
ALTER TABLE "booking_meals" ADD COLUMN IF NOT EXISTS "allergy_ack_at" TIMESTAMPTZ(6);
