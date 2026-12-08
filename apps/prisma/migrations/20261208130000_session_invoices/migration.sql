-- The invoice an admin uploads for a session while the platform does not invoice
-- itself (`INVOICING_MODE=upload`). One per booking.
--
-- Idempotent, like 20261102190000_payment_invoices: `migrate deploy` replays the file
-- from the top after a failure part-way through. Additive only.

-- CreateTable
CREATE TABLE IF NOT EXISTS "session_invoices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "booking_id" UUID NOT NULL,
    "invoice_number" VARCHAR(32) NOT NULL,
    "invoice_date" DATE NOT NULL,
    "amount_ttc_cents" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'EUR',
    "storage_path" VARCHAR(512) NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_session_invoices_booking_id" ON "session_invoices"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_session_invoices_invoice_number" ON "session_invoices"("invoice_number");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "session_invoices" ADD CONSTRAINT "fk_session_invoices_booking_id"
    FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
