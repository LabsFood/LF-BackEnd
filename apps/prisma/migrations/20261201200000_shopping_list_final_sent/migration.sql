-- The batch cooker sends the final version of the shopping list (MajorD, 01/12): once
-- sent, the list is frozen for both sides and becomes the reference of the groceries.
ALTER TABLE "shopping_lists" ADD COLUMN "final_sent_at" TIMESTAMPTZ(6);
