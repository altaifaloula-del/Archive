-- SMART PROJECTS — 012 Customer & supplier portals, warranty & maintenance, requests for quotation, files.
-- Adds tables only (no change to existing tables). Rollback: 012_portals_warranty.down.sql.
-- Portal users have no roles: the API limits each of them to the records of the contact their membership belongs to.
BEGIN;
SET search_path = sp, public;

-- ---------------------------------------------------------------------------
-- Files (PDF and images) attached to records; versions of the same document share document_key.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.files (
  id             uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant(),
  entity         text NOT NULL CHECK (entity IN ('project','maintenance_request','supplier_invoice','rfq_quote','purchase_order','contact')),
  entity_id      uuid NOT NULL,
  project_id     uuid,                                   -- for project-scoped access checks
  category       text NOT NULL DEFAULT 'other' CHECK (category IN ('contract','design','photo','invoice','quotation','drawing','warranty','other')),
  document_key   uuid NOT NULL DEFAULT gen_random_uuid(), -- same key = versions of one document
  version        int NOT NULL DEFAULT 1 CHECK (version >= 1),
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  filename       text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type   text NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  size_bytes     int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  data           bytea NOT NULL,
  visible_to_portal boolean NOT NULL DEFAULT false,      -- shared with the client / supplier of the record
  uploaded_by    uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  uploaded_via   text NOT NULL DEFAULT 'staff' CHECK (uploaded_via IN ('staff','portal')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_key, version),
  CHECK (octet_length(data) = size_bytes),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX files_entity ON sp.files (tenant_id, entity, entity_id);
CREATE INDEX files_project ON sp.files (tenant_id, project_id);
-- Files are evidence: never changed; removing one leaves an audit record.
CREATE FUNCTION sp.files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'visible_to_portal' - 'title' - 'category') <> (to_jsonb(OLD) - 'visible_to_portal' - 'title' - 'category') THEN
    RAISE EXCEPTION 'a file cannot be replaced; upload a new version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER files_guard BEFORE UPDATE ON sp.files FOR EACH ROW EXECUTE FUNCTION sp.files_guard();

-- ---------------------------------------------------------------------------
-- Messages between the company and a client or supplier (optionally about one project).
-- ---------------------------------------------------------------------------
CREATE TABLE sp.portal_messages (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  contact_id   uuid NOT NULL,
  project_id   uuid,
  direction    text NOT NULL CHECK (direction IN ('from_contact','to_contact')),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  sent_by      uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX portal_messages_contact ON sp.portal_messages (tenant_id, contact_id, created_at);
CREATE FUNCTION sp.messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'messages are kept' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - 'read_at') <> (to_jsonb(OLD) - 'read_at') THEN
    RAISE EXCEPTION 'a message cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_guard BEFORE UPDATE OR DELETE ON sp.portal_messages FOR EACH ROW EXECUTE FUNCTION sp.messages_guard();

-- ---------------------------------------------------------------------------
-- Decisions the client records in the portal (append-only).
-- ---------------------------------------------------------------------------
CREATE TABLE sp.customer_approvals (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id   uuid NOT NULL,
  contact_id   uuid NOT NULL,
  subject      text NOT NULL CHECK (subject IN ('measurements','quotation')),
  ref_id       uuid,                                    -- quotation version
  ref_version  int,                                     -- measurement approval version
  decision     text NOT NULL CHECK (decision IN ('approved','rejected')),
  note         text CHECK (length(note) <= 2000),
  decided_by   uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  decided_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (decision = 'approved' OR length(coalesce(note, '')) >= 3),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Warranty and maintenance
-- ---------------------------------------------------------------------------
CREATE TABLE sp.warranties (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id    uuid NOT NULL,
  handover_id   uuid,
  starts_on     date NOT NULL,
  ends_on       date NOT NULL,
  terms         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id),
  CHECK (ends_on > starts_on),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, handover_id) REFERENCES sp.handovers(tenant_id, id)
);

