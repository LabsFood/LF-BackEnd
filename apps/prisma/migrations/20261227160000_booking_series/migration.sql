-- Sessions régulières (MajorD, 27/12/2026).
--
-- Une série garde un créneau chez un batch cooker, toutes les 1, 2 ou 4 semaines. Un
-- créneau gardé n'est pas une réservation : le client confirme chaque session, et c'est
-- alors une réservation comme les autres, reliée ici.
CREATE TABLE "booking_series" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "chef_profile_id" UUID NOT NULL,
    "service_offer_id" UUID NOT NULL,
    "every_weeks" INTEGER NOT NULL,
    "starts_on" DATE NOT NULL,
    "start_minute" INTEGER NOT NULL,
    "paused_until" DATE,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" VARCHAR(16),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "pk_booking_series" PRIMARY KEY ("id"),
    CONSTRAINT "fk_booking_series_client_id" FOREIGN KEY ("client_id")
      REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "fk_booking_series_chef_profile_id" FOREIGN KEY ("chef_profile_id")
      REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "fk_booking_series_service_offer_id" FOREIGN KEY ("service_offer_id")
      REFERENCES "service_offers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "ck_booking_series_every_weeks" CHECK ("every_weeks" IN (1, 2, 4)),
    CONSTRAINT "ck_booking_series_start_minute" CHECK ("start_minute" BETWEEN 0 AND 1439),
    CONSTRAINT "ck_booking_series_ended_by"
      CHECK ("ended_by" IN ('client', 'chef', 'admin', 'system'))
);
CREATE INDEX "ix_booking_series_client_id" ON "booking_series"("client_id", "ended_at");
CREATE INDEX "ix_booking_series_chef_profile_id" ON "booking_series"("chef_profile_id", "ended_at");

CREATE TABLE "booking_series_dates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "series_id" UUID NOT NULL,
    "chef_profile_id" UUID NOT NULL,
    -- Le jour prévu par le rythme : il ne bouge pas quand la date change.
    "planned_on" DATE NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "booking_id" UUID,
    -- Le client a été invité à confirmer, puis relancé : une seule fois chacun.
    "asked_at" TIMESTAMPTZ(6),
    "reminded_at" TIMESTAMPTZ(6),
    -- Le batch cooker a proposé cette date à la place d'une autre.
    "proposed_by_chef_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "pk_booking_series_dates" PRIMARY KEY ("id"),
    CONSTRAINT "fk_booking_series_dates_series_id" FOREIGN KEY ("series_id")
      REFERENCES "booking_series"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "fk_booking_series_dates_booking_id" FOREIGN KEY ("booking_id")
      REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
    CONSTRAINT "ck_booking_series_dates_status"
      CHECK ("status" IN ('held', 'confirmed', 'skipped', 'unavailable', 'released')),
    CONSTRAINT "ck_booking_series_dates_times" CHECK ("ends_at" > "starts_at"),
    -- Un même moment n'est jamais gardé pour deux clients du même batch cooker.
    CONSTRAINT "ex_booking_series_dates_no_overlap" EXCLUDE USING gist (
      "chef_profile_id" WITH =,
      tstzrange("starts_at", "ends_at") WITH &&
    ) WHERE ("status" = 'held')
);
CREATE UNIQUE INDEX "uq_booking_series_dates_planned" ON "booking_series_dates"("series_id", "planned_on");
CREATE UNIQUE INDEX "uq_booking_series_dates_booking_id" ON "booking_series_dates"("booking_id");
CREATE INDEX "ix_booking_series_dates_status" ON "booking_series_dates"("status", "starts_at");

