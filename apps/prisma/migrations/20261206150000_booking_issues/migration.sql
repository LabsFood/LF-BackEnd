-- What a batch cooker reports about a prestation whose date has passed (MajorD,
-- 06/12): done but not recorded, client absent, could not come, client wants to
-- cancel, other. The team reads the open ones in the console and decides.

-- CreateTable
CREATE TABLE "booking_issues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "booking_id" UUID NOT NULL,
    "reported_by_user_id" UUID,
    "reason" VARCHAR(24) NOT NULL,
    "details" TEXT,
    "resolution" VARCHAR(12),
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_issues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_booking_issues_reason" CHECK (
      "reason" IN ('done_not_recorded', 'client_absent', 'chef_absent', 'client_wants_cancel', 'other')
    ),
    CONSTRAINT "ck_booking_issues_resolution" CHECK (
      "resolution" IS NULL OR "resolution" IN ('completed', 'cancelled', 'dismissed')
    )
);

-- CreateIndex: the console lists the open ones, newest first.
CREATE INDEX "ix_booking_issues_resolved_at_created_at" ON "booking_issues"("resolved_at", "created_at");

-- CreateIndex
CREATE INDEX "ix_booking_issues_booking_id" ON "booking_issues"("booking_id");

-- AddForeignKey
ALTER TABLE "booking_issues" ADD CONSTRAINT "fk_booking_issues_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