CREATE TABLE sp.maintenance_requests (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT sp.current_tenant(),
  number           text NOT NULL,
  project_id       uuid NOT NULL,
  title            text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  description      text CHECK (length(description) <= 4000),
  category         text NOT NULL DEFAULT 'other' CHECK (category IN ('motor','track','fabric','installation','cleaning','other')),
  priority         text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','urgent')),
  source           text NOT NULL CHECK (source IN ('portal','staff')),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','scheduled','resolved','closed','cancelled')),
  under_warranty   boolean NOT NULL,                     -- decided when the request is made
  item_id          uuid,                                 -- the product concerned (failure statistics)
  job_id           uuid,                                 -- the visit (an installation job)
  invoice_id       uuid,                                 -- paid service
  resolution       text,
  rating           int CHECK (rating BETWEEN 1 AND 5),
  rating_comment   text CHECK (length(rating_comment) <= 1000),
  rated_at         timestamptz,
  created_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (status NOT IN ('resolved','closed') OR resolution IS NOT NULL),
  CHECK ((rating IS NULL) = (rated_at IS NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES sp.installation_jobs(tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sp.invoices(tenant_id, id)
);
CREATE INDEX maintenance_requests_project ON sp.maintenance_requests (tenant_id, project_id);

CREATE FUNCTION sp.maintenance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.rating IS NOT NULL THEN RAISE EXCEPTION 'a request starts open and unrated' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.rating IS NOT NULL AND NEW.rating IS DISTINCT FROM OLD.rating THEN
    RAISE EXCEPTION 'the client rating cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.rating IS NOT NULL AND OLD.rating IS NULL AND OLD.status NOT IN ('resolved','closed') THEN
    RAISE EXCEPTION 'a request can be rated once it is resolved' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (OLD.status = 'open' AND NEW.status IN ('scheduled','resolved','cancelled')
         OR OLD.status = 'scheduled' AND NEW.status IN ('open','resolved','cancelled')
         OR OLD.status = 'resolved' AND NEW.status IN ('closed','open')) THEN
      RAISE EXCEPTION 'invalid maintenance transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'resolved' THEN NEW.resolved_at := now(); END IF;
    IF NEW.status = 'open' THEN NEW.resolved_at := NULL; END IF;
  END IF;
  IF OLD.status IN ('closed','cancelled') AND (to_jsonb(NEW) - 'rating' - 'rating_comment' - 'rated_at') <> (to_jsonb(OLD) - 'rating' - 'rating_comment' - 'rated_at') THEN
    RAISE EXCEPTION 'the request is %', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER maintenance_guard BEFORE INSERT OR UPDATE ON sp.maintenance_requests FOR EACH ROW EXECUTE FUNCTION sp.maintenance_guard();

-- ---------------------------------------------------------------------------
-- Requests for quotation to suppliers
-- ---------------------------------------------------------------------------
CREATE TABLE sp.rfqs (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  number       text NOT NULL,
  project_id   uuid,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  due_date     date,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','closed','cancelled')),
  notes        text,
  awarded_contact_id uuid,
  awarded_po_id      uuid,
  created_by   uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, awarded_contact_id) REFERENCES sp.contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, awarded_po_id) REFERENCES sp.purchase_orders(tenant_id, id)
);
CREATE TABLE sp.rfq_lines (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  rfq_id      uuid NOT NULL,
  sort        int NOT NULL DEFAULT 0,
  item_id     uuid NOT NULL,
  description text NOT NULL,
  quantity    numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit        text NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES sp.rfqs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id)
);
CREATE TABLE sp.rfq_suppliers (
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  rfq_id        uuid NOT NULL,
  contact_id    uuid NOT NULL,
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','responded','declined')),
  responded_at  timestamptz,
  note          text,
  PRIMARY KEY (tenant_id, rfq_id, contact_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES sp.rfqs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id)
);
CREATE TABLE sp.rfq_quotes (
  tenant_id       uuid NOT NULL DEFAULT sp.current_tenant(),
  rfq_id          uuid NOT NULL,
  contact_id      uuid NOT NULL,
  line_id         uuid NOT NULL,
  unit_price      numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  lead_time_days  int CHECK (lead_time_days BETWEEN 0 AND 365),
  note            text CHECK (length(note) <= 500),
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, rfq_id, contact_id, line_id),
  FOREIGN KEY (tenant_id, rfq_id, contact_id) REFERENCES sp.rfq_suppliers(tenant_id, rfq_id, contact_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, line_id) REFERENCES sp.rfq_lines(tenant_id, id) ON DELETE CASCADE
);
-- Quotes are accepted only while the request is open; lines are fixed once it is sent.
CREATE FUNCTION sp.rfq_quotes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.rfqs WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.rfq_id ELSE NEW.rfq_id END;
  IF v_status IS NOT NULL AND v_status <> 'sent' THEN
    RAISE EXCEPTION 'the request for quotation is % and does not take quotes', v_status USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP <> 'DELETE' AND NOT EXISTS (SELECT 1 FROM sp.rfq_lines WHERE id = NEW.line_id AND rfq_id = NEW.rfq_id) THEN
    RAISE EXCEPTION 'the line belongs to another request' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP <> 'DELETE' THEN NEW.submitted_at := now(); END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER rfq_quotes_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.rfq_quotes FOR EACH ROW EXECUTE FUNCTION sp.rfq_quotes_guard();
