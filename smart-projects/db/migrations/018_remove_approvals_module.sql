-- SMART PROJECTS — 018 Remove the unused `approvals` permission module (owner's decision, 2026-11-30).
-- Its only screen and API were the advisory council's approval requests, removed by 017.
-- Approvals of purchase orders, payments, quotations, measurements… use each module's own `*.approve`
-- permission and are NOT affected.
-- Rollback: 018_remove_approvals_module.down.sql (restores the permissions and the system-role grants;
-- grants to custom roles are not recorded anywhere else — take a backup first).
BEGIN;
SET search_path = sp, public;

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    DELETE FROM sp.role_permissions WHERE permission_key LIKE 'approvals.%';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

DELETE FROM sp.system_role_matrix WHERE module = 'approvals';
DELETE FROM sp.permissions WHERE key LIKE 'approvals.%';

COMMIT;
