-- Who bears a lost bank dispute, named by the team (MajorD, 27/12): `chef` or `platform`.
-- Null while they have not decided: Lab's Food advances the money until then.
ALTER TABLE "payment_incidents" ADD COLUMN IF NOT EXISTS "fault" VARCHAR(16);
