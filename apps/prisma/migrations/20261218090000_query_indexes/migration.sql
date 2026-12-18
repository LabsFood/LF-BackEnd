-- Index des requêtes réelles de l'API (MajorD 18/12). Chaque index ci-dessous sert
-- une requête qui tourne aujourd'hui (tâche planifiée, liste, compteur) ou une clé
-- étrangère dont la suppression ou la mise à jour de la ligne parente parcourait
-- toute la table enfant. Aucun index n'est posé « au cas où » : audit_log, écrit à
-- chaque action et jamais lu par son auteur, n'en reçoit pas.
--
-- Pas de CONCURRENTLY : Prisma joue le fichier en un seul envoi, et les tables sont
-- assez petites pour qu'un CREATE INDEX ordinaire ne bloque que quelques millisecondes.
-- IF NOT EXISTS : rejouable sans erreur sur une base où un index aurait été posé à la main.

-- ── bookings ───────────────────────────────────────────────────────────────────
-- Les tâches planifiées (rappels, gel du menu, courses, avis, prélèvement après
-- séance) et la console filtrent par statut puis par date de début.
CREATE INDEX IF NOT EXISTS "ix_bookings_status_starts_at" ON "bookings" ("status", "starts_at");

-- La liste de la console (GET /admin/bookings sans filtre) trie par début puis id.
CREATE INDEX IF NOT EXISTS "ix_bookings_starts_at_id" ON "bookings" ("starts_at", "id");

-- L'agenda du batch cooker et les prestations du client lisent leurs lignes triées
-- par date : (personne, début) remplace l'index sur la personne seule, qu'il couvre.
CREATE INDEX IF NOT EXISTS "ix_bookings_provider_starts_at" ON "bookings" ("provider_id", "starts_at");
DROP INDEX IF EXISTS "ix_bookings_chef_profile_id";
CREATE INDEX IF NOT EXISTS "ix_bookings_client_starts_at" ON "bookings" ("client_id", "starts_at");
DROP INDEX IF EXISTS "ix_bookings_client_id";

-- Clé étrangère en RESTRICT : supprimer une formule du batch cooker parcourait
-- toutes les prestations pour vérifier qu'aucune n'y renvoie.
CREATE INDEX IF NOT EXISTS "ix_bookings_service_offer_id" ON "bookings" ("service_offer_id");

-- Envoi du contrat (toutes les 5 minutes) : seules les prestations conclues dont le
-- mail n'est pas parti. Partiel, donc presque vide la plupart du temps.
CREATE INDEX IF NOT EXISTS "ix_bookings_contract_mail_due" ON "bookings" ("concluded_at")
  WHERE "contract_mail_sent_at" IS NULL AND "withdrawn_at" IS NULL;

-- Accusé de rétractation (même tâche).
CREATE INDEX IF NOT EXISTS "ix_bookings_withdrawal_ack_due" ON "bookings" ("withdrawn_at")
  WHERE "withdrawal_ack_sent_at" IS NULL;

-- ── notifications ──────────────────────────────────────────────────────────────
-- Le compteur de la cloche (non lues d'une personne) est lu à chaque page.
CREATE INDEX IF NOT EXISTS "ix_notifications_unread" ON "notifications" ("user_id")
  WHERE "read_at" IS NULL;

-- ── users ──────────────────────────────────────────────────────────────────────
-- Anonymisation quotidienne des comptes archivés dont la conservation est échue.
CREATE INDEX IF NOT EXISTS "ix_users_retention_due" ON "users" ("retention_until")
  WHERE "deleted_at" IS NOT NULL;

-- ── Clés étrangères sans index ─────────────────────────────────────────────────
-- Côté enfant d'une clé en CASCADE ou RESTRICT, ou lue par sa colonne.
CREATE INDEX IF NOT EXISTS "ix_menu_week_meals_meal_id" ON "menu_week_meals" ("meal_id");
CREATE INDEX IF NOT EXISTS "ix_message_attachments_conversation_id" ON "message_attachments" ("conversation_id");
CREATE INDEX IF NOT EXISTS "ix_quote_offers_chef_profile_id" ON "quote_offers" ("chef_profile_id");
CREATE INDEX IF NOT EXISTS "ix_quote_offer_dishes_menu_id" ON "quote_offer_dishes" ("menu_id");
CREATE INDEX IF NOT EXISTS "ix_urssaf_links_chef_profile_id" ON "urssaf_links" ("chef_profile_id");
CREATE INDEX IF NOT EXISTS "ix_grocery_lines_receipt_id" ON "grocery_lines" ("receipt_id");
CREATE INDEX IF NOT EXISTS "ix_grocery_disputes_payment_id" ON "grocery_disputes" ("payment_id");
CREATE INDEX IF NOT EXISTS "ix_reviews_author_id" ON "reviews" ("author_id");
