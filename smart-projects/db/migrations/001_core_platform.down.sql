-- Rollback for 001 + 002. DESTRUCTIVE: drops every SMART PROJECTS table and its data.
-- Take a backup first: pg_dump -n sp -Fc -f sp_backup.dump
BEGIN;
DROP SCHEMA IF EXISTS sp CASCADE;
DROP ROLE IF EXISTS sp_app;
COMMIT;
-- A full rollback also forgets which migrations were applied (db/scripts/migrate.sh records them here).
DROP TABLE IF EXISTS public.schema_migrations;
