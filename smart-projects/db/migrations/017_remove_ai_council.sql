-- SMART PROJECTS — 017 Remove the in-platform advisory council (decision of the owner, 2026-11-30).
-- The 15 advisors are consultation agents used while designing and building the product (kept in Claude Code:
-- .claude/agents/ at the repository root); they are not part of the platform.
-- Removes: the council's tables and functions from 013, its permissions (module ai_council) from the role template and
-- from every organisation's roles, and the 'ai_council' feature from the plans. Its data (runs, findings, approval
-- requests, notes) is deleted with the tables; nothing else depends on it.
-- Rollback: 017_remove_ai_council.down.sql restores the schema of 013, the permissions and the plan feature (not the data).
BEGIN;
SET search_path = sp, public;

-- 1. Permissions, in every organisation (the owner may change system roles; RLS needs each tenant in turn).
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    DELETE FROM sp.role_permissions WHERE permission_key LIKE 'ai\_council.%';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
DELETE FROM sp.system_role_matrix WHERE module = 'ai_council';
DELETE FROM sp.permissions WHERE key LIKE 'ai\_council.%';

-- 2. The plan feature.
UPDATE sp.plans SET features = array_remove(features, 'ai_council');

-- 3. The council's schema (013).
DROP TABLE IF EXISTS sp.approval_requests, sp.ai_findings, sp.ai_runs, sp.ai_memory, sp.ai_agent_settings CASCADE;
DROP FUNCTION IF EXISTS sp.ai_findings_guard(), sp.approval_requests_guard(), sp.ai_append_only(), sp.sign_in_alerts();

COMMIT;
