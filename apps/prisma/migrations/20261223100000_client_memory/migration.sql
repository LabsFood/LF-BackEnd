-- Planificateur, lot 3 (client): the kitchen, « À prévoir pour la prochaine session »,
-- « Mon frigo » and « Ce qu'Artemis retient ». Additive only.

-- What the kitchen has, ticked. `kitchen_equipment_at` null: the client never said, so an
-- unticked oven means nothing.
ALTER TABLE "client_profiles"
    ADD COLUMN "kitchen_equipment" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "kitchen_equipment_at" TIMESTAMPTZ(6),
    -- « Utiliser mes avis et mes messages »: off until the client turns it on.
    ADD COLUMN "taste_consent_at" TIMESTAMPTZ(6),
    ADD COLUMN "taste_consent_version" VARCHAR(32),
    -- Reviews and messages are read once: what was written before this is behind us.
    ADD COLUMN "taste_read_until" TIMESTAMPTZ(6),
    -- The last day a menu was prepared: claims the job, one menu a week at most.
    ADD COLUMN "menu_prepared_on" DATE;

-- When the client marked the dish as eaten; null: never marked.
ALTER TABLE "booking_meals" ADD COLUMN "eaten_at" TIMESTAMPTZ(6);

-- The menu Artemis prepared by itself: when, and what it left out (sentences).
ALTER TABLE "meal_plans"
    ADD COLUMN "prepared_at" TIMESTAMPTZ(6),
    ADD COLUMN "left_out" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "client_memos" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "body" VARCHAR(200) NOT NULL,
    -- Taken into account: by a booking (`booking_id`) or ticked by hand.
    "taken_at" TIMESTAMPTZ(6),
    "booking_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_memos_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ix_client_memos_client_id_created_at" ON "client_memos"("client_id", "created_at");
CREATE INDEX "ix_client_memos_booking_id" ON "client_memos"("booking_id");

-- A taste, in a few words. Never the text it comes from.
CREATE TABLE "client_taste_notes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    -- What a dish is compared with: a dish, or words (« coriandre »).
    "meal_id" UUID,
    "phrase" VARCHAR(60),
    "rating" SMALLINT,
    "memo_id" UUID,
    "chef_profile_id" UUID,
    "noted_on" DATE NOT NULL,
    -- « Oublier » on what Mon frigo says: kept, or it would come back by itself.
    "forgotten_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_taste_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_client_taste_notes_source" CHECK ("source" IN ('memo', 'review', 'messages', 'fridge')),
    CONSTRAINT "ck_client_taste_notes_kind" CHECK ("kind" IN ('like', 'dislike', 'mild'))
);
CREATE INDEX "ix_client_taste_notes_client_id" ON "client_taste_notes"("client_id");
CREATE INDEX "ix_client_taste_notes_meal_id" ON "client_taste_notes"("meal_id");
CREATE INDEX "ix_client_taste_notes_memo_id" ON "client_taste_notes"("memo_id");
CREATE INDEX "ix_client_taste_notes_chef_profile_id" ON "client_taste_notes"("chef_profile_id");

-- An account is archived, never deleted: no cascade from users, the archive erases these.
ALTER TABLE "client_memos" ADD CONSTRAINT "fk_client_memos_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "client_memos" ADD CONSTRAINT "fk_client_memos_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "client_taste_notes" ADD CONSTRAINT "fk_client_taste_notes_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "client_taste_notes" ADD CONSTRAINT "fk_client_taste_notes_meal_id" FOREIGN KEY ("meal_id") REFERENCES "meals"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
-- The memo goes, what it taught goes.
ALTER TABLE "client_taste_notes" ADD CONSTRAINT "fk_client_taste_notes_memo_id" FOREIGN KEY ("memo_id") REFERENCES "client_memos"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "client_taste_notes" ADD CONSTRAINT "fk_client_taste_notes_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
