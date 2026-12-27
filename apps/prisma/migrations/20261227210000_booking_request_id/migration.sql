-- The id the screen gives a booking (27/12): sent twice because the answer was lost, it
-- makes one booking. Null on the rows before it, and for a caller that sends none.
ALTER TABLE "bookings" ADD COLUMN "request_id" UUID;
CREATE UNIQUE INDEX "uq_bookings_client_id_request_id" ON "bookings"("client_id", "request_id");
