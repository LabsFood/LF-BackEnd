-- The invoice an admin uploads for a month of subscription, and the monthly statement of
-- the batch cookers (MajorD, 22/12/2026). Adds only.

-- AlterTable
ALTER TABLE "chef_subscription_charges"
  ADD COLUMN "invoice_storage_path" VARCHAR(512),
  ADD COLUMN "invoice_date" DATE,
  ADD COLUMN "invoice_uploaded_by_id" UUID,
  ADD COLUMN "invoice_uploaded_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "ix_chef_subscription_charges_paid_at" ON "chef_subscription_charges"("paid_at");

-- CreateTable
CREATE TABLE "chef_monthly_statements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "chef_profile_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "snapshot" JSONB NOT NULL,
    "emailed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chef_monthly_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_chef_monthly_statements_chef_month" ON "chef_monthly_statements"("chef_profile_id", "month");

-- AddForeignKey
ALTER TABLE "chef_monthly_statements" ADD CONSTRAINT "fk_chef_monthly_statements_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
