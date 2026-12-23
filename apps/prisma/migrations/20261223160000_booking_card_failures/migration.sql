-- Carte refusée par la banque à la réservation d'une session.
--
-- La demande garde la trace du dernier échec (date et code Stripe) et de l'e-mail qui
-- invite à réessayer. Ajout de colonnes vides : aucune donnée n'est modifiée.
ALTER TABLE "bookings"
  ADD COLUMN IF NOT EXISTS "card_failed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "card_failure_code" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "card_retry_sent_at" TIMESTAMPTZ(6);
