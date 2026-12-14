-- A free offer: a custom request written by the batch cooker, with its offer (MajorD, 14/12).
ALTER TABLE "quotes" ADD COLUMN "proposed_by_chef" BOOLEAN NOT NULL DEFAULT false;

-- The VAT inside an offer's client price, so every screen shows HT, VAT and TTC (MajorD rule).
ALTER TABLE "quote_offers" ADD COLUMN "vat_rate_bps" INTEGER;
ALTER TABLE "quote_offers" ADD COLUMN "vat_cents" INTEGER;
