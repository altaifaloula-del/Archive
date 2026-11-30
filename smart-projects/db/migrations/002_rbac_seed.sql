-- SMART PROJECTS — 002 Permission catalogue, system roles (docs/03-rbac-matrix.md), tenant provisioning, auth lookup.
BEGIN;
SET search_path = sp, public;

-- Every module × action. Unused combinations are harmless; roles grant only what the matrix lists.
INSERT INTO sp.permissions (key)
SELECT m || '.' || a
FROM unnest(ARRAY['dashboard','projects','tasks','contacts','measurements','designs','catalog','quotations',
                  'procurement','purchase_orders','inventory','execution','finance','payments','warranty',
                  'documents','reports','ai_council','approvals','users','roles','settings','integrations','audit_log']) m,
     unnest(ARRAY['view','create','edit','delete','approve','export']) a;

-- The matrix as data: role, module, letters (V C E D A X). Kept in a table so the
-- provisioning function and the tests read the same source.
CREATE TABLE sp.system_role_matrix (
  role_key text NOT NULL,
  module   text NOT NULL,
  letters  text NOT NULL CHECK (letters ~ '^[VCEDAX]+$'),
  PRIMARY KEY (role_key, module)
);
CREATE TABLE sp.system_roles (
  key text PRIMARY KEY, name_ar text NOT NULL, name_en text NOT NULL, sort int NOT NULL
);

INSERT INTO sp.system_roles VALUES
 ('tenant_admin','مدير المستأجر','Tenant administrator',1),
 ('executive','الإدارة التنفيذية','Executive',2),
 ('project_manager','مدير مشروع','Project manager',3),
 ('designer','مصمم','Designer',4),
 ('surveyor','مسّاح / قياسات','Surveyor',5),
 ('estimator','مسعّر','Estimator',6),
 ('procurement_officer','مسؤول مشتريات','Procurement officer',7),
 ('storekeeper','أمين مستودع','Storekeeper',8),
 ('site_supervisor','مشرف موقع','Site supervisor',9),
 ('technician','فني','Technician',10),
 ('accountant','محاسب','Accountant',11),
 ('auditor','مدقق','Auditor',12),
 ('customer','عميل (بوابة)','Customer (portal)',13),
 ('supplier','مورد (بوابة)','Supplier (portal)',14);

