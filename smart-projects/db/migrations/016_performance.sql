-- SMART PROJECTS — 016 Performance (found by the Phase 14 benchmark).
-- Adds a function and indexes only. Rollback: 016_performance.down.sql.
--
-- sp.can_project(permission, project) answers for ONE project; called for every row of a list it repeats the permission
-- lookup thousands of times (the dashboard took 1.5 s with 2 000 projects). sp.visible_projects(permission) returns the
-- set of projects the current user may see, computed once per statement, with exactly the same rules as has_permission:
-- a tenant-wide grant, or a grant on the project's company, branch or the project itself. Lists use
--   WHERE p.id IN (SELECT sp.visible_projects('projects.view'))
-- and single-record checks keep using sp.can_project. A database test asserts both agree for every scope.
BEGIN;
SET search_path = sp, public;

CREATE FUNCTION sp.visible_projects(p_permission text) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH g AS (
    SELECT DISTINCT ra.scope_type, ra.scope_id
    FROM sp.memberships m
    JOIN sp.role_assignments ra ON ra.tenant_id = m.tenant_id AND ra.membership_id = m.id
    JOIN sp.role_permissions rp ON rp.tenant_id = ra.tenant_id AND rp.role_id = ra.role_id
    WHERE m.user_id = sp.current_user_id() AND m.is_active AND m.tenant_id = sp.current_tenant() AND rp.permission_key = p_permission)
  SELECT p.id FROM sp.projects p JOIN sp.branches b ON b.id = p.branch_id
  WHERE EXISTS (SELECT 1 FROM g WHERE g.scope_type = 'tenant')
     OR EXISTS (SELECT 1 FROM g WHERE (g.scope_type = 'company' AND g.scope_id = b.company_id)
                                  OR (g.scope_type = 'branch'  AND g.scope_id = p.branch_id)
                                  OR (g.scope_type = 'project' AND g.scope_id = p.id))
$$;
GRANT EXECUTE ON FUNCTION sp.visible_projects(text) TO sp_app;

-- Indexes for the lists and dashboards measured by the benchmark.
CREATE INDEX IF NOT EXISTS projects_tenant_status ON sp.projects (tenant_id, status, due_date);
CREATE INDEX IF NOT EXISTS tasks_assignee ON sp.tasks (tenant_id, assignee_membership_id) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS tasks_open_due ON sp.tasks (tenant_id, project_id, due_date) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS quotations_project ON sp.quotations (tenant_id, project_id);
CREATE INDEX IF NOT EXISTS quotation_versions_quotation ON sp.quotation_versions (tenant_id, quotation_id, version DESC);
CREATE INDEX IF NOT EXISTS quotation_lines_version ON sp.quotation_lines (tenant_id, version_id);
CREATE INDEX IF NOT EXISTS openings_project ON sp.openings (tenant_id, project_id);
CREATE INDEX IF NOT EXISTS role_assignments_membership ON sp.role_assignments (tenant_id, membership_id);

COMMIT;
