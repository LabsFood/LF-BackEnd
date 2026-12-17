-- Late cancellation fees paid by the client (CGV art. 16, MajorD 16/12 and 17/12).
ALTER TYPE "payment_purpose" ADD VALUE IF NOT EXISTS 'cancellation_fee';

CREATE TYPE "cancellation_charge_status" AS ENUM ('due', 'processing', 'paid', 'failed', 'waived');

CREATE TABLE "booking_cancellation_charges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "booking_id" UUID NOT NULL,
  "status" "cancellation_charge_status" NOT NULL DEFAULT 'due',
  "share_bps" INTEGER NOT NULL,
  "base_cents" INTEGER NOT NULL,
  "amount_ttc_cents" INTEGER NOT NULL,
  "vat_rate_bps" INTEGER NOT NULL,
  "amount_ht_cents" INTEGER NOT NULL,
  "amount_vat_cents" INTEGER NOT NULL,
  "cancelled_at" TIMESTAMPTZ(6) NOT NULL,
  "cancelled_by_user_id" UUID,
  "payment_id" UUID,
  "waived_at" TIMESTAMPTZ(6),
  "waived_by_user_id" UUID,
  "waived_reason" VARCHAR(500),
  "claimed_reason" VARCHAR(500),
  "hold_until" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "booking_cancellation_charges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_booking_cancellation_charges_share" CHECK ("share_bps" IN (5000, 10000)),
  CONSTRAINT "ck_booking_cancellation_charges_amounts" CHECK (
    "amount_ttc_cents" >= 0 AND "amount_ht_cents" + "amount_vat_cents" = "amount_ttc_cents"
  )
);

CREATE UNIQUE INDEX "uq_booking_cancellation_charges_booking_id" ON "booking_cancellation_charges"("booking_id");
CREATE UNIQUE INDEX "uq_booking_cancellation_charges_payment_id" ON "booking_cancellation_charges"("payment_id");
CREATE INDEX "ix_booking_cancellation_charges_status" ON "booking_cancellation_charges"("status");
-- The hourly job charges the fees whose 5 days for a proof ran out (art. 16.5).
CREATE INDEX "ix_booking_cancellation_charges_hold" ON "booking_cancellation_charges"("hold_until")
  WHERE "status" = 'due' AND "hold_until" IS NOT NULL;

ALTER TABLE "booking_cancellation_charges"
  ADD CONSTRAINT "fk_booking_cancellation_charges_booking_id" FOREIGN KEY ("booking_id")
    REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "fk_booking_cancellation_charges_payment_id" FOREIGN KEY ("payment_id")
    REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
