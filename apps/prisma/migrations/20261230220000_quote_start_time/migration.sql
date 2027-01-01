-- Custom requests and offers: an arrival hour (hh:mm, Paris time) instead of a half-day.
-- time_slot stays filled for the apps already installed.
ALTER TABLE "quotes" ADD COLUMN "start_time" VARCHAR(5);
ALTER TABLE "quote_offers" ADD COLUMN "proposed_start_time" VARCHAR(5);
