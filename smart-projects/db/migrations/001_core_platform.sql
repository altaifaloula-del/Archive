-- SMART PROJECTS — 001 Core platform: tenants, org hierarchy, identity, RBAC, audit, project types, contacts, projects.
-- Run as the schema owner (sp_owner). The application connects as sp_app, which cannot bypass RLS.
-- Rollback: db/migrations/001_core_platform.down.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA sp;
SET search_path = sp, public;

-- ---------------------------------------------------------------------------
-- Request context. The API sets these with SET LOCAL inside each transaction.
-- An unset tenant yields NULL, so every RLS check fails closed.
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION sp.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION sp.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------------
-- Global tables (no tenant_id)
-- ---------------------------------------------------------------------------
CREATE TABLE sp.tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  plan        text NOT NULL DEFAULT 'trial' CHECK (plan IN ('trial','standard','professional','enterprise')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sp.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  full_name     text NOT NULL,
  locale        text NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar','en')),
  password_hash text,
  mfa_enabled   boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sp.permissions (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z_]+\.(view|create|edit|delete|approve|export)$'),
  module      text GENERATED ALWAYS AS (split_part(key, '.', 1)) STORED,
  action      text GENERATED ALWAYS AS (split_part(key, '.', 2)) STORED
);

-- ---------------------------------------------------------------------------
-- Tenant-scoped tables. Each has UNIQUE (tenant_id, id) so children reference
-- (tenant_id, parent_id): a row can never point at another tenant's row.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.companies (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  name_ar     text NOT NULL,
  name_en     text,
  vat_number  text,
  currency    char(3) NOT NULL DEFAULT 'SAR',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE sp.branches (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  company_id  uuid NOT NULL,
  code        text NOT NULL,
  name_ar     text NOT NULL,
  name_en     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, company_id, code),
  FOREIGN KEY (tenant_id, company_id) REFERENCES sp.companies(tenant_id, id)
);

CREATE TABLE sp.memberships (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  user_id     uuid NOT NULL REFERENCES sp.users(id),
  kind        text NOT NULL DEFAULT 'staff' CHECK (kind IN ('staff','customer','supplier')),
  contact_id  uuid,               -- portal users: the contact they act for (FK added below)
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  CHECK (kind = 'staff' OR contact_id IS NOT NULL)
);

CREATE TABLE sp.roles (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  key         text NOT NULL,
  name_ar     text NOT NULL,
  name_en     text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE sp.role_permissions (
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  role_id         uuid NOT NULL,
  permission_key  text NOT NULL REFERENCES sp.permissions(key),
  PRIMARY KEY (tenant_id, role_id, permission_key),
  FOREIGN KEY (tenant_id, role_id) REFERENCES sp.roles(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE sp.role_assignments (
  id             uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant(),
  membership_id  uuid NOT NULL,
  role_id        uuid NOT NULL,
  scope_type     text NOT NULL CHECK (scope_type IN ('tenant','company','branch','project')),
  scope_id       uuid,
  granted_by     uuid REFERENCES sp.users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope_type = 'tenant') = (scope_id IS NULL)),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES sp.memberships(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES sp.roles(tenant_id, id)
);
CREATE UNIQUE INDEX role_assignments_uniq
  ON sp.role_assignments (tenant_id, membership_id, role_id, scope_type, coalesce(scope_id, '00000000-0000-0000-0000-000000000000'));

CREATE TABLE sp.project_types (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  key                   text NOT NULL,
  name_ar               text NOT NULL,
  name_en               text NOT NULL,
  default_stages        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(default_stages) = 'array'),
  custom_fields_schema  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields_schema) = 'object'),
  is_active             boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE sp.contacts (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  kind        text NOT NULL CHECK (kind IN ('customer','supplier','contractor','engineer','designer','consultant','employee','other')),
  name        text NOT NULL,
  company_name text,
  phone       text,
  email       citext,
  vat_number  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

ALTER TABLE sp.memberships
  ADD FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id);

CREATE TABLE sp.projects (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id          uuid NOT NULL DEFAULT sp.current_tenant(),
  branch_id          uuid NOT NULL,
  project_type_id    uuid NOT NULL,
  client_contact_id  uuid,
  code               text NOT NULL,
  name               text NOT NULL,
  status             text NOT NULL DEFAULT 'lead'
                     CHECK (status IN ('lead','measuring','designing','quoting','approved','procuring','executing','handover','closed','cancelled')),
  start_date         date,
  due_date           date,
  budget             numeric(16,2) CHECK (budget >= 0),
  custom_fields      jsonb NOT NULL DEFAULT '{}',
  created_by         uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sp.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, project_type_id) REFERENCES sp.project_types(tenant_id, id),
  FOREIGN KEY (tenant_id, client_contact_id) REFERENCES sp.contacts(tenant_id, id)
);