INSERT INTO sp.system_role_matrix (role_key, module, letters) VALUES
 -- tenant_admin
 ('tenant_admin','dashboard','V'),('tenant_admin','projects','VCEDAX'),('tenant_admin','tasks','VCED'),
 ('tenant_admin','contacts','VCEDX'),('tenant_admin','measurements','VCEDAX'),('tenant_admin','designs','VCEDAX'),
 ('tenant_admin','catalog','VCEDX'),('tenant_admin','quotations','VCEDAX'),('tenant_admin','procurement','VCEDAX'),
 ('tenant_admin','purchase_orders','VCEDAX'),('tenant_admin','inventory','VCEDAX'),('tenant_admin','execution','VCEDAX'),
 ('tenant_admin','finance','VCEDAX'),('tenant_admin','payments','VCEAX'),('tenant_admin','warranty','VCEDAX'),
 ('tenant_admin','documents','VCEDX'),('tenant_admin','reports','VX'),('tenant_admin','ai_council','VC'),
 ('tenant_admin','approvals','VA'),('tenant_admin','users','VCED'),('tenant_admin','roles','VCED'),
 ('tenant_admin','settings','VCED'),('tenant_admin','integrations','VCED'),('tenant_admin','audit_log','VX'),
 -- executive
 ('executive','dashboard','VX'),('executive','projects','VAX'),('executive','tasks','V'),('executive','contacts','VX'),
 ('executive','measurements','V'),('executive','designs','V'),('executive','catalog','V'),('executive','quotations','VAX'),
 ('executive','procurement','VA'),('executive','purchase_orders','VAX'),('executive','inventory','VX'),('executive','execution','V'),
 ('executive','finance','VAX'),('executive','payments','VAX'),('executive','warranty','V'),('executive','documents','VX'),
 ('executive','reports','VX'),('executive','ai_council','VC'),('executive','approvals','VA'),('executive','users','V'),
 ('executive','roles','V'),('executive','settings','V'),('executive','integrations','V'),('executive','audit_log','VX'),
 -- project_manager
 ('project_manager','dashboard','V'),('project_manager','projects','VCEX'),('project_manager','tasks','VCED'),
 ('project_manager','contacts','VCE'),('project_manager','measurements','VA'),('project_manager','designs','VA'),
 ('project_manager','catalog','V'),('project_manager','quotations','VCE'),('project_manager','procurement','VC'),
 ('project_manager','purchase_orders','V'),('project_manager','inventory','V'),('project_manager','execution','VCEA'),
 ('project_manager','finance','V'),('project_manager','warranty','VCE'),('project_manager','documents','VCEX'),
 ('project_manager','reports','VX'),('project_manager','ai_council','VC'),('project_manager','approvals','VA'),
 -- designer
 ('designer','dashboard','V'),('designer','projects','V'),('designer','tasks','VE'),('designer','contacts','V'),
 ('designer','measurements','V'),('designer','designs','VCE'),('designer','catalog','V'),('designer','quotations','V'),
 ('designer','execution','V'),('designer','documents','VCE'),('designer','ai_council','VC'),
 -- surveyor
 ('surveyor','dashboard','V'),('surveyor','projects','V'),('surveyor','tasks','VE'),('surveyor','contacts','V'),
 ('surveyor','measurements','VCE'),('surveyor','designs','V'),('surveyor','catalog','V'),('surveyor','quotations','V'),
 ('surveyor','documents','VC'),('surveyor','ai_council','VC'),
 -- estimator
 ('estimator','dashboard','V'),('estimator','projects','V'),('estimator','tasks','V'),('estimator','contacts','VCE'),
 ('estimator','measurements','V'),('estimator','designs','V'),('estimator','catalog','VCE'),('estimator','quotations','VCEX'),
 ('estimator','procurement','V'),('estimator','inventory','V'),('estimator','finance','V'),('estimator','documents','VC'),
 ('estimator','reports','VX'),('estimator','ai_council','VC'),
 -- procurement_officer
 ('procurement_officer','dashboard','V'),('procurement_officer','projects','V'),('procurement_officer','tasks','V'),
 ('procurement_officer','contacts','VCE'),('procurement_officer','catalog','VCE'),('procurement_officer','procurement','VCEX'),
 ('procurement_officer','purchase_orders','VCEX'),('procurement_officer','inventory','V'),('procurement_officer','documents','VC'),
 ('procurement_officer','reports','VX'),('procurement_officer','ai_council','VC'),
 -- storekeeper
 ('storekeeper','dashboard','V'),('storekeeper','projects','V'),('storekeeper','tasks','V'),('storekeeper','contacts','V'),
 ('storekeeper','catalog','V'),('storekeeper','procurement','V'),('storekeeper','purchase_orders','V'),
 ('storekeeper','inventory','VCEX'),('storekeeper','execution','V'),('storekeeper','documents','VC'),
 ('storekeeper','reports','VX'),('storekeeper','ai_council','V'),
 -- site_supervisor
 ('site_supervisor','dashboard','V'),('site_supervisor','projects','V'),('site_supervisor','tasks','VCE'),
 ('site_supervisor','contacts','V'),('site_supervisor','measurements','VCE'),('site_supervisor','designs','V'),
 ('site_supervisor','catalog','V'),('site_supervisor','procurement','VC'),('site_supervisor','purchase_orders','V'),
 ('site_supervisor','inventory','V'),('site_supervisor','execution','VCE'),('site_supervisor','warranty','VCE'),
 ('site_supervisor','documents','VC'),('site_supervisor','reports','V'),('site_supervisor','ai_council','V'),
 -- technician
 ('technician','dashboard','V'),('technician','projects','V'),('technician','tasks','VE'),('technician','measurements','V'),
 ('technician','designs','V'),('technician','catalog','V'),('technician','execution','VE'),('technician','warranty','VE'),
 ('technician','documents','VC'),
 -- accountant
 ('accountant','dashboard','V'),('accountant','projects','VX'),('accountant','contacts','VX'),('accountant','catalog','V'),
 ('accountant','quotations','VX'),('accountant','procurement','V'),('accountant','purchase_orders','VX'),
 ('accountant','inventory','VX'),('accountant','finance','VCEX'),('accountant','payments','VCEX'),('accountant','warranty','V'),
 ('accountant','documents','VCX'),('accountant','reports','VX'),('accountant','ai_council','VC'),('accountant','approvals','VA'),
 -- auditor (read + export everywhere relevant, nothing else)
 ('auditor','dashboard','V'),('auditor','projects','VX'),('auditor','tasks','V'),('auditor','contacts','V'),
 ('auditor','measurements','V'),('auditor','designs','V'),('auditor','catalog','V'),('auditor','quotations','VX'),
 ('auditor','procurement','VX'),('auditor','purchase_orders','VX'),('auditor','inventory','VX'),('auditor','execution','V'),
 ('auditor','finance','VX'),('auditor','payments','VX'),('auditor','warranty','V'),('auditor','documents','VX'),
 ('auditor','reports','VX'),('auditor','ai_council','V'),('auditor','approvals','V'),('auditor','users','V'),
 ('auditor','roles','V'),('auditor','settings','V'),('auditor','integrations','V'),('auditor','audit_log','VX'),
 -- customer portal (row-level limits to own records enforced in the API)
 ('customer','dashboard','V'),('customer','projects','V'),('customer','contacts','E'),('customer','measurements','V'),
 ('customer','designs','VA'),('customer','quotations','VA'),('customer','execution','V'),('customer','finance','V'),
 ('customer','payments','V'),('customer','warranty','VC'),('customer','documents','V'),
 -- supplier portal
 ('supplier','dashboard','V'),('supplier','contacts','E'),('supplier','procurement','VC'),('supplier','purchase_orders','V'),
 ('supplier','finance','V'),('supplier','payments','V'),('supplier','documents','VC');

