-- Rollback of 010 only. Drops execution data (work orders, jobs, photos, handovers); earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.attachments, sp.handovers, sp.installation_checklist, sp.installation_jobs, sp.work_order_materials,
  sp.work_order_lines, sp.work_orders, sp.team_members, sp.teams, sp.execution_settings CASCADE;
DROP FUNCTION IF EXISTS sp.work_order_transition(), sp.work_order_insert(), sp.work_order_lines_guard(), sp.work_order_follow_lines(),
  sp.installation_jobs_guard(), sp.installation_checklist_guard(), sp.attachments_guard(), sp.attachments_no_update(),
  sp.audit_row_no_blobs(), sp.handovers_guard();
COMMIT;
