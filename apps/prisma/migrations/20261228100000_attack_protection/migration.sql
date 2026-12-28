-- Protection against automated attacks (MajorD, 28/12): accounts the team blocks, and the
-- candidatures kept aside while attack mode is on. Additive only.
ALTER TABLE "users"
  ADD COLUMN "blocked_at" TIMESTAMPTZ(6),
  ADD COLUMN "blocked_reason" VARCHAR(500);

CREATE INDEX "idx_users_blocked_at" ON "users" ("blocked_at") WHERE "blocked_at" IS NOT NULL;

CREATE TABLE "held_chef_applications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" VARCHAR(320) NOT NULL,
  "payload" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "held_chef_applications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_held_chef_applications_email" ON "held_chef_applications" ("email");
CREATE INDEX "idx_held_chef_applications_created_at" ON "held_chef_applications" ("created_at");
