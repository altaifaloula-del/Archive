-- SMART PROJECTS — 018 rollback: restore the `approvals` permission module and its system-role grants (as in 002).
BEGIN;
SET search_path = sp, public;

INSERT INTO sp.permissions (key)
SELECT 'approvals.' || a FROM unnest(ARRAY['view','create','edit','delete','approve','export']) a ON CONFLICT DO NOTHING;

INSERT INTO sp.system_role_matrix (role_key, module, letters) VALUES
 ('tenant_admin','approvals','VA'),('executive','approvals','VA'),('project_manager','approvals','VA'),
 ('accountant','approvals','VA'),('auditor','approvals','V')
ON CONFLICT DO NOTHING;

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO sp.role_permissions (role_id, permission_key)
    SELECT r.id, 'approvals.' || a FROM sp.roles r JOIN sp.system_role_matrix m ON m.role_key = r.key AND m.module = 'approvals'
    CROSS JOIN LATERAL unnest(sp.letters_to_actions(m.letters)) a WHERE r.is_system
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

COMMIT;
