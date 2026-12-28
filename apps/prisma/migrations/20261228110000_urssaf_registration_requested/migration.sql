-- Console, URSSAF page (MajorD, 28/12): a registration asked by an admin has no
-- `urssaf_links` row for the job to find. Additive only.
ALTER TABLE "urssaf_client_dossiers"
  ADD COLUMN "registration_requested_at" TIMESTAMPTZ(6);