CREATE FUNCTION sp.letters_to_actions(letters text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT array_agg(CASE l WHEN 'V' THEN 'view' WHEN 'C' THEN 'create' WHEN 'E' THEN 'edit'
                          WHEN 'D' THEN 'delete' WHEN 'A' THEN 'approve' WHEN 'X' THEN 'export' END)
  FROM regexp_split_to_table(letters, '') l
$$;

-- Creates a tenant, its first company and branch, the 14 system roles, and the
-- admin user. Platform-only: not executable by sp_app.
CREATE FUNCTION sp.provision_tenant(p_tenant_name text, p_company_name_ar text,
                                    p_admin_email text, p_admin_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
DECLARE v_tenant uuid; v_user uuid; v_membership uuid; v_company uuid; v_admin_role uuid;
BEGIN
  INSERT INTO sp.tenants (name) VALUES (p_tenant_name) RETURNING id INTO v_tenant;
  PERFORM set_config('app.tenant_id', v_tenant::text, true);

  INSERT INTO sp.companies (name_ar) VALUES (p_company_name_ar) RETURNING id INTO v_company;
  INSERT INTO sp.branches (company_id, code, name_ar) VALUES (v_company, 'HQ', 'المركز الرئيسي');

  INSERT INTO sp.roles (key, name_ar, name_en, is_system)
  SELECT key, name_ar, name_en, true FROM sp.system_roles ORDER BY sort;

  INSERT INTO sp.role_permissions (role_id, permission_key)
  SELECT r.id, m.module || '.' || a
  FROM sp.system_role_matrix m
  JOIN sp.roles r ON r.key = m.role_key
  CROSS JOIN LATERAL unnest(sp.letters_to_actions(m.letters)) a;

  INSERT INTO sp.users (email, full_name) VALUES (p_admin_email, p_admin_name)
  ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
  RETURNING id INTO v_user;
  INSERT INTO sp.memberships (user_id) VALUES (v_user) RETURNING id INTO v_membership;

  SELECT id INTO v_admin_role FROM sp.roles WHERE key = 'tenant_admin';
  INSERT INTO sp.role_assignments (membership_id, role_id, scope_type) VALUES (v_membership, v_admin_role, 'tenant');

  INSERT INTO sp.project_types (key, name_ar, name_en, default_stages) VALUES
   ('general', 'عام', 'General',
    '["lead","measuring","designing","quoting","approved","procuring","executing","handover","closed"]');

  INSERT INTO sp.audit_log (actor_kind, action, entity, entity_id, after)
  VALUES ('system', 'provision', 'tenants', v_tenant, jsonb_build_object('name', p_tenant_name));
  RETURN v_tenant;
END $$;

-- Login: find a user and the tenants they can enter, before any tenant is selected.
CREATE FUNCTION sp.auth_lookup(p_email text)
RETURNS TABLE (user_id uuid, password_hash text, mfa_enabled boolean, tenant_id uuid, tenant_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, public AS $$
  SELECT u.id, u.password_hash, u.mfa_enabled, t.id, t.name
  FROM sp.users u
  JOIN sp.memberships m ON m.user_id = u.id AND m.is_active
  JOIN sp.tenants t ON t.id = m.tenant_id AND t.status = 'active'
  WHERE u.email = p_email AND u.is_active
$$;

-- SECURITY DEFINER functions run as the owner, who is also subject to FORCE RLS,
-- so they must set the tenant themselves (provision) or not depend on RLS tables
-- being filtered. auth_lookup reads across tenants by design and returns only the
-- caller's own memberships.
ALTER TABLE sp.memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sp.tenants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sp.users NO FORCE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION sp.provision_tenant(text,text,text,text) FROM PUBLIC, sp_app;
REVOKE ALL ON FUNCTION sp.auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sp.auth_lookup(text) TO sp_app;
GRANT SELECT ON sp.system_roles, sp.system_role_matrix TO sp_app;

COMMIT;
