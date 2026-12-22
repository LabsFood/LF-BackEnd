-- The batch cooker price grid (MajorD, 22/12/2026): Pilote, Atelier, Master.
--
-- The grid itself lives in `platform_settings` (`chef_tier_grid`) and ships switched
-- off: without a row the defaults of `chef-tier-grid.ts` are read, `active: false`.
--
-- `bookings.commission_bps`: the rate agreed when the prestation was booked under the
-- grid. Null on every booking made before it or outside it: those keep the platform
-- commission, so switching the grid on never changes a prestation already booked.
ALTER TABLE "bookings" ADD COLUMN "commission_bps" INTEGER;

-- The clients a batch cooker brought, charged the lower "own client" rate. A pair with
-- no row came through the Lab's Food showcase.
CREATE TABLE "chef_own_clients" (
    "chef_profile_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chef_own_clients_pkey" PRIMARY KEY ("chef_profile_id", "client_id")
);

CREATE INDEX "ix_chef_own_clients_client_id" ON "chef_own_clients"("client_id");

-- Restrict: no key from `users` cascades (accounts are archived, never deleted).
ALTER TABLE "chef_own_clients" ADD CONSTRAINT "fk_chef_own_clients_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "chef_own_clients" ADD CONSTRAINT "fk_chef_own_clients_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Names saved before the tiers had one. A name an admin chose is left alone.
UPDATE "platform_settings" SET "value" = jsonb_set("value", '{tier_1}', '"Pilote"')
  WHERE "key" = 'chef_tiers' AND "value"->>'tier_1' = 'Palier 1';
UPDATE "platform_settings" SET "value" = jsonb_set("value", '{tier_2}', '"Atelier"')
  WHERE "key" = 'chef_tiers' AND "value"->>'tier_2' = 'Palier 2';
UPDATE "platform_settings" SET "value" = jsonb_set("value", '{tier_3}', '"Master"')
  WHERE "key" = 'chef_tiers' AND "value"->>'tier_3' = 'Palier 3';
