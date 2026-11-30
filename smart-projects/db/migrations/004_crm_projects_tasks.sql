-- SMART PROJECTS — 004 CRM (contacts, interactions, follow-ups), projects (numbering, sector stages,
-- stage history, lifecycle status, scoped access helper), tasks (Kanban, Gantt, dependencies).
BEGIN;
SET search_path = sp, public;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- Document numbering: gap-free per tenant, document type and year (row lock).
-- ---------------------------------------------------------------------------
CREATE TABLE sp.document_sequences (
  tenant_id  uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  doc_type   text NOT NULL,
  year       int  NOT NULL,
  next_no    int  NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, doc_type, year)
);

CREATE FUNCTION sp.next_number(p_doc_type text, p_prefix text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v_year int := extract(year FROM now())::int; v_no int;
BEGIN
  INSERT INTO sp.document_sequences (doc_type, year, next_no) VALUES (p_doc_type, v_year, 2)
  ON CONFLICT (tenant_id, doc_type, year) DO UPDATE SET next_no = sp.document_sequences.next_no + 1
  RETURNING next_no - 1 INTO v_no;
  RETURN format('%s-%s-%s', p_prefix, v_year, lpad(v_no::text, 4, '0'));
END $$;

-- "Today" in the business time zone (servers run in UTC; Riyadh is UTC+3, so near midnight
-- the UTC date would mark work late a day early). Per-tenant time zones can override app.timezone.
CREATE FUNCTION sp.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE coalesce(nullif(current_setting('app.timezone', true), ''), 'Asia/Riyadh'))::date
$$;
GRANT EXECUTE ON FUNCTION sp.today() TO sp_app;

-- ---------------------------------------------------------------------------
-- Contacts (CRM)
-- ---------------------------------------------------------------------------
ALTER TABLE sp.contacts
  ADD COLUMN city        text,
  ADD COLUMN address     text,
  ADD COLUMN cr_number   text,
  ADD COLUMN notes       text,
  ADD COLUMN is_active   boolean NOT NULL DEFAULT true,
  ADD COLUMN created_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id);
