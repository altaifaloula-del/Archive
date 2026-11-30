-- Rollback of 014 only. Drops print settings and the report export log; earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.report_exports, sp.print_settings CASCADE;
DROP FUNCTION IF EXISTS sp.reports_append_only(), sp.print_settings_audit();
COMMIT;
