-- Notifications du téléphone (site installé, puis application).
--
-- Un abonnement par téléphone. Les sessions gardent la date d'envoi de la confirmation et
-- du rappel de la veille, pour que chacun parte une seule fois.
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "endpoint" VARCHAR(1024) NOT NULL,
    "p256dh" VARCHAR(128) NOT NULL,
    "auth" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "pk_push_subscriptions" PRIMARY KEY ("id"),
    CONSTRAINT "fk_push_subscriptions_user_id" FOREIGN KEY ("user_id")
      REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "uq_push_subscriptions_endpoint" ON "push_subscriptions"("endpoint");
CREATE INDEX "ix_push_subscriptions_user_id" ON "push_subscriptions"("user_id", "created_at");

ALTER TABLE "bookings"
  ADD COLUMN IF NOT EXISTS "confirmed_push_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "eve_push_at" TIMESTAMPTZ(6);

-- Les sessions déjà confirmées ne sont pas annoncées une seconde fois.
UPDATE "bookings" SET "confirmed_push_at" = now() WHERE "status" <> 'pending';
