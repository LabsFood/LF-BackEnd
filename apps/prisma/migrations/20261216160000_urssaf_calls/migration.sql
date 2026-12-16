-- Where each client stands with URSSAF (method 020), without calling it again.
ALTER TABLE "urssaf_client_dossiers"
  ADD COLUMN "transmission_state" VARCHAR(16),
  ADD COLUMN "transmission_code" VARCHAR(64),
  ADD COLUMN "transmission_checked_at" TIMESTAMPTZ(6);

-- The journal of calls to URSSAF's API, without bodies.
CREATE TABLE "urssaf_calls" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mode" VARCHAR(16) NOT NULL,
    "operation" VARCHAR(8) NOT NULL,
    "method" VARCHAR(8) NOT NULL,
    "path" VARCHAR(64) NOT NULL,
    "http_status" INTEGER NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "error_code" VARCHAR(64),
    "error_message" VARCHAR(300),
    "duration_ms" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "urssaf_request_id" VARCHAR(64) NOT NULL,
    "correlation_id" VARCHAR(64),
    "user_id" UUID,
    "payment_ids" UUID[] DEFAULT ARRAY[]::UUID[],

    CONSTRAINT "urssaf_calls_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ix_urssaf_calls_at" ON "urssaf_calls"("at");
CREATE INDEX "ix_urssaf_calls_user" ON "urssaf_calls"("user_id", "at");
CREATE INDEX "ix_urssaf_calls_payments" ON "urssaf_calls" USING GIN ("payment_ids");
