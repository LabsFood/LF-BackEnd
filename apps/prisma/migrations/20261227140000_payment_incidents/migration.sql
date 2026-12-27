-- Remboursements, reprises URSSAF et contestations bancaires (MajorD, 27/12) : ce qui est
-- reparti, la part reprise au batch cooker au prorata, et l'avoir à établir.
CREATE TABLE "payment_incidents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" VARCHAR(16) NOT NULL,
    "external_id" VARCHAR(255) NOT NULL,
    "payment_id" UUID,
    "chef_profile_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "reason" VARCHAR(255),
    "status" VARCHAR(16) NOT NULL DEFAULT 'closed',
    "chef_share_cents" INTEGER NOT NULL DEFAULT 0,
    "recovery_status" VARCHAR(16) NOT NULL DEFAULT 'none',
    "recovery_reference" VARCHAR(255),
    "credit_note_number" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "pk_payment_incidents" PRIMARY KEY ("id"),
    CONSTRAINT "ck_payment_incidents_kind" CHECK ("kind" IN ('refund', 'reprise', 'dispute')),
    CONSTRAINT "ck_payment_incidents_status" CHECK ("status" IN ('open', 'won', 'lost', 'closed')),
    CONSTRAINT "ck_payment_incidents_recovery" CHECK ("recovery_status" IN ('none', 'pending', 'recovered')),
    CONSTRAINT "fk_payment_incidents_payment_id" FOREIGN KEY ("payment_id")
      REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "fk_payment_incidents_chef_profile_id" FOREIGN KEY ("chef_profile_id")
      REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "uq_payment_incidents_external_id" ON "payment_incidents"("external_id");
CREATE INDEX "ix_payment_incidents_payment_id" ON "payment_incidents"("payment_id");
CREATE INDEX "ix_payment_incidents_chef_profile_id" ON "payment_incidents"("chef_profile_id");
