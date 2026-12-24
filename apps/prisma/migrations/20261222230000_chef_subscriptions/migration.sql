-- The batch cookers' subscriptions (MajorD, 22/12/2026): the plan chosen, its monthly
-- payments by card, a change waiting for its date, and the pause of the activity.
-- Adds only: no batch cooker is subscribed nor charged by this migration.

-- CreateEnum
CREATE TYPE "chef_subscription_plan" AS ENUM ('committed', 'monthly');

-- CreateEnum
CREATE TYPE "chef_subscription_charge_status" AS ENUM ('pending', 'processing', 'paid', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "chef_subscription_charge_kind" AS ENUM ('start', 'upgrade', 'renewal', 'resume');

-- AlterTable
ALTER TABLE "chef_profiles" ADD COLUMN "paused_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "chef_subscriptions" (
    "chef_profile_id" UUID NOT NULL,
    "plan" "chef_subscription_plan",
    "billed" BOOLEAN NOT NULL DEFAULT false,
    "price_ttc_cents" INTEGER,
    "vat_rate_bps" INTEGER,
    "anchor_at" TIMESTAMPTZ(6),
    "current_period_start" TIMESTAMPTZ(6),
    "current_period_end" TIMESTAMPTZ(6),
    "commitment_ends_at" TIMESTAMPTZ(6),
    "stripe_customer_id" VARCHAR(128),
    "stripe_payment_method_id" VARCHAR(128),
    "card_last4" VARCHAR(4),
    "scheduled_tier" "chef_tier",
    "scheduled_plan" "chef_subscription_plan",
    "scheduled_price_ttc_cents" INTEGER,
    "scheduled_at" TIMESTAMPTZ(6),
    "paused_tier" "chef_tier",
    "paused_online" BOOLEAN NOT NULL DEFAULT false,
    "paused_months_left" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chef_subscriptions_pkey" PRIMARY KEY ("chef_profile_id")
);

-- CreateTable
CREATE TABLE "chef_subscription_charges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "chef_profile_id" UUID NOT NULL,
    "kind" "chef_subscription_charge_kind" NOT NULL,
    "status" "chef_subscription_charge_status" NOT NULL DEFAULT 'pending',
    "tier" "chef_tier" NOT NULL,
    "plan" "chef_subscription_plan" NOT NULL,
    "monthly_ttc_cents" INTEGER NOT NULL,
    "credit_ttc_cents" INTEGER NOT NULL DEFAULT 0,
    "amount_ttc_cents" INTEGER NOT NULL,
    "vat_rate_bps" INTEGER NOT NULL,
    "commitment_months" INTEGER,
    "period_start" TIMESTAMPTZ(6),
    "period_end" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6),
    "failure_reason" TEXT,
    "stripe_payment_intent_id" VARCHAR(128),
    "checkout_session_id" VARCHAR(255),
    "paid_at" TIMESTAMPTZ(6),
    "invoice_number" VARCHAR(32),
    "invoice_snapshot" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chef_subscription_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ix_chef_subscriptions_current_period_end" ON "chef_subscriptions"("current_period_end");

-- CreateIndex
CREATE UNIQUE INDEX "uq_chef_subscription_charges_payment_intent" ON "chef_subscription_charges"("stripe_payment_intent_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_chef_subscription_charges_invoice_number" ON "chef_subscription_charges"("invoice_number");

-- CreateIndex
CREATE INDEX "ix_chef_subscription_charges_chef_status" ON "chef_subscription_charges"("chef_profile_id", "status");

-- AddForeignKey
ALTER TABLE "chef_subscriptions" ADD CONSTRAINT "fk_chef_subscriptions_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chef_subscription_charges" ADD CONSTRAINT "fk_chef_subscription_charges_chef_profile_id" FOREIGN KEY ("chef_profile_id") REFERENCES "chef_profiles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A month is charged once, and a batch cooker has one unpaid change at a time: a double
-- click or two replicas cannot charge twice.
CREATE UNIQUE INDEX "uq_chef_subscription_charges_renewal_period" ON "chef_subscription_charges"("chef_profile_id", "period_start") WHERE "kind" = 'renewal';
CREATE UNIQUE INDEX "uq_chef_subscription_charges_open_change" ON "chef_subscription_charges"("chef_profile_id") WHERE "kind" <> 'renewal' AND "status" IN ('pending', 'processing');
