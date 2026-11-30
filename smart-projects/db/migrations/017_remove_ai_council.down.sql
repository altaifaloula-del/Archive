-- Rollback of 017: restores the advisory council's schema exactly as 013 created it, then its permissions and plan feature.
-- The council's former data is not restored (017 deleted it); restore a backup taken before 017 if it is needed.
-- ===== schema of 013 (verbatim) =====
-- SMART PROJECTS — 013 AI Advisory Council.
-- Adds tables only (no change to existing tables). Rollback: 013_ai_council.down.sql.
--
-- The agents are advisory. They read the tenant's data with the permissions of the person who asked,
-- record findings with their evidence, and may PROPOSE one of a short list of low-risk actions.
-- Nothing is executed until a person with the needed permission approves; the API then performs the
-- action in that person's name, in the same transaction that records the decision.
-- The sensitive operations of the master command (payments, issuing/approving purchase orders, stock
-- transfers, approved prices, contracts, final measurements, deletion, permissions, closing projects)
-- are not in the list of proposable actions, and the CHECK constraint below keeps it that way.
BEGIN;
SET search_path = sp, public;

-- Per-tenant switch and thresholds for each agent of the registry (the registry itself is code: apps/api/src/ai/registry.ts).
CREATE TABLE sp.ai_agent_settings (
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  agent_key   text NOT NULL CHECK (agent_key ~ '^[a-z_]{3,40}$'),
  enabled     boolean NOT NULL DEFAULT true,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_by  uuid DEFAULT sp.current_user_id(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, agent_key)
);

