-- When the client accepted the registration (method 020 `APPAREILLAGE_VALIDE`): only a
-- session starting at or after it can go through the immediate advance.
ALTER TABLE "urssaf_client_dossiers"
  ADD COLUMN "transmission_since" TIMESTAMPTZ(6);
