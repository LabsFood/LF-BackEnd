-- Links between tables that had no index of their own: deleting or reading by the other
-- side read the whole table.
CREATE INDEX IF NOT EXISTS "ix_meals_imported_from_id" ON "meals" ("imported_from_id");
CREATE INDEX IF NOT EXISTS "ix_payments_gift_card_id" ON "payments" ("gift_card_id");
CREATE INDEX IF NOT EXISTS "ix_booking_meals_meal_id_recipe_version" ON "booking_meals" ("meal_id", "recipe_version");
CREATE INDEX IF NOT EXISTS "ix_cesu_settlements_confirmed_by_user_id" ON "cesu_settlements" ("confirmed_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_chef_applications_decided_by_user_id" ON "chef_applications" ("decided_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_chef_documents_decided_by_user_id" ON "chef_documents" ("decided_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_audit_log_actor_user_id" ON "audit_log" ("actor_user_id");
CREATE INDEX IF NOT EXISTS "ix_messages_sender_user_id" ON "messages" ("sender_user_id");
CREATE INDEX IF NOT EXISTS "ix_message_attachments_uploader_user_id" ON "message_attachments" ("uploader_user_id");
CREATE INDEX IF NOT EXISTS "ix_contact_message_replies_sent_by_user_id" ON "contact_message_replies" ("sent_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_booking_reschedules_proposed_by_user_id" ON "booking_reschedules" ("proposed_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_catalog_ingredients_created_by_user_id" ON "catalog_ingredients" ("created_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_catalog_ingredients_reviewed_by_user_id" ON "catalog_ingredients" ("reviewed_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_catalog_ingredients_merged_into_id" ON "catalog_ingredients" ("merged_into_id");
CREATE INDEX IF NOT EXISTS "ix_reviews_moderated_by_user_id" ON "reviews" ("moderated_by_user_id");
CREATE INDEX IF NOT EXISTS "ix_meal_plans_service_offer_id" ON "meal_plans" ("service_offer_id");
CREATE INDEX IF NOT EXISTS "ix_booking_series_service_offer_id" ON "booking_series" ("service_offer_id");