-- One consultation of the council (or of one agent). Written once, when the run ends.
CREATE TABLE sp.ai_runs (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  scope         text NOT NULL CHECK (scope IN ('tenant','project')),
  project_id    uuid,
  requested_by  uuid NOT NULL DEFAULT sp.current_user_id(),
  engine        text NOT NULL,                              -- e.g. rules-v1; an external model would be named here
  agents        text[] NOT NULL,                            -- agents that ran (limited by the requester's permissions)
  skipped       jsonb NOT NULL DEFAULT '[]'::jsonb,         -- agents not run, with the reason
  status        text NOT NULL CHECK (status IN ('completed','failed')),
  error         text,
  findings      integer NOT NULL DEFAULT 0,
  summary       jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((scope = 'project') = (project_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX ai_runs_recent ON sp.ai_runs (tenant_id, finished_at DESC);

-- A recommendation with its evidence. The content never changes; only the decision on it does.
CREATE TABLE sp.ai_findings (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  run_id          uuid NOT NULL,
  agent_key       text NOT NULL,
  rule            text NOT NULL,
  severity        text NOT NULL CHECK (severity IN ('info','warning','critical')),
  project_id      uuid,
  entity          text,
  entity_id       uuid,
  fingerprint     text NOT NULL,                            -- rule + record + the facts; a change in the facts is a new finding
  title_ar        text NOT NULL,
  title_en        text NOT NULL,
  detail_ar       text NOT NULL,
  detail_en       text NOT NULL,
  evidence        jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','dismissed','superseded')),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text CHECK (length(decision_note) <= 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES sp.ai_runs(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX ai_findings_open ON sp.ai_findings (tenant_id, status, severity);
CREATE INDEX ai_findings_fp ON sp.ai_findings (tenant_id, fingerprint);

CREATE FUNCTION sp.ai_findings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'findings are kept for the audit trail' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note']) THEN
    RAISE EXCEPTION 'the content of a finding cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'open' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'finding already decided (%)', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF sp.current_user_id() IS NULL THEN RAISE EXCEPTION 'a finding is decided by a person' USING ERRCODE = 'check_violation'; END IF;
    NEW.decided_by := sp.current_user_id();
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_findings_guard BEFORE UPDATE OR DELETE ON sp.ai_findings FOR EACH ROW EXECUTE FUNCTION sp.ai_findings_guard();

-- An action proposed by an agent, waiting for a person. Executed only through the API by the approver.
CREATE TABLE sp.approval_requests (
  id                   uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id            uuid NOT NULL DEFAULT sp.current_tenant(),
  number               text NOT NULL,
  requested_by_kind    text NOT NULL DEFAULT 'ai_agent' CHECK (requested_by_kind IN ('ai_agent','user')),
  agent_key            text,
  finding_id           uuid,
  run_id               uuid,
  action               text NOT NULL CHECK (action IN ('create_task','draft_reorder_po','send_client_reminder')),
  required_permission  text NOT NULL,
  project_id           uuid,
  payload              jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','executed','rejected','cancelled')),
  requested_at         timestamptz NOT NULL DEFAULT now(),
  decided_by           uuid,
  decided_at           timestamptz,
  decision_note        text CHECK (length(decision_note) <= 2000),
  result               jsonb,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((requested_by_kind = 'ai_agent') = (agent_key IS NOT NULL)),
  CHECK (status = 'pending' OR decided_by IS NOT NULL),
  CHECK (status <> 'executed' OR result IS NOT NULL),
  FOREIGN KEY (tenant_id, finding_id) REFERENCES sp.ai_findings(tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES sp.ai_runs(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE UNIQUE INDEX approval_requests_one_pending ON sp.approval_requests (tenant_id, finding_id) WHERE status = 'pending';

CREATE FUNCTION sp.approval_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'approval requests are kept for the audit trail' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN RAISE EXCEPTION 'a request starts pending' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note','result']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note','result']) THEN
    RAISE EXCEPTION 'the proposed action cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'request already decided (%)', OLD.status USING ERRCODE = 'check_violation'; END IF;
  IF NEW.status <> 'pending' THEN
    -- The decision is always a person's: an agent has no session and therefore no user id.
    IF sp.current_user_id() IS NULL THEN RAISE EXCEPTION 'a request is decided by a person' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.status = 'rejected' AND coalesce(length(trim(NEW.decision_note)), 0) < 3 THEN
      RAISE EXCEPTION 'a rejection needs a reason' USING ERRCODE = 'check_violation';
    END IF;
    NEW.decided_by := sp.current_user_id();
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.approval_requests FOR EACH ROW EXECUTE FUNCTION sp.approval_requests_guard();

-- Memory, scoped to the tenant and (optionally) a project: notes people leave for the council, and dismissals
-- (a dismissed finding is not raised again while its facts are the same).
CREATE TABLE sp.ai_memory (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id  uuid,
  agent_key   text,
  kind        text NOT NULL CHECK (kind IN ('note','dismissal')),
  key         text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  content     text NOT NULL CHECK (length(content) BETWEEN 1 AND 4000),
  created_by  uuid NOT NULL DEFAULT sp.current_user_id(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE UNIQUE INDEX ai_memory_dismissal ON sp.ai_memory (tenant_id, key) WHERE kind = 'dismissal';
CREATE INDEX ai_memory_project ON sp.ai_memory (tenant_id, project_id);

-- Own copy, so 013 can be rolled back on its own.
CREATE FUNCTION sp.ai_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
CREATE TRIGGER ai_runs_append_only BEFORE UPDATE OR DELETE ON sp.ai_runs FOR EACH ROW EXECUTE FUNCTION sp.ai_append_only();
CREATE TRIGGER ai_runs_no_truncate BEFORE TRUNCATE ON sp.ai_runs FOR EACH STATEMENT EXECUTE FUNCTION sp.ai_append_only();
CREATE TRIGGER ai_findings_no_truncate BEFORE TRUNCATE ON sp.ai_findings FOR EACH STATEMENT EXECUTE FUNCTION sp.ai_append_only();
CREATE TRIGGER approval_requests_no_truncate BEFORE TRUNCATE ON sp.approval_requests FOR EACH STATEMENT EXECUTE FUNCTION sp.ai_append_only();

-- The security advisor needs to know which accounts of this tenant have failed sign-ins or are locked. sp_app may not read
-- those columns of sp.users (003); this function exposes only that, only for members of the current tenant, and only to a
-- caller who holds users.view.
CREATE FUNCTION sp.sign_in_alerts() RETURNS TABLE (user_id uuid, full_name text, failed_logins integer, locked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT u.id, u.full_name, u.failed_logins, coalesce(u.locked_until > now(), false)
  FROM sp.users u
  WHERE sp.has_permission(sp.current_user_id(), 'users.view')
    AND EXISTS (SELECT 1 FROM sp.memberships m WHERE m.user_id = u.id AND m.tenant_id = sp.current_tenant() AND m.is_active)
    AND (u.failed_logins >= 3 OR u.locked_until > now())
$$;
REVOKE ALL ON FUNCTION sp.sign_in_alerts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sp.sign_in_alerts() TO sp_app;

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_agent_settings','ai_runs','ai_findings','approval_requests','ai_memory'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON sp.ai_agent_settings TO sp_app;
GRANT SELECT, INSERT ON sp.ai_runs TO sp_app;
GRANT SELECT, INSERT ON sp.ai_findings TO sp_app;
GRANT UPDATE (status, decided_by, decided_at, decision_note) ON sp.ai_findings TO sp_app;
GRANT SELECT, INSERT ON sp.approval_requests TO sp_app;
GRANT UPDATE (status, decided_by, decided_at, decision_note, result) ON sp.approval_requests TO sp_app;
GRANT SELECT, INSERT, DELETE ON sp.ai_memory TO sp_app;

CREATE TRIGGER ai_agent_settings_audit AFTER INSERT OR UPDATE ON sp.ai_agent_settings FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER ai_runs_audit AFTER INSERT ON sp.ai_runs FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER ai_findings_audit AFTER UPDATE ON sp.ai_findings FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER approval_requests_audit AFTER INSERT OR UPDATE ON sp.approval_requests FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER ai_memory_audit AFTER INSERT OR DELETE ON sp.ai_memory FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

COMMIT;

-- ===== permissions and plan feature =====
BEGIN;
INSERT INTO sp.permissions (key) SELECT 'ai_council.' || a FROM unnest(ARRAY['view','create','edit','delete','approve','export']) a ON CONFLICT DO NOTHING;
INSERT INTO sp.system_role_matrix (role_key, module, letters) VALUES
 ('tenant_admin','ai_council','VC'),('executive','ai_council','VC'),('project_manager','ai_council','VC'),('designer','ai_council','VC'),
 ('surveyor','ai_council','VC'),('estimator','ai_council','VC'),('procurement_officer','ai_council','VC'),('storekeeper','ai_council','V'),
 ('site_supervisor','ai_council','V'),('accountant','ai_council','VC'),('auditor','ai_council','V')
ON CONFLICT DO NOTHING;
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO sp.role_permissions (role_id, permission_key)
    SELECT r.id, 'ai_council.' || a FROM sp.roles r JOIN sp.system_role_matrix m ON m.role_key = r.key AND m.module = 'ai_council'
    CROSS JOIN LATERAL unnest(sp.letters_to_actions(m.letters)) a WHERE r.is_system
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
UPDATE sp.plans SET features = features || ARRAY['ai_council'] WHERE key IN ('trial','professional','enterprise') AND NOT ('ai_council' = ANY (features));
COMMIT;
