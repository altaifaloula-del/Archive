-- SMART PROJECTS — 010 Execution & installation.
-- Adds tables only (no change to existing tables). Rollback: 010_execution.down.sql.
--   teams / team_members           installation and workshop teams
--   work_orders / work_order_lines tailoring orders built from an APPROVED measurement snapshot; one line per opening
--   work_order_materials           links stock issue documents (migration 009) to a work order
--   installation_jobs              scheduled visits; a team cannot be booked twice for overlapping times
--   installation_checklist         per job; required items must be done before the job is completed
--   attachments                    photos (jpeg/png/webp, max 5 MB) stored in the database under RLS
--   handovers                      delivery certificates; once signed by the client they cannot change
--   execution_settings             per-tenant checklist template
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.execution_settings (
  tenant_id   uuid PRIMARY KEY DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  updated_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sp.teams (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind                  text NOT NULL DEFAULT 'installation' CHECK (kind IN ('installation','workshop')),
  leader_membership_id  uuid,
  color                 text NOT NULL DEFAULT '#1C3560' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  is_active             boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, leader_membership_id) REFERENCES sp.memberships(tenant_id, id)
);
CREATE TABLE sp.team_members (
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant(),
  team_id        uuid NOT NULL,
  membership_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, team_id, membership_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES sp.teams(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES sp.memberships(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Work orders (tailoring)
-- ---------------------------------------------------------------------------
CREATE TABLE sp.work_orders (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  number                text NOT NULL,
  project_id            uuid NOT NULL,
  measurement_version   int NOT NULL,
  team_id               uuid,
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','released','in_progress','completed','cancelled')),
  due_date              date,
  notes                 text,
  status_note           text,
  created_by            uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  released_at           timestamptz,
  completed_at          timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, measurement_version) REFERENCES sp.measurement_approvals(tenant_id, project_id, version),
  FOREIGN KEY (tenant_id, team_id) REFERENCES sp.teams(tenant_id, id)
);
CREATE INDEX work_orders_project ON sp.work_orders (tenant_id, project_id);

CREATE TABLE sp.work_order_lines (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  work_order_id   uuid NOT NULL,
  sort            int NOT NULL DEFAULT 0,
  opening_ref     uuid NOT NULL,                 -- opening id inside the approval snapshot
  location        text NOT NULL,                 -- "floor — room"
  label           text NOT NULL,
  product         text NOT NULL CHECK (product IN ('curtain','roller_blind')),
  quantity        int NOT NULL CHECK (quantity >= 1),
  spec            jsonb NOT NULL,                -- frozen: input, result and chosen items from the snapshot
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done')),
  done_by         uuid REFERENCES sp.users(id),
  done_at         timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, opening_ref),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES sp.work_orders(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE sp.work_order_materials (
  tenant_id          uuid NOT NULL DEFAULT sp.current_tenant(),
  work_order_id      uuid NOT NULL,
  stock_document_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, work_order_id, stock_document_id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES sp.work_orders(tenant_id, id),
  FOREIGN KEY (tenant_id, stock_document_id) REFERENCES sp.stock_documents(tenant_id, id)
);

CREATE FUNCTION sp.work_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    IF OLD.status IN ('completed','cancelled') AND (NEW.team_id, NEW.due_date, NEW.notes) IS DISTINCT FROM (OLD.team_id, OLD.due_date, OLD.notes) THEN
      RAISE EXCEPTION 'work order is closed (%)', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'released' THEN
    IF NOT EXISTS (SELECT 1 FROM sp.work_order_lines WHERE work_order_id = NEW.id) THEN
      RAISE EXCEPTION 'a work order needs at least one opening' USING ERRCODE = 'check_violation';
    END IF;
    NEW.released_at := now();
  ELSIF OLD.status IN ('released','in_progress') AND NEW.status IN ('in_progress','completed') AND OLD.status <> NEW.status THEN
    IF NEW.status = 'completed' AND EXISTS (SELECT 1 FROM sp.work_order_lines WHERE work_order_id = NEW.id AND status <> 'done') THEN
      RAISE EXCEPTION 'every opening must be done before the work order is completed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'completed' THEN NEW.completed_at := now(); END IF;
  ELSIF OLD.status = 'completed' AND NEW.status = 'in_progress' THEN      -- a line was reopened
    NEW.completed_at := NULL;
  ELSIF OLD.status IN ('draft','released','in_progress') AND NEW.status = 'cancelled' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'invalid work order transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_transition BEFORE UPDATE ON sp.work_orders FOR EACH ROW EXECUTE FUNCTION sp.work_order_transition();

CREATE FUNCTION sp.work_order_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'a work order starts as draft' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_insert BEFORE INSERT ON sp.work_orders FOR EACH ROW EXECUTE FUNCTION sp.work_order_insert();

-- Lines: added or removed only in draft; progress only once released; the order's status follows its lines.
CREATE FUNCTION sp.work_order_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.work_orders WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.work_order_id ELSE NEW.work_order_id END;
  IF TG_OP IN ('INSERT','DELETE') THEN
    IF v_status IS NOT NULL AND v_status <> 'draft' THEN
      RAISE EXCEPTION 'openings can only be added or removed while the work order is a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'done_by' - 'done_at') <> (to_jsonb(OLD) - 'status' - 'done_by' - 'done_at') THEN
    RAISE EXCEPTION 'work order lines are a frozen copy of the approved measurements' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF v_status NOT IN ('released','in_progress','completed') THEN
      RAISE EXCEPTION 'progress is recorded once the work order is released (now %)', v_status USING ERRCODE = 'check_violation';
    END IF;
    NEW.done_by := CASE WHEN NEW.status = 'done' THEN sp.current_user_id() END;
    NEW.done_at := CASE WHEN NEW.status = 'done' THEN now() END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.work_order_lines FOR EACH ROW EXECUTE FUNCTION sp.work_order_lines_guard();

CREATE FUNCTION sp.work_order_follow_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text; v_all_done boolean; v_any boolean; v_target text;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NULL; END IF;
  SELECT status INTO v_status FROM sp.work_orders WHERE id = NEW.work_order_id;
  SELECT bool_and(status = 'done'), bool_or(status <> 'pending') INTO v_all_done, v_any FROM sp.work_order_lines WHERE work_order_id = NEW.work_order_id;
  v_target := CASE WHEN v_all_done THEN 'completed'
                   WHEN v_any OR v_status = 'completed' THEN 'in_progress'
                   ELSE v_status END;
  IF v_target <> v_status THEN UPDATE sp.work_orders SET status = v_target WHERE id = NEW.work_order_id; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER work_order_follow_lines AFTER UPDATE OF status ON sp.work_order_lines FOR EACH ROW EXECUTE FUNCTION sp.work_order_follow_lines();

-- ---------------------------------------------------------------------------
-- Installation jobs
-- ---------------------------------------------------------------------------
CREATE TABLE sp.installation_jobs (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  number          text NOT NULL,
  project_id      uuid NOT NULL,
  team_id         uuid NOT NULL,
  work_order_id   uuid,
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','cancelled')),
  address         text,
  notes           text,
  status_note     text,
  created_by      uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz, started_by   uuid REFERENCES sp.users(id),
  completed_at    timestamptz, completed_by uuid REFERENCES sp.users(id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '3 days'),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES sp.teams(tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES sp.work_orders(tenant_id, id)
);
CREATE INDEX installation_jobs_team_time ON sp.installation_jobs (tenant_id, team_id, starts_at);
CREATE INDEX installation_jobs_project ON sp.installation_jobs (tenant_id, project_id);

CREATE FUNCTION sp.installation_jobs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE clash text;
BEGIN
  -- (checked here because this trigger runs before the table's CHECK constraint)
  IF NEW.ends_at <= NEW.starts_at THEN
    RAISE EXCEPTION 'the job must end after it starts' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'scheduled' THEN
    RAISE EXCEPTION 'an installation job starts as scheduled' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = OLD.status THEN
      IF OLD.status <> 'scheduled' AND (NEW.team_id, NEW.starts_at, NEW.ends_at, NEW.project_id) IS DISTINCT FROM (OLD.team_id, OLD.starts_at, OLD.ends_at, OLD.project_id) THEN
        RAISE EXCEPTION 'only a scheduled job can be rescheduled (now %)', OLD.status USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.status IN ('completed','cancelled') AND (NEW.address, NEW.notes) IS DISTINCT FROM (OLD.address, OLD.notes) THEN
        RAISE EXCEPTION 'installation job is closed (%)', OLD.status USING ERRCODE = 'check_violation';
      END IF;
    ELSIF OLD.status = 'scheduled' AND NEW.status = 'in_progress' THEN
      NEW.started_at := now(); NEW.started_by := sp.current_user_id();
    ELSIF OLD.status = 'in_progress' AND NEW.status = 'completed' THEN
      IF EXISTS (SELECT 1 FROM sp.installation_checklist WHERE job_id = NEW.id AND required AND NOT done) THEN
        RAISE EXCEPTION 'required checklist items are not done' USING ERRCODE = 'check_violation';
      END IF;
      NEW.completed_at := now(); NEW.completed_by := sp.current_user_id();
    ELSIF OLD.status IN ('scheduled','in_progress') AND NEW.status = 'cancelled' THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'invalid installation job transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- A team cannot be in two places at once. Serialise bookings per team, then look for an overlap.
  IF NEW.status IN ('scheduled','in_progress') THEN
    PERFORM pg_advisory_xact_lock(hashtext('team:' || NEW.team_id::text));
    SELECT number INTO clash FROM sp.installation_jobs
     WHERE team_id = NEW.team_id AND id <> NEW.id AND status IN ('scheduled','in_progress')
       AND tstzrange(starts_at, ends_at) && tstzrange(NEW.starts_at, NEW.ends_at) LIMIT 1;
    IF clash IS NOT NULL THEN
      RAISE EXCEPTION 'team is already booked at that time (%)', clash USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER installation_jobs_guard BEFORE INSERT OR UPDATE ON sp.installation_jobs FOR EACH ROW EXECUTE FUNCTION sp.installation_jobs_guard();

CREATE TABLE sp.installation_checklist (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  job_id      uuid NOT NULL,
  sort        int NOT NULL DEFAULT 0,
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  required    boolean NOT NULL DEFAULT true,
  done        boolean NOT NULL DEFAULT false,
  note        text,
  done_by     uuid REFERENCES sp.users(id),
  done_at     timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES sp.installation_jobs(tenant_id, id) ON DELETE CASCADE
);
CREATE FUNCTION sp.installation_checklist_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.installation_jobs WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.job_id ELSE NEW.job_id END;
  IF v_status IN ('completed','cancelled') THEN
    RAISE EXCEPTION 'installation job is closed (%)', v_status USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.done <> OLD.done AND v_status <> 'in_progress' THEN
      RAISE EXCEPTION 'start the job before ticking its checklist' USING ERRCODE = 'check_violation';
    END IF;
    NEW.done_by := CASE WHEN NEW.done THEN coalesce(CASE WHEN OLD.done THEN OLD.done_by END, sp.current_user_id()) END;
    NEW.done_at := CASE WHEN NEW.done THEN coalesce(CASE WHEN OLD.done THEN OLD.done_at END, now()) END;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER installation_checklist_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.installation_checklist FOR EACH ROW EXECUTE FUNCTION sp.installation_checklist_guard();

-- ---------------------------------------------------------------------------
-- Photos and other images, kept under the same tenant isolation as everything else.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.attachments (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  entity        text NOT NULL CHECK (entity IN ('installation_job','work_order','handover')),
  entity_id     uuid NOT NULL,
  checklist_id  uuid,
  filename      text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type  text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes    int NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  data          bytea NOT NULL,
  caption       text CHECK (length(caption) <= 300),
  created_by    uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (octet_length(data) = size_bytes),
  FOREIGN KEY (tenant_id, checklist_id) REFERENCES sp.installation_checklist(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX attachments_entity ON sp.attachments (tenant_id, entity, entity_id);

-- Evidence of finished work stays: photos of a completed job or a signed handover cannot be removed.
CREATE FUNCTION sp.attachments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; v_closed boolean := false;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF r.entity = 'installation_job' THEN
    SELECT status IN ('completed','cancelled') INTO v_closed FROM sp.installation_jobs WHERE id = r.entity_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'installation job not found' USING ERRCODE = 'foreign_key_violation'; END IF;
  ELSIF r.entity = 'work_order' THEN
    SELECT status IN ('completed','cancelled') INTO v_closed FROM sp.work_orders WHERE id = r.entity_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'work order not found' USING ERRCODE = 'foreign_key_violation'; END IF;
  ELSE
    SELECT status = 'signed' INTO v_closed FROM sp.handovers WHERE id = r.entity_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'handover not found' USING ERRCODE = 'foreign_key_violation'; END IF;
  END IF;
  IF TG_OP = 'DELETE' AND v_closed THEN
    RAISE EXCEPTION 'photos of closed work are kept as evidence' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND v_closed THEN
    RAISE EXCEPTION 'the work is closed; no more photos can be added' USING ERRCODE = 'check_violation';
  END IF;
  RETURN r;
END $$;

-- ---------------------------------------------------------------------------
-- Handover certificates
-- ---------------------------------------------------------------------------
CREATE TABLE sp.handovers (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT sp.current_tenant(),
  number           text NOT NULL,
  project_id       uuid NOT NULL,
  job_id           uuid,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','signed')),
  summary          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(summary) = 'array'),
  remarks          text,                         -- the client's remarks / reservations
  client_name      text,
  client_mobile    text,
  signature_png    bytea CHECK (octet_length(signature_png) <= 300000),
  signed_at        timestamptz,
  witnessed_by     uuid REFERENCES sp.users(id),
  created_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (status = 'draft' OR (client_name IS NOT NULL AND length(client_name) >= 2 AND signature_png IS NOT NULL AND signed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES sp.installation_jobs(tenant_id, id)
);
CREATE FUNCTION sp.handovers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'a handover starts as draft' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'signed' THEN
    RAISE EXCEPTION 'a signed handover cannot be changed or deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'signed' THEN
    -- Signature PNG files start with the 8-byte PNG header.
    IF NEW.signature_png IS NULL OR substring(NEW.signature_png FROM 1 FOR 8) <> '\x89504e470d0a1a0a'::bytea THEN
      RAISE EXCEPTION 'the client signature must be a PNG image' USING ERRCODE = 'check_violation';
    END IF;
    NEW.signed_at := now(); NEW.witnessed_by := sp.current_user_id();
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER handovers_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.handovers FOR EACH ROW EXECUTE FUNCTION sp.handovers_guard();

CREATE TRIGGER attachments_guard BEFORE INSERT OR DELETE ON sp.attachments FOR EACH ROW EXECUTE FUNCTION sp.attachments_guard();
CREATE FUNCTION sp.attachments_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'caption') <> (to_jsonb(OLD) - 'caption') THEN
    RAISE EXCEPTION 'an attachment cannot be replaced; delete it and upload a new one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attachments_no_update BEFORE UPDATE ON sp.attachments FOR EACH ROW EXECUTE FUNCTION sp.attachments_no_update();

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['execution_settings','teams','team_members','work_orders','work_order_lines','work_order_materials',
                           'installation_jobs','installation_checklist','attachments','handovers'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON sp.work_order_materials FROM sp_app;
REVOKE UPDATE ON sp.work_order_lines FROM sp_app;
GRANT UPDATE (status) ON sp.work_order_lines TO sp_app;               -- the copy of the measurements is frozen
REVOKE UPDATE ON sp.installation_checklist FROM sp_app;
GRANT UPDATE (done, note) ON sp.installation_checklist TO sp_app;

CREATE TRIGGER teams_audit AFTER INSERT OR UPDATE OR DELETE ON sp.teams FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER work_orders_audit AFTER INSERT OR UPDATE OR DELETE ON sp.work_orders FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER work_order_lines_audit AFTER UPDATE OF status ON sp.work_order_lines FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER installation_jobs_audit AFTER INSERT OR UPDATE OR DELETE ON sp.installation_jobs FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER installation_checklist_audit AFTER UPDATE ON sp.installation_checklist FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
-- Attachments and handovers: audited without the image bytes (photo data, signature).
CREATE FUNCTION sp.audit_row_no_blobs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sp.audit_log (tenant_id, action, entity, entity_id, before, after)
  VALUES (CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END, lower(TG_OP), TG_TABLE_NAME,
          CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'data' - 'signature_png' END,
          CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'data' - 'signature_png' END);
  RETURN NULL;
END $$;
CREATE TRIGGER attachments_audit AFTER INSERT OR DELETE ON sp.attachments FOR EACH ROW EXECUTE FUNCTION sp.audit_row_no_blobs();
CREATE TRIGGER handovers_audit AFTER INSERT OR DELETE OR UPDATE OF status, client_name, remarks ON sp.handovers FOR EACH ROW EXECUTE FUNCTION sp.audit_row_no_blobs();

COMMIT;
