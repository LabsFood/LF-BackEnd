-- Avis clients (FLOW-06, CGU art. 9): one review per completed prestation, about its
-- batch cooker, with the batch cooker's one reply, one report and the admin's decision.
--
-- The first schema (20250522130000_spec_domain) created a "reviews" table (author,
-- city, service, source…) for the old site's testimonials, which no model has used
-- since. It is replaced here. The guard refuses to drop it if it ever received a
-- row: move them first.

DO $$
BEGIN
  IF to_regclass('public.reviews') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'reviews' AND column_name = 'service'
     ) THEN
    IF EXISTS (SELECT 1 FROM "reviews" LIMIT 1) THEN
      RAISE EXCEPTION 'The legacy reviews table holds rows: move them before this migration.';
    END IF;
    DROP TABLE "reviews";
  END IF;
END $$;

-- DropEnum: the legacy one, unused once its table is gone.
DROP TYPE IF EXISTS "review_service";

-- CreateEnum
DO $$
BEGIN
  CREATE TYPE "review_status" AS ENUM ('published', 'hidden');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "booking_id" UUID NOT NULL,
    "chef_profile_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "rating" SMALLINT NOT NULL,
    "comment" VARCHAR(2000),
    "status" "review_status" NOT NULL DEFAULT 'published',
    "reply_body" VARCHAR(1000),
    "replied_at" TIMESTAMPTZ(6),
    "reported_at" TIMESTAMPTZ(6),
    "report_reason" VARCHAR(40),
    "report_detail" VARCHAR(1000),
    "moderated_at" TIMESTAMPTZ(6),
    "moderated_by_user_id" UUID,
    "moderation_reason" VARCHAR(40),
    "moderation_note" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_reviews_rating" CHECK ("rating" BETWEEN 1 AND 5)
);

CREATE UNIQUE INDEX IF NOT EXISTS "reviews_booking_id_key" ON "reviews"("booking_id");
CREATE INDEX IF NOT EXISTS "ix_reviews_chef_status_created_at" ON "reviews"("chef_profile_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "ix_reviews_reported_at" ON "reviews"("reported_at");

ALTER TABLE "reviews" ADD CONSTRAINT "fk_reviews_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "reviews" ADD CONSTRAINT "fk_reviews_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "reviews" ADD CONSTRAINT "fk_reviews_author_id" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "reviews" ADD CONSTRAINT "fk_reviews_moderated_by_user_id" FOREIGN KEY ("moderated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- The invitation (the day after) and the last-day reminder, each sent once.
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "review_invite_sent_at" TIMESTAMPTZ(6);
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "review_reminder_sent_at" TIMESTAMPTZ(6);
