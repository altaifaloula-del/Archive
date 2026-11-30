-- SMART PROJECTS — 015 Security, integrations & SaaS.
-- Adds tables, functions and AFTER/BEFORE triggers; changes no column or data of an existing table.
-- Rollback: 015_security_integrations_saas.down.sql (drops everything below, including the triggers it adds).
--
--   Sessions & sign-in history : read through SECURITY DEFINER functions (the tables stay hidden from the app role).
--   API keys                   : hashed, scoped to permission keys, act as the user who created them (never more).
--   Webhooks                   : an outbox of business events, HMAC-signed deliveries with retries and a log.
--   Plans                      : limits (users, projects, storage) and features per plan, enforced in the database.
BEGIN;
SET search_path = sp, public;

-- ---------------------------------------------------------------------------
-- Sessions and sign-in history
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.my_sessions()
RETURNS TABLE (id uuid, created_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, ip inet, user_agent text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.ip, s.user_agent FROM sp.sessions s
  WHERE s.user_id = sp.current_user_id() AND s.tenant_id = sp.current_tenant() AND s.revoked_at IS NULL AND s.expires_at > now()
    AND s.last_seen_at > now() - interval '2 hours'
  ORDER BY s.last_seen_at DESC
$$;

CREATE FUNCTION sp.revoke_my_session(p_id uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  WITH r AS (UPDATE sp.sessions SET revoked_at = now() WHERE id = p_id AND user_id = sp.current_user_id() AND revoked_at IS NULL RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM r)
$$;

-- Active sessions of everyone in this tenant (administrators).
CREATE FUNCTION sp.tenant_sessions()
RETURNS TABLE (id uuid, user_id uuid, full_name text, email text, kind text, created_at timestamptz, last_seen_at timestamptz, ip inet, user_agent text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT s.id, u.id, u.full_name, u.email::text, m.kind, s.created_at, s.last_seen_at, s.ip, s.user_agent
  FROM sp.sessions s JOIN sp.users u ON u.id = s.user_id JOIN sp.memberships m ON m.id = s.membership_id
  WHERE sp.has_permission(sp.current_user_id(), 'users.view') AND s.tenant_id = sp.current_tenant()
    AND s.revoked_at IS NULL AND s.expires_at > now() AND s.last_seen_at > now() - interval '2 hours'
  ORDER BY s.last_seen_at DESC
$$;

-- Sign out a user everywhere in this tenant (administrators with users.edit).
CREATE FUNCTION sp.revoke_user_sessions(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
DECLARE n int;
BEGIN
  IF NOT sp.has_permission(sp.current_user_id(), 'users.edit') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = 'insufficient_privilege'; END IF;
  UPDATE sp.sessions SET revoked_at = now() WHERE user_id = p_user AND tenant_id = sp.current_tenant() AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO sp.audit_log (action, entity, entity_id, after) VALUES ('revoke_sessions', 'users', p_user, jsonb_build_object('sessions', n));
  RETURN n;
END $$;

-- Sign-in history of this tenant's members (successes and failures), newest first.
CREATE FUNCTION sp.tenant_login_history(p_limit int DEFAULT 200)
RETURNS TABLE (occurred_at timestamptz, email text, full_name text, outcome text, ip inet)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT e.occurred_at, e.email::text, u.full_name, e.outcome, e.ip
  FROM sp.login_events e LEFT JOIN sp.users u ON u.id = e.user_id
  WHERE (sp.has_permission(sp.current_user_id(), 'users.view') OR sp.has_permission(sp.current_user_id(), 'audit_log.view'))
    AND (e.tenant_id = sp.current_tenant()
         OR e.user_id IN (SELECT m.user_id FROM sp.memberships m WHERE m.tenant_id = sp.current_tenant()))
  ORDER BY e.occurred_at DESC LIMIT least(greatest(p_limit, 1), 1000)
$$;

-- My own sign-in history (any user).
CREATE FUNCTION sp.my_login_history()
RETURNS TABLE (occurred_at timestamptz, outcome text, ip inet)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT e.occurred_at, e.outcome, e.ip FROM sp.login_events e
  WHERE e.user_id = sp.current_user_id() ORDER BY e.occurred_at DESC LIMIT 50
$$;

-- ---------------------------------------------------------------------------
-- Plans (global catalogue) and limits
-- ---------------------------------------------------------------------------
CREATE TABLE sp.plans (
  key             text PRIMARY KEY CHECK (key IN ('trial','standard','professional','enterprise')),
  name_ar         text NOT NULL,
  name_en         text NOT NULL,
  max_users       integer CHECK (max_users > 0),           -- NULL = unlimited
  max_projects    integer CHECK (max_projects > 0),
  max_storage_mb  integer CHECK (max_storage_mb > 0),
  features        text[] NOT NULL,
  monthly_sar     numeric(10,2),                           -- list price, informational (billing is not connected)
  sort            integer NOT NULL
);
INSERT INTO sp.plans VALUES
  ('trial',        'تجريبية',   'Trial',        25,   50,   2048, ARRAY['portals','ai_council','reports_export','integrations'], 0,    1),
  ('standard',     'أساسية',    'Standard',     5,    30,   2048, ARRAY['portals','reports_export'],                             490,  2),
  ('professional', 'احترافية',  'Professional', 25,   300,  20480, ARRAY['portals','ai_council','reports_export'],               1490, 3),
  ('enterprise',   'مؤسسات',    'Enterprise',   NULL, NULL, NULL, ARRAY['portals','ai_council','reports_export','integrations'], NULL, 4);
GRANT SELECT ON sp.plans TO sp_app;

-- The current tenant's plan and usage.
CREATE FUNCTION sp.tenant_usage()
RETURNS TABLE (plan text, status text, trial_ends_on date, users int, max_users int, projects int, max_projects int,
               storage_mb numeric, max_storage_mb int, features text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT t.plan, t.status, CASE WHEN t.plan = 'trial' THEN (t.created_at + interval '30 days')::date END,
         (SELECT count(*)::int FROM sp.memberships m WHERE m.tenant_id = t.id AND m.kind = 'staff' AND m.is_active), p.max_users,
         (SELECT count(*)::int FROM sp.projects x WHERE x.tenant_id = t.id AND x.status NOT IN ('closed','cancelled')), p.max_projects,
         round(coalesce((SELECT sum(f.size_bytes) FROM sp.files f WHERE f.tenant_id = t.id), 0)
             + coalesce((SELECT sum(octet_length(a.data)) FROM sp.attachments a WHERE a.tenant_id = t.id), 0), 0) / 1048576.0,
         p.max_storage_mb, p.features
  FROM sp.tenants t JOIN sp.plans p ON p.key = t.plan WHERE t.id = sp.current_tenant()
$$;

CREATE FUNCTION sp.plan_has(p_feature text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  SELECT coalesce((SELECT p_feature = ANY (p.features) FROM sp.tenants t JOIN sp.plans p ON p.key = t.plan WHERE t.id = sp.current_tenant()), false)
$$;

-- Limits are checked when a user is added or reactivated, a project opened, or a file stored.
CREATE FUNCTION sp.enforce_plan_limits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
DECLARE p sp.plans; n bigint; tid uuid := NEW.tenant_id;
BEGIN
  SELECT pl.* INTO p FROM sp.tenants t JOIN sp.plans pl ON pl.key = t.plan WHERE t.id = tid;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'memberships' THEN
    IF NEW.kind <> 'staff' OR NOT NEW.is_active OR p.max_users IS NULL OR (TG_OP = 'UPDATE' AND OLD.is_active) THEN RETURN NEW; END IF;
    SELECT count(*) INTO n FROM sp.memberships m WHERE m.tenant_id = tid AND m.kind = 'staff' AND m.is_active AND m.id <> NEW.id;
    IF n >= p.max_users THEN RAISE EXCEPTION 'plan_limit:users:%', p.max_users USING ERRCODE = 'P0001'; END IF;
  ELSIF TG_TABLE_NAME = 'projects' THEN
    IF p.max_projects IS NULL THEN RETURN NEW; END IF;
    SELECT count(*) INTO n FROM sp.projects x WHERE x.tenant_id = tid AND x.status NOT IN ('closed','cancelled');
    IF n >= p.max_projects THEN RAISE EXCEPTION 'plan_limit:projects:%', p.max_projects USING ERRCODE = 'P0001'; END IF;
  ELSIF TG_TABLE_NAME = 'files' THEN
    IF p.max_storage_mb IS NULL THEN RETURN NEW; END IF;
    SELECT coalesce(sum(f.size_bytes), 0) + coalesce((SELECT sum(octet_length(a.data)) FROM sp.attachments a WHERE a.tenant_id = tid), 0)
      INTO n FROM sp.files f WHERE f.tenant_id = tid;
    IF n + NEW.size_bytes > p.max_storage_mb::bigint * 1048576 THEN RAISE EXCEPTION 'plan_limit:storage_mb:%', p.max_storage_mb USING ERRCODE = 'P0001'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plan_limit_users BEFORE INSERT OR UPDATE OF is_active ON sp.memberships FOR EACH ROW EXECUTE FUNCTION sp.enforce_plan_limits();
CREATE TRIGGER plan_limit_projects BEFORE INSERT ON sp.projects FOR EACH ROW EXECUTE FUNCTION sp.enforce_plan_limits();
CREATE TRIGGER plan_limit_storage BEFORE INSERT ON sp.files FOR EACH ROW EXECUTE FUNCTION sp.enforce_plan_limits();

-- ---------------------------------------------------------------------------
-- API keys and the integration log
-- ---------------------------------------------------------------------------
CREATE TABLE sp.api_keys (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  prefix        text NOT NULL UNIQUE CHECK (prefix ~ '^sp_[a-z0-9]{8}$'),
  key_hash      bytea NOT NULL UNIQUE,
  scopes        text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 60),
  created_by    uuid NOT NULL DEFAULT sp.current_user_id(),   -- the key acts as this user, limited to its scopes
  membership_id uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid,
  UNIQUE (tenant_id, id),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE FUNCTION sp.api_keys_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'API keys are revoked, not deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - ARRAY['revoked_at','revoked_by','last_used_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['revoked_at','revoked_by','last_used_at']) THEN
    RAISE EXCEPTION 'an API key cannot be changed; revoke it and create another' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN RAISE EXCEPTION 'already revoked' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_keys_guard BEFORE UPDATE OR DELETE ON sp.api_keys FOR EACH ROW EXECUTE FUNCTION sp.api_keys_guard();

-- Resolves a presented key before any tenant is known. Returns nothing for revoked/expired keys, inactive users,
-- memberships or tenants, or a plan without integrations.
CREATE FUNCTION sp.api_key_resolve(p_hash bytea)
RETURNS TABLE (key_id uuid, tenant_id uuid, user_id uuid, membership_id uuid, scopes text[])
LANGUAGE sql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  UPDATE sp.api_keys k SET last_used_at = now()
  FROM sp.memberships m, sp.users u, sp.tenants t, sp.plans p
  WHERE k.key_hash = p_hash AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
    AND m.id = k.membership_id AND m.is_active AND m.kind = 'staff' AND u.id = k.created_by AND u.is_active
    AND t.id = k.tenant_id AND t.status = 'active' AND p.key = t.plan AND 'integrations' = ANY (p.features)
  RETURNING k.id, k.tenant_id, k.created_by, k.membership_id, k.scopes
$$;

CREATE TABLE sp.integration_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  api_key_id   uuid NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  method       text NOT NULL,
  path         text NOT NULL CHECK (length(path) <= 500),
  status       integer NOT NULL,
  duration_ms  integer NOT NULL,
  ip           inet,
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES sp.api_keys(tenant_id, id)
);
CREATE INDEX integration_log_recent ON sp.integration_log (tenant_id, occurred_at DESC);

-- ---------------------------------------------------------------------------
-- Webhooks: business events (outbox) → signed deliveries with retries
-- ---------------------------------------------------------------------------
CREATE TABLE sp.webhook_subscriptions (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  url         text NOT NULL CHECK (url ~ '^https?://[^\s]+$' AND length(url) <= 500),
  events      text[] NOT NULL CHECK (cardinality(events) >= 1 AND events <@ ARRAY['invoice.issued','payment.received','quotation.accepted','quotation.rejected',
                'purchase_order.approved','project.stage_changed','project.status_changed','maintenance.created','handover.signed']),
  secret_enc  text NOT NULL,                                  -- AES-256-GCM with the server key; shown once at creation
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid NOT NULL DEFAULT sp.current_user_id(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE sp.integration_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  event       text NOT NULL,
  entity      text NOT NULL,
  entity_id   uuid NOT NULL,
  payload     jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE sp.webhook_deliveries (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL,
  subscription_id  uuid NOT NULL,
  event_id         bigint NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_status_code integer,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES sp.webhook_subscriptions(tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES sp.integration_events(tenant_id, id)
);
CREATE INDEX webhook_deliveries_due ON sp.webhook_deliveries (next_attempt_at) WHERE status = 'pending';

-- Emits an event and queues a delivery for each active subscription that wants it. Runs as owner so it can be called
-- from triggers on any table, in the same transaction as the business change (no lost or phantom events).
CREATE FUNCTION sp.emit_event(p_tenant uuid, p_event text, p_entity text, p_id uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
DECLARE e bigint;
BEGIN
  INSERT INTO sp.integration_events (tenant_id, event, entity, entity_id, payload) VALUES (p_tenant, p_event, p_entity, p_id, p_payload) RETURNING id INTO e;
  INSERT INTO sp.webhook_deliveries (tenant_id, subscription_id, event_id)
  SELECT p_tenant, s.id, e FROM sp.webhook_subscriptions s WHERE s.tenant_id = p_tenant AND s.is_active AND p_event = ANY (s.events);
END $$;
REVOKE ALL ON FUNCTION sp.emit_event(uuid, text, text, uuid, jsonb) FROM PUBLIC;

CREATE FUNCTION sp.events_from_business() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
-- One block per table: a NEW.<column> is only evaluated on the table that has it.
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    IF NEW.status = 'issued' AND OLD.status IS DISTINCT FROM 'issued' THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'invoice.issued', 'invoices', NEW.id, jsonb_build_object('id', NEW.id, 'number', NEW.number, 'kind', NEW.kind,
        'project_id', NEW.project_id, 'subtotal', NEW.subtotal, 'vat', NEW.vat, 'total', NEW.total, 'due_date', NEW.due_date, 'issued_at', NEW.issued_at));
    END IF;
  ELSIF TG_TABLE_NAME = 'receipts' THEN
    PERFORM sp.emit_event(NEW.tenant_id, 'payment.received', 'receipts', NEW.id, jsonb_build_object('id', NEW.id, 'number', NEW.number,
      'project_id', NEW.project_id, 'invoice_id', NEW.invoice_id, 'amount', NEW.amount, 'method', NEW.method, 'received_on', NEW.received_on));
  ELSIF TG_TABLE_NAME = 'quotation_versions' THEN
    IF NEW.status IN ('accepted','rejected') AND OLD.status IS DISTINCT FROM NEW.status THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'quotation.' || NEW.status, 'quotations', NEW.quotation_id, jsonb_build_object('quotation_id', NEW.quotation_id,
        'version', NEW.version, 'number', (SELECT number FROM sp.quotations q WHERE q.id = NEW.quotation_id),
        'project_id', (SELECT project_id FROM sp.quotations q WHERE q.id = NEW.quotation_id), 'total', NEW.total, 'decided_at', NEW.decided_at));
    END IF;
  ELSIF TG_TABLE_NAME = 'purchase_orders' THEN
    IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'purchase_order.approved', 'purchase_orders', NEW.id, jsonb_build_object('id', NEW.id, 'number', NEW.number,
        'supplier_id', NEW.supplier_contact_id, 'project_id', NEW.project_id, 'total', NEW.total, 'expected_date', NEW.expected_date));
    END IF;
  ELSIF TG_TABLE_NAME = 'projects' THEN
    IF NEW.stage_key IS DISTINCT FROM OLD.stage_key THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'project.stage_changed', 'projects', NEW.id, jsonb_build_object('id', NEW.id, 'code', NEW.code,
        'from', OLD.stage_key, 'to', NEW.stage_key));
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'project.status_changed', 'projects', NEW.id, jsonb_build_object('id', NEW.id, 'code', NEW.code,
        'from', OLD.status, 'to', NEW.status));
    END IF;
  ELSIF TG_TABLE_NAME = 'maintenance_requests' THEN
    PERFORM sp.emit_event(NEW.tenant_id, 'maintenance.created', 'maintenance_requests', NEW.id, jsonb_build_object('id', NEW.id, 'number', NEW.number,
      'project_id', NEW.project_id, 'title', NEW.title, 'priority', NEW.priority, 'source', NEW.source, 'under_warranty', NEW.under_warranty));
  ELSIF TG_TABLE_NAME = 'handovers' THEN
    IF NEW.status = 'signed' AND OLD.status IS DISTINCT FROM 'signed' THEN
      PERFORM sp.emit_event(NEW.tenant_id, 'handover.signed', 'handovers', NEW.id, jsonb_build_object('id', NEW.id, 'number', NEW.number,
        'project_id', NEW.project_id, 'signed_at', NEW.signed_at));
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER events_invoices AFTER UPDATE OF status ON sp.invoices FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_receipts AFTER INSERT ON sp.receipts FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_quotations AFTER UPDATE OF status ON sp.quotation_versions FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_purchase_orders AFTER UPDATE OF status ON sp.purchase_orders FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_projects AFTER UPDATE OF stage_key, status ON sp.projects FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_maintenance AFTER INSERT ON sp.maintenance_requests FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();
CREATE TRIGGER events_handovers AFTER UPDATE OF status ON sp.handovers FOR EACH ROW EXECUTE FUNCTION sp.events_from_business();

-- The delivery worker (inside the API process, off by default) claims due deliveries of every tenant and reports back.
CREATE FUNCTION sp.webhook_claim(p_limit int)
RETURNS TABLE (delivery_id uuid, tenant_id uuid, url text, secret_enc text, event text, event_id bigint, payload jsonb, occurred_at timestamptz, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  WITH due AS (
    SELECT d.id FROM sp.webhook_deliveries d JOIN sp.webhook_subscriptions s ON s.id = d.subscription_id
    WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND s.is_active
    ORDER BY d.next_attempt_at LIMIT least(greatest(p_limit, 1), 100) FOR UPDATE OF d SKIP LOCKED)
  UPDATE sp.webhook_deliveries d SET attempts = d.attempts + 1, next_attempt_at = now() + interval '2 minutes'   -- lease
  FROM due, sp.webhook_subscriptions s, sp.integration_events e
  WHERE d.id = due.id AND s.id = d.subscription_id AND e.id = d.event_id
  RETURNING d.id, d.tenant_id, s.url, s.secret_enc, e.event, e.id, e.payload, e.occurred_at, d.attempts
$$;

-- Success, or a retry after 1 min, 5 min, 30 min, 2 h, 12 h; after 6 failed attempts the delivery is dead (kept in the log).
CREATE FUNCTION sp.webhook_result(p_id uuid, p_ok boolean, p_code int, p_error text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = sp, pg_temp AS $$
  UPDATE sp.webhook_deliveries SET
    status = CASE WHEN p_ok THEN 'sent' WHEN attempts >= 6 THEN 'dead' ELSE 'pending' END,
    last_status_code = p_code, last_error = left(p_error, 500), delivered_at = CASE WHEN p_ok THEN now() END,
    next_attempt_at = CASE WHEN p_ok OR attempts >= 6 THEN next_attempt_at
                           ELSE now() + (ARRAY[interval '1 minute', interval '5 minutes', interval '30 minutes', interval '2 hours', interval '12 hours'])[least(attempts, 5)] END
  WHERE id = p_id
$$;

-- Actions taken with an API key are marked in the audit log as made by an integration (the user is still recorded).
CREATE FUNCTION sp.audit_actor_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.actor_kind', true) = 'integration' AND NEW.actor_kind = 'user' THEN NEW.actor_kind := 'integration'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_actor_kind BEFORE INSERT ON sp.audit_log FOR EACH ROW EXECUTE FUNCTION sp.audit_actor_kind();

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
-- RLS applies to the app role on all five tables. FORCE (RLS on the owner too) is set only on integration_log:
-- api_key_resolve must find a key before any tenant is known, and the webhook worker claims deliveries of every tenant;
-- both are owner-run SECURITY DEFINER functions with narrow, fixed queries. sp_app itself never bypasses the policy.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['api_keys','integration_log','webhook_subscriptions','integration_events','webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
  END LOOP;
END $$;
ALTER TABLE sp.integration_log FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON sp.api_keys TO sp_app;
GRANT UPDATE (revoked_at, revoked_by) ON sp.api_keys TO sp_app;
GRANT SELECT, INSERT ON sp.integration_log TO sp_app;
GRANT SELECT, INSERT, UPDATE ON sp.webhook_subscriptions TO sp_app;
GRANT SELECT ON sp.integration_events, sp.webhook_deliveries TO sp_app;
GRANT UPDATE (status, next_attempt_at) ON sp.webhook_deliveries TO sp_app;   -- "retry now" by an administrator
CREATE FUNCTION sp.integrations_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
CREATE TRIGGER integration_log_append_only BEFORE UPDATE OR DELETE ON sp.integration_log FOR EACH ROW EXECUTE FUNCTION sp.integrations_append_only();
CREATE TRIGGER integration_events_append_only BEFORE UPDATE OR DELETE ON sp.integration_events FOR EACH ROW EXECUTE FUNCTION sp.integrations_append_only();
CREATE TRIGGER api_keys_audit AFTER INSERT OR UPDATE OF revoked_at ON sp.api_keys FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER webhook_subscriptions_audit AFTER INSERT OR UPDATE ON sp.webhook_subscriptions FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

REVOKE ALL ON FUNCTION sp.my_sessions(), sp.revoke_my_session(uuid), sp.tenant_sessions(), sp.revoke_user_sessions(uuid), sp.tenant_login_history(int),
  sp.my_login_history(), sp.tenant_usage(), sp.plan_has(text), sp.api_key_resolve(bytea), sp.webhook_claim(int), sp.webhook_result(uuid, boolean, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sp.my_sessions(), sp.revoke_my_session(uuid), sp.tenant_sessions(), sp.revoke_user_sessions(uuid), sp.tenant_login_history(int),
  sp.my_login_history(), sp.tenant_usage(), sp.plan_has(text), sp.api_key_resolve(bytea), sp.webhook_claim(int), sp.webhook_result(uuid, boolean, int, text) TO sp_app;

COMMIT;