CREATE INDEX contacts_search ON sp.contacts USING gin ((name || ' ' || coalesce(company_name, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(email::text, '')) gin_trgm_ops);
CREATE INDEX contacts_kind ON sp.contacts (tenant_id, kind);

CREATE TABLE sp.contact_interactions (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  contact_id      uuid NOT NULL,
  project_id      uuid,
  kind            text NOT NULL CHECK (kind IN ('call','visit','whatsapp','email','meeting','note')),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  summary         text NOT NULL CHECK (length(summary) BETWEEN 1 AND 4000),
  follow_up_at    timestamptz,
  follow_up_done  boolean NOT NULL DEFAULT false,
  created_by      uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE SET NULL (project_id)
);
CREATE INDEX interactions_contact ON sp.contact_interactions (tenant_id, contact_id, occurred_at DESC);
CREATE INDEX interactions_follow_up ON sp.contact_interactions (tenant_id, follow_up_at) WHERE NOT follow_up_done AND follow_up_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Projects: lifecycle status (general) + stage (from the sector's project type).
-- ---------------------------------------------------------------------------
ALTER TABLE sp.projects DROP CONSTRAINT projects_status_check;
UPDATE sp.projects SET status = CASE WHEN status IN ('closed','cancelled') THEN status ELSE 'active' END;
ALTER TABLE sp.projects
  ALTER COLUMN status SET DEFAULT 'active',
  ADD CONSTRAINT projects_status_check CHECK (status IN ('active','on_hold','closed','cancelled')),
  ADD COLUMN description            text,
  ADD COLUMN stage_key              text,
  ADD COLUMN manager_membership_id  uuid,
  ADD COLUMN site_city              text,
  ADD COLUMN site_address           text,
  ADD COLUMN closed_at              timestamptz,
  ADD FOREIGN KEY (tenant_id, manager_membership_id) REFERENCES sp.memberships(tenant_id, id);
CREATE INDEX projects_branch ON sp.projects (tenant_id, branch_id);
CREATE INDEX projects_name_search ON sp.projects USING gin ((code || ' ' || name) gin_trgm_ops);

CREATE FUNCTION sp.stage_exists(p_type uuid, p_stage text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM sp.project_types t, jsonb_array_elements(t.default_stages) s
                 WHERE t.id = p_type AND s->>'key' = p_stage)
$$;

-- Fills the code and the first stage, validates the stage, stamps closed_at.
CREATE FUNCTION sp.projects_before() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.code IS NULL THEN
    NEW.code := sp.next_number('project', 'P');
  END IF;
  IF NEW.stage_key IS NULL THEN
    SELECT s->>'key' INTO NEW.stage_key FROM sp.project_types t, jsonb_array_elements(t.default_stages) WITH ORDINALITY x(s, i)
    WHERE t.id = NEW.project_type_id ORDER BY i LIMIT 1;
  ELSIF NOT sp.stage_exists(NEW.project_type_id, NEW.stage_key) THEN
    RAISE EXCEPTION 'stage "%" is not defined for this project type', NEW.stage_key USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('closed','cancelled') AND (TG_OP = 'INSERT' OR OLD.status NOT IN ('closed','cancelled')) THEN
    NEW.closed_at := now();
  ELSIF NEW.status NOT IN ('closed','cancelled') THEN
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_before BEFORE INSERT OR UPDATE ON sp.projects FOR EACH ROW EXECUTE FUNCTION sp.projects_before();

CREATE TABLE sp.project_stage_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id  uuid NOT NULL,
  from_stage  text,
  to_stage    text,
  from_status text,
  to_status   text,
  note        text,
  changed_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX stage_history_project ON sp.project_stage_history (tenant_id, project_id, id);

-- Every stage/status change is recorded; the API passes an optional note via app.change_note.
CREATE FUNCTION sp.projects_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.stage_key IS DISTINCT FROM OLD.stage_key OR NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO sp.project_stage_history (tenant_id, project_id, from_stage, to_stage, from_status, to_status, note)
    VALUES (NEW.tenant_id, NEW.id,
            CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage_key END, NEW.stage_key,
            CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
            nullif(current_setting('app.change_note', true), ''));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER projects_history AFTER INSERT OR UPDATE ON sp.projects FOR EACH ROW EXECUTE FUNCTION sp.projects_history();

-- A project type in use cannot drop a stage that projects are currently in.
CREATE FUNCTION sp.project_types_stage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM sp.projects p WHERE p.project_type_id = NEW.id AND p.stage_key IS NOT NULL
             AND NOT sp.stage_exists(NEW.id, p.stage_key)) THEN
    RAISE EXCEPTION 'a stage still used by projects cannot be removed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER project_types_stage_guard AFTER UPDATE OF default_stages ON sp.project_types
  FOR EACH ROW EXECUTE FUNCTION sp.project_types_stage_guard();

-- Scoped permission check on a project: tenant-wide grants, or grants on its company, branch or itself.
CREATE FUNCTION sp.can_project(p_permission text, p_project uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT sp.has_permission(sp.current_user_id(), p_permission, b.company_id, p.branch_id, p.id)
                   FROM sp.projects p JOIN sp.branches b ON b.id = p.branch_id WHERE p.id = p_project), false)
$$;

CREATE FUNCTION sp.can_branch(p_permission text, p_branch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT sp.has_permission(sp.current_user_id(), p_permission, b.company_id, b.id, NULL)
                   FROM sp.branches b WHERE b.id = p_branch), false)
$$;

-- ---------------------------------------------------------------------------
-- Tasks
-- ---------------------------------------------------------------------------
CREATE TABLE sp.tasks (
  id                      uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id               uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id              uuid NOT NULL,
  stage_key               text,
  title                   text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description             text,
  status                  text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','review','done','blocked')),
  priority                text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assignee_membership_id  uuid,
  start_date              date,
  due_date                date,
  estimated_hours         numeric(8,2) CHECK (estimated_hours >= 0),
  progress                int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  sort_order              double precision NOT NULL DEFAULT extract(epoch FROM clock_timestamp()),
  completed_at            timestamptz,
  created_by              uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assignee_membership_id) REFERENCES sp.memberships(tenant_id, id)
);
CREATE INDEX tasks_project ON sp.tasks (tenant_id, project_id, status, sort_order);
CREATE INDEX tasks_assignee ON sp.tasks (tenant_id, assignee_membership_id) WHERE status <> 'done';

