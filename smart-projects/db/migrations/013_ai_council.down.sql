-- Rollback of 013 only. Drops the council's runs, findings, approval requests, memory and settings; earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.approval_requests, sp.ai_findings, sp.ai_runs, sp.ai_memory, sp.ai_agent_settings CASCADE;
DROP FUNCTION IF EXISTS sp.ai_findings_guard(), sp.approval_requests_guard(), sp.ai_append_only(), sp.sign_in_alerts();
COMMIT;
