-- The batch cooker deposits the RIB of their business (MajorD, 02/12): where Lab's Food
-- sends a manual transfer when the money does not go through Stripe. The IBAN is sealed
-- by the API (AES-256-GCM), the RIB file sits in the private KYC bucket.
CREATE TYPE "chef_bank_account_status" AS ENUM ('pending', 'verified', 'rejected');

CREATE TABLE "chef_bank_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "chef_profile_id" UUID NOT NULL,
    "holder_name" VARCHAR(140) NOT NULL,
    "iban_sealed" TEXT NOT NULL,
    "iban_last4" VARCHAR(4) NOT NULL,
    "iban_country" VARCHAR(2) NOT NULL,
    "bic" VARCHAR(11) NOT NULL,
    "document_path" VARCHAR(512) NOT NULL,
    "document_file_name" VARCHAR(255) NOT NULL,
    "document_mime_type" VARCHAR(120) NOT NULL,
    "document_size_bytes" INTEGER NOT NULL,
    "status" "chef_bank_account_status" NOT NULL DEFAULT 'pending',
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by_user_id" UUID,
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chef_bank_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_chef_bank_accounts_chef_profile_id" ON "chef_bank_accounts"("chef_profile_id");
CREATE INDEX "ix_chef_bank_accounts_status" ON "chef_bank_accounts"("status");

ALTER TABLE "chef_bank_accounts" ADD CONSTRAINT "fk_chef_bank_accounts_chef_profile" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
