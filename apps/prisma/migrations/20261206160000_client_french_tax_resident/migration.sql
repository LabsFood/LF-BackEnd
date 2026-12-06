-- Monaco (MajorD, 06/12/2026): a client living in Monaco who declares being fiscally
-- attached to France gets the immediate advance and CESU, like a home in France.
-- The date of the declaration is kept (null: not declared).
ALTER TABLE "client_profiles" ADD COLUMN "french_tax_resident_at" TIMESTAMPTZ(6);