CREATE FUNCTION sp.rfq_lines_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.rfqs WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.rfq_id ELSE NEW.rfq_id END;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'the request was sent; its lines cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER rfq_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON sp.rfq_lines FOR EACH ROW EXECUTE FUNCTION sp.rfq_lines_lock();
CREATE FUNCTION sp.rfq_suppliers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM sp.contacts WHERE id = NEW.contact_id AND kind = 'supplier') THEN
    RAISE EXCEPTION 'only suppliers can be invited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rfq_suppliers_guard BEFORE INSERT ON sp.rfq_suppliers FOR EACH ROW EXECUTE FUNCTION sp.rfq_suppliers_guard();

-- Supplier confirmation of a purchase order (append-only).
CREATE TABLE sp.po_acknowledgements (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT sp.current_tenant(),
  po_id            uuid NOT NULL,
  contact_id       uuid NOT NULL,
  confirmed_date   date,
  note             text CHECK (length(note) <= 1000),
  created_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES sp.purchase_orders(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES sp.contacts(tenant_id, id)
);

CREATE FUNCTION sp.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
CREATE TRIGGER customer_approvals_append_only BEFORE UPDATE OR DELETE ON sp.customer_approvals FOR EACH ROW EXECUTE FUNCTION sp.append_only();
CREATE TRIGGER po_acknowledgements_append_only BEFORE UPDATE OR DELETE ON sp.po_acknowledgements FOR EACH ROW EXECUTE FUNCTION sp.append_only();

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['files','portal_messages','customer_approvals','warranties','maintenance_requests','rfqs','rfq_lines','rfq_suppliers','rfq_quotes','po_acknowledgements'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON sp.customer_approvals, sp.po_acknowledgements FROM sp_app;
REVOKE DELETE ON sp.portal_messages, sp.warranties FROM sp_app;

-- Own copy (not 010's), so each migration can be rolled back on its own; file bytes are not copied into the audit log.
CREATE FUNCTION sp.files_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sp.audit_log (tenant_id, action, entity, entity_id, before, after)
  VALUES (CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END, lower(TG_OP), 'files', CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'data' END, CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'data' END);
  RETURN NULL;
END $$;
CREATE TRIGGER files_audit AFTER INSERT OR DELETE OR UPDATE ON sp.files FOR EACH ROW EXECUTE FUNCTION sp.files_audit();
CREATE TRIGGER customer_approvals_audit AFTER INSERT ON sp.customer_approvals FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER warranties_audit AFTER INSERT OR UPDATE ON sp.warranties FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER maintenance_requests_audit AFTER INSERT OR UPDATE ON sp.maintenance_requests FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER rfqs_audit AFTER INSERT OR UPDATE OR DELETE ON sp.rfqs FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER po_acknowledgements_audit AFTER INSERT ON sp.po_acknowledgements FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

COMMIT;
