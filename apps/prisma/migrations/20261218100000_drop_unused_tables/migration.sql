-- Tables que l'API ne lit ni n'écrit plus (inventaire du 18/12, MajorD) : restes de
-- la maquette de départ, ou tables remplacées au fil des évolutions.
--
--   admin_settings                    -> platform_settings
--   chat_threads, chat_messages       -> conversations, messages
--   kossam_orders, kossam_order_items -> Kossam, sorti de la console
--   service_zones                     -> zones du profil batch cooker
--   team_members                      -> jamais branchée
--   *_legacy (3)                      -> mises de côté par 20260920120000 et 20261011120000
--   availability_slots                -> chef_working_hours, chef_availability_exceptions, chef_time_blocks
--   formules                          -> service_offers
--   bookings.chef_user_id             -> bookings.provider_id
--
-- Garde : une table n'est supprimée que si elle est VIDE (admin_settings et formules :
-- si elles ne tiennent que les lignes de départ de 20250522130000_spec_domain), une
-- colonne que si elle n'a aucune valeur. Sinon elle reste en place et un NOTICE le dit : rien n'est
-- perdu, et la migration ne fait jamais échouer le démarrage de l'API. Une table
-- restée en place se supprime à la main après examen de son contenu.
--
-- bookings.formule_id reste : l'API le lit encore pour le prix des réservations de
-- démo. Seule sa clé étrangère part avec la table formules.

DO $$
DECLARE
  t text;
  n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'kossam_order_items', 'kossam_orders',
    'chat_messages', 'chat_threads',
    'application_documents_legacy', 'chef_applications_legacy',
    'contact_messages_legacy',
    'service_zones', 'team_members',
    'availability_slots'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    IF n = 0 THEN
      EXECUTE format('DROP TABLE public.%I', t);
      RAISE NOTICE 'Table % supprimée (vide).', t;
    ELSE
      RAISE NOTICE 'Table % conservée : % ligne(s).', t, n;
    END IF;
  END LOOP;

  -- admin_settings : 20250522130000_spec_domain y a inséré la ligne « default »,
  -- que rien ne lit (les réglages sont dans platform_settings). Supprimée si elle
  -- ne contient que cette ligne.
  IF to_regclass('public.admin_settings') IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.admin_settings WHERE id <> 'default';
    IF n = 0 THEN
      DROP TABLE public.admin_settings;
      RAISE NOTICE 'Table admin_settings supprimée (ligne de départ seulement).';
    ELSE
      RAISE NOTICE 'Table admin_settings conservée : % ligne(s) ajoutée(s).', n;
    END IF;
  END IF;

  -- formules : la même migration y a inséré les 4 forfaits de la maquette. La
  -- table part si aucune prestation n'y renvoie ; sinon elle reste, pour ne pas
  -- casser le prix de ces anciennes prestations.
  IF to_regclass('public.formules') IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.bookings WHERE formule_id IS NOT NULL;
    IF n = 0 THEN
      ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_formule_id_fkey;
      DROP TABLE public.formules;
      RAISE NOTICE 'Table formules supprimée (aucune prestation n''y renvoie).';
    ELSE
      RAISE NOTICE 'Table formules conservée : % prestation(s) y renvoient.', n;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'bookings' AND column_name = 'chef_user_id') THEN
    SELECT count(*) INTO n FROM public.bookings WHERE chef_user_id IS NOT NULL;
    IF n = 0 THEN
      ALTER TABLE public.bookings DROP COLUMN chef_user_id;
      RAISE NOTICE 'Colonne bookings.chef_user_id supprimée (vide).';
    ELSE
      RAISE NOTICE 'Colonne bookings.chef_user_id conservée : % valeur(s).', n;
    END IF;
  END IF;
END $$;
