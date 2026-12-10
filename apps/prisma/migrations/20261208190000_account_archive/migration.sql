-- Deleting an account archives it (MajorD 08/12, privacy policy « Durée de
-- conservation »): the users row stays, read-only, until the end of the legal
-- retention period, then it is anonymised. Nothing attached to it is deleted with it.

ALTER TABLE "users"
  ADD COLUMN "archived_email" VARCHAR(320),
  ADD COLUMN "retention_until" TIMESTAMPTZ(6),
  ADD COLUMN "anonymised_at" TIMESTAMPTZ(6);

-- Accounts already anonymised by the former deletion: their personal data is gone.
UPDATE "users" SET "anonymised_at" = "deleted_at"
WHERE "deleted_at" IS NOT NULL AND "full_name" IS NULL AND "email" LIKE '%@deleted.invalid';

-- No cascade from an account any more: a delete of a users row that still has
-- conversations, requests, reviews, profiles or URSSAF records is refused.

ALTER TABLE "chef_profiles" DROP CONSTRAINT "fk_chef_profiles_user_id";
ALTER TABLE "chef_profiles" ADD CONSTRAINT "fk_chef_profiles_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "client_profiles" DROP CONSTRAINT "client_profiles_user_id_fkey";
ALTER TABLE "client_profiles" ADD CONSTRAINT "client_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotes" DROP CONSTRAINT "quotes_client_id_fkey";
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "conversations" DROP CONSTRAINT "fk_conversations_client_id";
ALTER TABLE "conversations" ADD CONSTRAINT "fk_conversations_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "conversations" DROP CONSTRAINT "fk_conversations_support_user_id";
ALTER TABLE "conversations" ADD CONSTRAINT "fk_conversations_support_user_id" FOREIGN KEY ("support_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "conversation_participants" DROP CONSTRAINT "fk_conversation_participants_user_id";
ALTER TABLE "conversation_participants" ADD CONSTRAINT "fk_conversation_participants_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "urssaf_links" DROP CONSTRAINT "fk_urssaf_links_client_id";
ALTER TABLE "urssaf_links" ADD CONSTRAINT "fk_urssaf_links_client_id" FOREIGN KEY ("client_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "urssaf_client_dossiers" DROP CONSTRAINT "fk_urssaf_client_dossiers_user_id";
ALTER TABLE "urssaf_client_dossiers" ADD CONSTRAINT "fk_urssaf_client_dossiers_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "notifications" DROP CONSTRAINT "fk_notifications_user_id";
ALTER TABLE "notifications" ADD CONSTRAINT "fk_notifications_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "reviews" DROP CONSTRAINT "fk_reviews_author_id";
ALTER TABLE "reviews" ADD CONSTRAINT "fk_reviews_author_id" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
