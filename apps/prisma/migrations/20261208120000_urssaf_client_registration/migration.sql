-- URSSAF API (sandbox / live): the client's `idClient`, returned by method 010.
-- Replayable: additive columns and index only.
ALTER TABLE "urssaf_client_dossiers"
    ADD COLUMN IF NOT EXISTS "urssaf_client_id" VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "registered_at" TIMESTAMPTZ(6);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_urssaf_client_dossiers_urssaf_client_id"
    ON "urssaf_client_dossiers" ("urssaf_client_id");
