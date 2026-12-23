-- Planificateur, lot 3 (batch cooker): what Artemis put together for them, the month's
-- feedback and a recipe idea. One row per kind. Additive only.
CREATE TABLE "chef_insights" (
    "chef_profile_id" UUID NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "content" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- « Plus tard ».
    "dismissed_at" TIMESTAMPTZ(6),

    CONSTRAINT "pk_chef_insights" PRIMARY KEY ("chef_profile_id", "kind"),
    CONSTRAINT "ck_chef_insights_kind" CHECK ("kind" IN ('feedback', 'recipe_idea')),
    CONSTRAINT "fk_chef_insights_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
