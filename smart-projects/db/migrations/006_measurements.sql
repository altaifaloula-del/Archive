-- SMART PROJECTS — 006 Measurements: site → floor → room → opening, per-project measurement set
-- (draft → submitted → approved, return / reopen), immutable approval snapshots, locking while not draft.
-- Lengths are whole millimetres. Calculated quantities are NOT stored on openings (they are derived by the
-- engine); they are frozen into the approval snapshot so quotations use exactly what was approved.
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.sites (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id  uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 150),
  address     text,
  notes       text,
  sort        int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, project_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE sp.floors (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id  uuid NOT NULL,
  site_id     uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  level       int NOT NULL DEFAULT 0 CHECK (level BETWEEN -10 AND 200),
  sort        int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id, project_id),
  FOREIGN KEY (tenant_id, site_id, project_id) REFERENCES sp.sites(tenant_id, id, project_id) ON DELETE CASCADE
);

CREATE TABLE sp.rooms (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id          uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id         uuid NOT NULL,
  floor_id           uuid NOT NULL,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  room_type          text,
  outline            jsonb CHECK (outline IS NULL OR jsonb_typeof(outline) = 'array'),
  ceiling_height_mm  int CHECK (ceiling_height_mm BETWEEN 1500 AND 20000),
  notes              text,
  sort               int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id, project_id),
  FOREIGN KEY (tenant_id, floor_id, project_id) REFERENCES sp.floors(tenant_id, id, project_id) ON DELETE CASCADE
);

CREATE TABLE sp.openings (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id       uuid NOT NULL,
  room_id          uuid NOT NULL,
  label            text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  kind             text NOT NULL DEFAULT 'window' CHECK (kind IN ('window','door','wall','other')),
  product          text NOT NULL CHECK (product IN ('curtain','roller_blind')),
  width_mm         int NOT NULL CHECK (width_mm BETWEEN 100 AND 30000),
  height_mm        int NOT NULL CHECK (height_mm BETWEEN 100 AND 15000),
  mount            text NOT NULL CHECK (mount IN ('ceiling','wall','recess')),
  length_type      text CHECK (length_type IN ('floor','sill','below_sill')),
  track_height_mm  int CHECK (track_height_mm BETWEEN 100 AND 20000),
  sill_height_mm   int CHECK (sill_height_mm BETWEEN 0 AND 10000),
  quantity         int NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 500),
  params           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','laser','camera','ar','lidar')),
  notes            text,
  sort             int NOT NULL DEFAULT 0,
  created_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  updated_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (product <> 'curtain' OR length_type IS NOT NULL),
  FOREIGN KEY (tenant_id, room_id, project_id) REFERENCES sp.rooms(tenant_id, id, project_id) ON DELETE CASCADE
);
CREATE INDEX openings_project ON sp.openings (tenant_id, project_id);

CREATE FUNCTION sp.openings_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); NEW.updated_by := sp.current_user_id(); RETURN NEW; END $$;
CREATE TRIGGER openings_touch BEFORE UPDATE ON sp.openings FOR EACH ROW EXECUTE FUNCTION sp.openings_touch();

-- ---------------------------------------------------------------------------
-- Measurement set: one per project. Status machine enforced here, not only in the API.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.measurement_sets (
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id    uuid NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved')),
  version       int NOT NULL DEFAULT 1,
  submitted_by  uuid REFERENCES sp.users(id),
  submitted_at  timestamptz,
  approved_by   uuid REFERENCES sp.users(id),
  approved_at   timestamptz,
  note          text,
  PRIMARY KEY (tenant_id, project_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE sp.measurement_approvals (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id   uuid NOT NULL,
  version      int NOT NULL,
  approved_by  uuid NOT NULL DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  approved_at  timestamptz NOT NULL DEFAULT now(),
  snapshot     jsonb NOT NULL,
  totals       jsonb NOT NULL,
  UNIQUE (tenant_id, project_id, version),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE
);

CREATE FUNCTION sp.measurement_sets_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    IF NEW.version <> OLD.version THEN RAISE EXCEPTION 'version changes only on reopen' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'submitted' THEN
    IF NOT EXISTS (SELECT 1 FROM sp.openings WHERE project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'nothing to submit: no openings measured' USING ERRCODE = 'check_violation';
    END IF;
    NEW.submitted_by := sp.current_user_id(); NEW.submitted_at := now();
  ELSIF OLD.status = 'submitted' AND NEW.status = 'approved' THEN
    NEW.approved_by := sp.current_user_id(); NEW.approved_at := now();
  ELSIF OLD.status = 'submitted' AND NEW.status = 'draft' THEN
    NEW.submitted_by := NULL; NEW.submitted_at := NULL;            -- returned for correction
  ELSIF OLD.status = 'approved' AND NEW.status = 'draft' THEN
    NEW.version := OLD.version + 1;                                  -- reopened: next approval is a new version
    NEW.submitted_by := NULL; NEW.submitted_at := NULL; NEW.approved_by := NULL; NEW.approved_at := NULL;
  ELSE
    RAISE EXCEPTION 'invalid measurement transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER measurement_sets_transition BEFORE UPDATE ON sp.measurement_sets FOR EACH ROW EXECUTE FUNCTION sp.measurement_sets_transition();

CREATE FUNCTION sp.measurement_sets_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft' OR NEW.version <> 1 THEN RAISE EXCEPTION 'a measurement set starts as draft version 1' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER measurement_sets_insert BEFORE INSERT ON sp.measurement_sets FOR EACH ROW EXECUTE FUNCTION sp.measurement_sets_insert();

-- An approval must come with its frozen snapshot in the same transaction.
CREATE FUNCTION sp.measurement_sets_require_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND NOT EXISTS (
    SELECT 1 FROM sp.measurement_approvals a WHERE a.project_id = NEW.project_id AND a.version = NEW.version) THEN
    RAISE EXCEPTION 'approval without snapshot' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER measurement_sets_require_snapshot AFTER UPDATE ON sp.measurement_sets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sp.measurement_sets_require_snapshot();

-- Site data is read-only while submitted or approved.
CREATE FUNCTION sp.measurements_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_project uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.project_id ELSE NEW.project_id END; v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.measurement_sets WHERE project_id = v_project;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'measurements are locked (%); return or reopen them first', v_status USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites','floors','rooms','openings'] LOOP
    EXECUTE format('CREATE TRIGGER %I_lock BEFORE INSERT OR UPDATE OR DELETE ON sp.%I FOR EACH ROW EXECUTE FUNCTION sp.measurements_lock()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON sp.%I FOR EACH ROW EXECUTE FUNCTION sp.audit_row()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER measurement_sets_audit AFTER INSERT OR UPDATE ON sp.measurement_sets FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

-- audit_row uses NEW.id, which measurement_sets has not; record it under the project id instead.
CREATE OR REPLACE FUNCTION sp.audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j jsonb;
BEGIN
  j := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  INSERT INTO sp.audit_log (tenant_id, action, entity, entity_id, before, after)
  VALUES ((j->>'tenant_id')::uuid, lower(TG_OP), TG_TABLE_NAME,
          coalesce(j->>'id', j->>'role_id', j->>'project_id')::uuid,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'password_hash' END,
          CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'password_hash' END);
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites','floors','rooms','openings','measurement_sets','measurement_approvals'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON sp.measurement_approvals FROM sp_app;   -- approved snapshots are permanent
REVOKE DELETE ON sp.measurement_sets FROM sp_app;

COMMIT;
