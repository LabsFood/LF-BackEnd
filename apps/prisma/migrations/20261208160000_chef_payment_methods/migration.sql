-- Means of payment a batch cooker takes besides the card (MajorD, 08/12/2026).
-- On by default: every cook keeps what their clients were offered until they choose.
ALTER TABLE "chef_profiles"
  ADD COLUMN "cesu_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "immediate_advance_enabled" BOOLEAN NOT NULL DEFAULT true;
