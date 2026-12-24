-- Promo codes, referral and gift cards (MajorD, 18/12 and 23/12/2026). Additive only.

-- CreateEnum
CREATE TYPE "promo_code_kind" AS ENUM ('percent', 'amount', 'commission');

-- CreateEnum
CREATE TYPE "promo_code_audience" AS ENUM ('new_clients', 'all_clients', 'new_chefs');

-- CreateEnum
CREATE TYPE "referral_status" AS ENUM ('pending', 'settled');

-- CreateEnum
CREATE TYPE "discount_side" AS ENUM ('client', 'chef');

-- CreateEnum
CREATE TYPE "discount_source" AS ENUM ('campaign', 'referral_referee', 'referral_sponsor');

-- CreateEnum
CREATE TYPE "gift_card_status" AS ENUM ('pending', 'active', 'refunded', 'abandoned');

-- CreateEnum
CREATE TYPE "gift_card_movement_kind" AS ENUM ('added', 'spent', 'returned', 'refunded', 'expired');

-- AlterEnum
ALTER TYPE "payment_method" ADD VALUE 'carte_cadeau';

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "commission_relief_bps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "discount_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "chef_applications" ADD COLUMN     "referral_code" VARCHAR(24);

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "gift_card_id" UUID;

-- AlterTable
ALTER TABLE "chef_payouts" ADD COLUMN     "discount_ht_cents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "promo_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(24) NOT NULL,
    "kind" "promo_code_kind" NOT NULL,
    "value" INTEGER NOT NULL,
    "min_order_cents" INTEGER,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "max_uses" INTEGER NOT NULL,
    "max_per_person" INTEGER,
    "audience" "promo_code_audience" NOT NULL,
    "city" VARCHAR(120),
    "chef_profile_id" UUID,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "stopped_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_codes" (
    "user_id" UUID NOT NULL,
    "code" VARCHAR(24) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_codes_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sponsor_user_id" UUID NOT NULL,
    "sponsor_role" "user_role" NOT NULL,
    "referee_user_id" UUID NOT NULL,
    "referee_role" "user_role" NOT NULL,
    "referee_bps" INTEGER NOT NULL,
    "sponsor_bps" INTEGER NOT NULL,
    "booking_id" UUID,
    "status" "referral_status" NOT NULL DEFAULT 'pending',
    "settled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "code_grants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "side" "discount_side" NOT NULL,
    "source" "discount_source" NOT NULL,
    "kind" "promo_code_kind" NOT NULL,
    "value" INTEGER NOT NULL,
    "promo_code_id" UUID,
    "referral_id" UUID,
    "granted_by_user_id" UUID,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_discounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "booking_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "side" "discount_side" NOT NULL,
    "source" "discount_source" NOT NULL,
    "kind" "promo_code_kind" NOT NULL,
    "value" INTEGER NOT NULL,
    "code" VARCHAR(24),
    "amount_cents" INTEGER NOT NULL,
    "promo_code_id" UUID,
    "referral_id" UUID,
    "grant_id" UUID,
    "newcomer" BOOLEAN NOT NULL DEFAULT false,
    "applied_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMPTZ(6),

    CONSTRAINT "booking_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gift_cards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code_hash" VARCHAR(64) NOT NULL,
    "code_last4" VARCHAR(4) NOT NULL,
    "code_renewed_at" TIMESTAMPTZ(6),
    "status" "gift_card_status" NOT NULL DEFAULT 'pending',
    "amount_cents" INTEGER NOT NULL,
    "balance_cents" INTEGER NOT NULL DEFAULT 0,
    "vat_rate_bps" INTEGER NOT NULL,
    "buyer_name" VARCHAR(120) NOT NULL,
    "buyer_email" VARCHAR(320),
    "recipient_name" VARCHAR(120) NOT NULL,
    "recipient_email" VARCHAR(320) NOT NULL,
    "message" VARCHAR(400),
    "send_on" DATE,
    "sent_at" TIMESTAMPTZ(6),
    "activated_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "expiry_reminder_sent_at" TIMESTAMPTZ(6),
    "receipt_sent_at" TIMESTAMPTZ(6),
    "owner_user_id" UUID,
    "attached_at" TIMESTAMPTZ(6),
    "issued_by_user_id" UUID,
    "checkout_session_id" VARCHAR(255),
    "stripe_payment_intent_id" VARCHAR(128),
    "refunded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gift_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gift_card_movements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "gift_card_id" UUID NOT NULL,
    "kind" "gift_card_movement_kind" NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "booking_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gift_card_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "code_attempts" (
    "subject" VARCHAR(80) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "first_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blocked_until" TIMESTAMPTZ(6),

    CONSTRAINT "code_attempts_pkey" PRIMARY KEY ("subject")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_promo_codes_code" ON "promo_codes"("code");

-- CreateIndex
CREATE INDEX "ix_promo_codes_chef_profile_id" ON "promo_codes"("chef_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_referral_codes_code" ON "referral_codes"("code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_referrals_referee_user_id" ON "referrals"("referee_user_id");

-- CreateIndex
CREATE INDEX "ix_referrals_booking_id" ON "referrals"("booking_id");

-- CreateIndex
CREATE INDEX "ix_referrals_sponsor_user_id" ON "referrals"("sponsor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "ix_referrals_status" ON "referrals"("status");

-- CreateIndex
CREATE INDEX "ix_code_grants_user_side_used" ON "code_grants"("user_id", "side", "used_at");

-- CreateIndex
CREATE INDEX "ix_code_grants_promo_code_id" ON "code_grants"("promo_code_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_code_grants_referral_source" ON "code_grants"("referral_id", "source");

-- CreateIndex
CREATE INDEX "ix_booking_discounts_booking_id" ON "booking_discounts"("booking_id");

-- CreateIndex
CREATE INDEX "ix_booking_discounts_user_id" ON "booking_discounts"("user_id");

-- CreateIndex
CREATE INDEX "ix_booking_discounts_promo_code_id" ON "booking_discounts"("promo_code_id");

-- CreateIndex
CREATE INDEX "ix_booking_discounts_referral_id" ON "booking_discounts"("referral_id");

-- CreateIndex
CREATE INDEX "ix_booking_discounts_grant_id" ON "booking_discounts"("grant_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_gift_cards_code_hash" ON "gift_cards"("code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "uq_gift_cards_checkout_session_id" ON "gift_cards"("checkout_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_gift_cards_payment_intent_id" ON "gift_cards"("stripe_payment_intent_id");

-- CreateIndex
CREATE INDEX "ix_gift_cards_owner_user_id" ON "gift_cards"("owner_user_id");

-- CreateIndex
CREATE INDEX "ix_gift_cards_status_expires_at" ON "gift_cards"("status", "expires_at");

-- CreateIndex
CREATE INDEX "ix_gift_card_movements_card_created" ON "gift_card_movements"("gift_card_id", "created_at");

-- CreateIndex
CREATE INDEX "ix_gift_card_movements_booking_id" ON "gift_card_movements"("booking_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "fk_payments_gift_card_id" FOREIGN KEY ("gift_card_id") REFERENCES "gift_cards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_codes" ADD CONSTRAINT "fk_promo_codes_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_codes" ADD CONSTRAINT "fk_referral_codes_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "fk_referrals_sponsor_user_id" FOREIGN KEY ("sponsor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "fk_referrals_referee_user_id" FOREIGN KEY ("referee_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "fk_referrals_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_grants" ADD CONSTRAINT "fk_code_grants_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_grants" ADD CONSTRAINT "fk_code_grants_promo_code_id" FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_grants" ADD CONSTRAINT "fk_code_grants_referral_id" FOREIGN KEY ("referral_id") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_discounts" ADD CONSTRAINT "fk_booking_discounts_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_discounts" ADD CONSTRAINT "fk_booking_discounts_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_discounts" ADD CONSTRAINT "fk_booking_discounts_promo_code_id" FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_discounts" ADD CONSTRAINT "fk_booking_discounts_referral_id" FOREIGN KEY ("referral_id") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_discounts" ADD CONSTRAINT "fk_booking_discounts_grant_id" FOREIGN KEY ("grant_id") REFERENCES "code_grants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_cards" ADD CONSTRAINT "fk_gift_cards_owner_user_id" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_card_movements" ADD CONSTRAINT "fk_gift_card_movements_gift_card_id" FOREIGN KEY ("gift_card_id") REFERENCES "gift_cards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_card_movements" ADD CONSTRAINT "fk_gift_card_movements_booking_id" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Not expressible in schema.prisma: do not drop them to « reconcile » it.
ALTER TABLE "gift_cards" ADD CONSTRAINT "ck_gift_cards_balance" CHECK ("balance_cents" BETWEEN 0 AND "amount_cents");
ALTER TABLE "promo_codes" ADD CONSTRAINT "ck_promo_codes_used" CHECK ("used_count" >= 0);
ALTER TABLE "bookings" ADD CONSTRAINT "ck_bookings_discount" CHECK ("discount_cents" >= 0 AND "commission_relief_bps" BETWEEN 0 AND 10000);
-- One live reduction per booking and side: a double click never stacks two codes.
CREATE UNIQUE INDEX "uq_booking_discounts_live" ON "booking_discounts"("booking_id", "side") WHERE "released_at" IS NULL;
