-- Moving a prestation, lots 1 and 2 (MajorD 17/12): the kind of move, its reason,
-- and the menu freeze kept when a prestation moves after it set in.
ALTER TABLE "booking_reschedules"
  ADD COLUMN "kind" VARCHAR(8) NOT NULL DEFAULT 'standard',
  ADD COLUMN "reason" VARCHAR(8),
  ADD COLUMN "reason_note" VARCHAR(300),
  ADD CONSTRAINT "ck_booking_reschedules_kind" CHECK ("kind" IN ('standard', 'late')),
  ADD CONSTRAINT "ck_booking_reschedules_reason" CHECK (
    "reason" IS NULL OR "reason" IN ('health', 'family', 'travel', 'other')
  );

-- The team moves a prestation as often as needed (MajorD 17/12): its moves are kept
-- in the same history, by `admin`, already accepted.
ALTER TABLE "booking_reschedules" DROP CONSTRAINT "ck_booking_reschedules_role",
  ADD CONSTRAINT "ck_booking_reschedules_role" CHECK ("proposed_by_role" IN ('client', 'chef', 'admin'));

-- The limits count accepted moves per booking.
CREATE INDEX "ix_booking_reschedules_booking_accepted" ON "booking_reschedules"("booking_id")
  WHERE "status" = 'accepted';

ALTER TABLE "bookings" ADD COLUMN "menu_frozen_at" TIMESTAMPTZ(6);

-- The groceries hold follows a move (lot 2): released, then placed again at the new lock.
ALTER TABLE "grocery_runs" ADD COLUMN "hold_starts_at" TIMESTAMPTZ(6);
