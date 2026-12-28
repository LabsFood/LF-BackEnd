-- « Votre menu de la semaine » : the menu a client prepares before booking a batch
-- cooker. Additive only. One draft per client; booking it stamps `booking_id`.
CREATE TABLE "meal_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "chef_profile_id" UUID NOT NULL,
    "service_offer_id" UUID NOT NULL,
    "persons" INTEGER NOT NULL,
    "booking_id" UUID,
    -- What the client says is already at home: `PantryItem[]` (domain/pantry.rules.ts).
    "pantry" JSONB NOT NULL DEFAULT '[]',
    -- « Courses ≤ 45 € »: what the client wants to spend on the groceries at most.
    "groceries_budget_cents" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_meal_plans_persons" CHECK ("persons" BETWEEN 1 AND 50),
    CONSTRAINT "ck_meal_plans_groceries_budget" CHECK ("groceries_budget_cents" BETWEEN 500 AND 100000)
);

CREATE TABLE "meal_plan_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "plan_id" UUID NOT NULL,
    "meal_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    -- Why this dish, in a few words, when Artemis chose it from what it remembers.
    "reason" VARCHAR(160),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plan_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_meal_plans_booking_id" ON "meal_plans"("booking_id");
CREATE UNIQUE INDEX "uq_meal_plans_one_draft" ON "meal_plans"("client_id") WHERE "booking_id" IS NULL;
CREATE INDEX "ix_meal_plans_client_id" ON "meal_plans"("client_id");
CREATE INDEX "ix_meal_plans_chef_profile_id" ON "meal_plans"("chef_profile_id");
CREATE UNIQUE INDEX "uq_meal_plan_items_plan_meal" ON "meal_plan_items"("plan_id", "meal_id");
CREATE INDEX "ix_meal_plan_items_meal_id" ON "meal_plan_items"("meal_id");

-- An account is archived, never deleted: no cascade from users. The archive erases
-- the drafts itself. A draft never blocks the deletion of what it points to.
ALTER TABLE "meal_plans" ADD CONSTRAINT "fk_meal_plans_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "meal_plans" ADD CONSTRAINT "fk_meal_plans_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "meal_plans" ADD CONSTRAINT "fk_meal_plans_service_offer_id" FOREIGN KEY ("service_offer_id") REFERENCES "service_offers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "meal_plans" ADD CONSTRAINT "fk_meal_plans_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "meal_plan_items" ADD CONSTRAINT "fk_meal_plan_items_plan_id" FOREIGN KEY ("plan_id") REFERENCES "meal_plans"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "meal_plan_items" ADD CONSTRAINT "fk_meal_plan_items_meal_id" FOREIGN KEY ("meal_id") REFERENCES "meals"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
