-- A contest on one article of a ticket, not the whole line (MajorD, 01/12).
ALTER TABLE "grocery_lines" ADD COLUMN "contested_cents" INTEGER;
ALTER TABLE "grocery_lines" ADD COLUMN "upheld_cents" INTEGER;

-- Contests upheld before this change took the whole line off.
UPDATE "grocery_lines" SET "upheld_cents" = "amount_cents" WHERE "decision" = 'upheld';

ALTER TABLE "grocery_lines" ADD CONSTRAINT "ck_grocery_lines_contested_cents"
  CHECK ("contested_cents" IS NULL OR ("contested_cents" > 0 AND "contested_cents" <= "amount_cents"));
ALTER TABLE "grocery_lines" ADD CONSTRAINT "ck_grocery_lines_upheld_cents"
  CHECK ("upheld_cents" IS NULL OR ("upheld_cents" > 0 AND "upheld_cents" <= "amount_cents"));