CREATE FUNCTION sp.tasks_before() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.stage_key IS NOT NULL AND NOT sp.stage_exists((SELECT project_type_id FROM sp.projects WHERE id = NEW.project_id), NEW.stage_key) THEN
    RAISE EXCEPTION 'stage "%" is not defined for this project type', NEW.stage_key USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'a task cannot move to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'done' THEN
    NEW.progress := 100;
    NEW.completed_at := coalesce(CASE WHEN TG_OP = 'UPDATE' THEN OLD.completed_at END, now());
  ELSE
    NEW.completed_at := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_before BEFORE INSERT OR UPDATE ON sp.tasks FOR EACH ROW EXECUTE FUNCTION sp.tasks_before();

CREATE TABLE sp.task_dependencies (
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant(),
  task_id        uuid NOT NULL,
  depends_on_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, task_id, depends_on_id),
  CHECK (task_id <> depends_on_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES sp.tasks(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, depends_on_id) REFERENCES sp.tasks(tenant_id, id) ON DELETE CASCADE
);

-- Same project only, and no cycles (finish-to-start graph must stay acyclic for the Gantt).
CREATE FUNCTION sp.task_dependencies_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT project_id FROM sp.tasks WHERE id = NEW.task_id) <> (SELECT project_id FROM sp.tasks WHERE id = NEW.depends_on_id) THEN
    RAISE EXCEPTION 'dependencies must be within the same project' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    WITH RECURSIVE up(id) AS (
      SELECT NEW.depends_on_id
      UNION
      SELECT d.depends_on_id FROM sp.task_dependencies d JOIN up ON d.task_id = up.id
    ) SELECT 1 FROM up WHERE id = NEW.task_id
  ) THEN
    RAISE EXCEPTION 'this dependency would create a cycle' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_dependencies_check BEFORE INSERT OR UPDATE ON sp.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION sp.task_dependencies_check();

-- ---------------------------------------------------------------------------
-- RLS, audit, grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_sequences','contact_interactions','project_stage_history','tasks','task_dependencies'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON sp.project_stage_history FROM sp_app;  -- history is append-only

CREATE TRIGGER contacts_audit AFTER INSERT OR UPDATE OR DELETE ON sp.contacts FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER contact_interactions_audit AFTER INSERT OR UPDATE OR DELETE ON sp.contact_interactions FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER tasks_audit AFTER INSERT OR UPDATE OR DELETE ON sp.tasks FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

GRANT EXECUTE ON FUNCTION sp.next_number(text, text), sp.stage_exists(uuid, text),
  sp.can_project(text, uuid), sp.can_branch(text, uuid) TO sp_app;

-- ---------------------------------------------------------------------------
-- Matrix footnote ² (docs/03-rbac-matrix.md): technicians update only the tasks assigned
-- to them. That is now an assignee right in the API, so the technician role loses the
-- general tasks.edit permission — in the template and in every existing tenant.
-- ---------------------------------------------------------------------------
UPDATE sp.system_role_matrix SET letters = 'V' WHERE role_key = 'technician' AND module = 'tasks';

-- Tenants provisioned before 003 have a 'general' type whose stages are plain strings.
-- Convert them to the template's {key, name_ar, name_en} form and give existing projects a stage.
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    DELETE FROM sp.role_permissions rp USING sp.roles r
     WHERE r.id = rp.role_id AND r.key = 'technician' AND r.is_system AND rp.permission_key = 'tasks.edit';
    UPDATE sp.project_types pt SET default_stages = st.default_stages
      FROM sp.sector_templates st
     WHERE st.key = 'general' AND pt.key = 'general' AND jsonb_typeof(pt.default_stages -> 0) = 'string';
    UPDATE sp.projects SET stage_key = NULL WHERE stage_key IS NULL;  -- trigger assigns the first stage
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- New tenants get the 'general' type from its template.
CREATE OR REPLACE FUNCTION sp.provision_tenant(p_tenant_name text, p_company_name_ar text,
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

  INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
  SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key = 'general';

  INSERT INTO sp.audit_log (actor_kind, action, entity, entity_id, after)
  VALUES ('system', 'provision', 'tenants', v_tenant, jsonb_build_object('name', p_tenant_name));
  RETURN v_tenant;
END $$;
REVOKE ALL ON FUNCTION sp.provision_tenant(text,text,text,text) FROM PUBLIC, sp_app;

COMMIT;