CREATE TRIGGER companies_touch BEFORE UPDATE ON sp.companies FOR EACH ROW EXECUTE FUNCTION sp.touch_updated_at();
CREATE TRIGGER branches_touch  BEFORE UPDATE ON sp.branches  FOR EACH ROW EXECUTE FUNCTION sp.touch_updated_at();
CREATE TRIGGER contacts_touch  BEFORE UPDATE ON sp.contacts  FOR EACH ROW EXECUTE FUNCTION sp.touch_updated_at();
CREATE TRIGGER projects_touch  BEFORE UPDATE ON sp.projects  FOR EACH ROW EXECUTE FUNCTION sp.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Audit log: append-only. Updates and deletes are rejected for every role,
-- including the table owner (the trigger fires regardless of RLS).
-- ---------------------------------------------------------------------------
CREATE TABLE sp.audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid DEFAULT sp.current_user_id(),
  actor_kind     text NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user','ai_agent','system','integration')),
  action         text NOT NULL,
  entity         text NOT NULL,
  entity_id      uuid,
  before         jsonb,
  after          jsonb
);
CREATE INDEX audit_log_entity ON sp.audit_log (tenant_id, entity, entity_id);

CREATE FUNCTION sp.audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege'; END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON sp.audit_log
  FOR EACH ROW EXECUTE FUNCTION sp.audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON sp.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION sp.audit_log_immutable();

-- Generic row audit for sensitive tables.
CREATE FUNCTION sp.audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j jsonb;
BEGIN
  j := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  INSERT INTO sp.audit_log (tenant_id, action, entity, entity_id, before, after)
  VALUES ((j->>'tenant_id')::uuid, lower(TG_OP), TG_TABLE_NAME,
          coalesce(j->>'id', j->>'role_id')::uuid,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'password_hash' END,
          CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'password_hash' END);
  RETURN NULL;
END $$;

CREATE TRIGGER role_assignments_audit AFTER INSERT OR UPDATE OR DELETE ON sp.role_assignments FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER role_permissions_audit AFTER INSERT OR DELETE ON sp.role_permissions FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER roles_audit            AFTER INSERT OR UPDATE OR DELETE ON sp.roles FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER projects_audit         AFTER INSERT OR UPDATE OR DELETE ON sp.projects FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

-- ---------------------------------------------------------------------------
-- Row-Level Security: every tenant-scoped table, forced even for the owner.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','branches','memberships','roles','role_permissions',
                           'role_assignments','project_types','contacts','projects','audit_log']
  LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I
                     USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
  END LOOP;
END $$;

-- Users: visible only to tenants they belong to (or to themselves). Login lookup by
-- email happens before a tenant is known, through sp.auth_lookup (SECURITY DEFINER, migration 002).
ALTER TABLE sp.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sp.users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_visible ON sp.users FOR SELECT
  USING (id = sp.current_user_id()
         OR EXISTS (SELECT 1 FROM sp.memberships m WHERE m.user_id = users.id));
CREATE POLICY users_update_self ON sp.users FOR UPDATE
  USING (id = sp.current_user_id()) WITH CHECK (id = sp.current_user_id());
CREATE POLICY users_insert ON sp.users FOR INSERT WITH CHECK (true);

-- Tenants: an app session sees only its own tenant row.
ALTER TABLE sp.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE sp.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY own_tenant ON sp.tenants USING (id = sp.current_tenant());

-- ---------------------------------------------------------------------------
-- Permission check used by the API (and by AI tools, with the caller's user id).
-- scope: the record's company / branch / project; a tenant-wide grant covers all.
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.has_permission(p_user uuid, p_permission text,
                                  p_company uuid DEFAULT NULL, p_branch uuid DEFAULT NULL, p_project uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM sp.memberships m
    JOIN sp.role_assignments ra ON ra.tenant_id = m.tenant_id AND ra.membership_id = m.id
    JOIN sp.role_permissions rp ON rp.tenant_id = ra.tenant_id AND rp.role_id = ra.role_id
    WHERE m.user_id = p_user AND m.is_active
      AND m.tenant_id = sp.current_tenant()
      AND rp.permission_key = p_permission
      AND (   ra.scope_type = 'tenant'
           OR (ra.scope_type = 'company' AND ra.scope_id = p_company)
           OR (ra.scope_type = 'branch'  AND ra.scope_id = p_branch)
           OR (ra.scope_type = 'project' AND ra.scope_id = p_project))
  )
$$;

-- ---------------------------------------------------------------------------
-- Application role: least privilege, no DELETE on audit_log, no DDL.
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sp_app') THEN
    CREATE ROLE sp_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA sp TO sp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sp TO sp_app;
REVOKE UPDATE, DELETE, TRUNCATE ON sp.audit_log FROM sp_app;
REVOKE INSERT, UPDATE, DELETE ON sp.permissions FROM sp_app;
REVOKE INSERT, DELETE ON sp.tenants FROM sp_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sp TO sp_app;

COMMIT;
