-- A batch cooker's proposal on one of their formules is accepted by the client before
-- it is confirmed, and paid after the session (MajorD, 15/12).
ALTER TABLE "bookings" ADD COLUMN "proposal_accept_by" TIMESTAMPTZ(6);
ALTER TABLE "bookings" ADD COLUMN "proposal_accepted_at" TIMESTAMPTZ(6);
