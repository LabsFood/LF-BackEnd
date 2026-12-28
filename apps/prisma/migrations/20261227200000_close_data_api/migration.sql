-- Supabase can serve every table of `public` over HTTP (Data API), to the roles `anon` and
-- `authenticated`, and grants them each new table by default. Nothing of ours uses it: the
-- fronts go through the API, which connects as the owner of the tables. The two roles lose
-- every right, now and on the tables to come, whether the Data API is on or off.
-- `service_role` (Storage) is untouched. Outside Supabase the roles do not exist: no-op.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    END IF;
  END LOOP;
END
$$;
