-- Rollback of 016 only (a function and indexes; no data).
BEGIN;
DROP FUNCTION IF EXISTS sp.visible_projects(text);
DROP INDEX IF EXISTS sp.projects_tenant_status, sp.tasks_assignee, sp.tasks_open_due, sp.quotations_project, sp.quotation_versions_quotation,
  sp.quotation_lines_version, sp.openings_project, sp.role_assignments_membership;
COMMIT;
