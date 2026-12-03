-- Public showcases (MajorD, 02/12): each listed batch cooker gets a stable slug,
-- assigned by the API the first time the profile is listed or read by its owner.
ALTER TABLE "chef_profiles" ADD COLUMN "public_slug" VARCHAR(80);
CREATE UNIQUE INDEX "uq_chef_profiles_public_slug" ON "chef_profiles"("public_slug");
