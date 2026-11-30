-- SMART PROJECTS — 008 Quotations: numbered quotations with versions, priced lines, totals calculated by the
-- database (single source of truth, mirrored by packages/measure/src/pricing.ts), a version status machine,
-- locking of everything but drafts, and per-tenant pricing settings (service rates, validity, margin warning).
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.pricing_settings (
  tenant_id   uuid PRIMARY KEY DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  updated_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sp.quotations (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id           uuid NOT NULL DEFAULT sp.current_tenant(),
  project_id          uuid NOT NULL,
  number              text NOT NULL,
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  client_contact_id   uuid,
  currency            char(3) NOT NULL DEFAULT 'SAR',
  valid_until         date,
  measurement_version int,
  created_by          uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, client_contact_id) REFERENCES sp.contacts(tenant_id, id)
);

CREATE TABLE sp.quotation_versions (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL DEFAULT sp.current_tenant(),
  quotation_id     uuid NOT NULL,
  version          int NOT NULL CHECK (version >= 1),
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','pending_approval','approved','sent','accepted','rejected','superseded')),
  discount_pct     numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  notes            text,
  terms            text,
  -- totals, maintained only by sp.quotation_recalc()
  subtotal         numeric(14,2) NOT NULL DEFAULT 0,
  discount_amount  numeric(14,2) NOT NULL DEFAULT 0,
  taxable          numeric(14,2) NOT NULL DEFAULT 0,
  vat              numeric(14,2) NOT NULL DEFAULT 0,
  total            numeric(14,2) NOT NULL DEFAULT 0,
  vat_breakdown    jsonb NOT NULL DEFAULT '[]',
  cost             numeric(14,2),
  cost_complete    boolean NOT NULL DEFAULT true,
  margin_pct       numeric(6,1),
  created_by       uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  submitted_by     uuid REFERENCES sp.users(id), submitted_at timestamptz,
  approved_by      uuid REFERENCES sp.users(id), approved_at  timestamptz,
  sent_at          timestamptz,
  decided_at       timestamptz,
  decision_note    text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, quotation_id, version),
  FOREIGN KEY (tenant_id, quotation_id) REFERENCES sp.quotations(tenant_id, id) ON DELETE CASCADE
);
-- At most one version being worked on, and at most one accepted, per quotation.
CREATE UNIQUE INDEX quotation_versions_one_open ON sp.quotation_versions (quotation_id) WHERE status IN ('draft','pending_approval');
CREATE UNIQUE INDEX quotation_versions_one_accepted ON sp.quotation_versions (quotation_id) WHERE status = 'accepted';

CREATE TABLE sp.quotation_lines (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  version_id    uuid NOT NULL,
  sort          int NOT NULL DEFAULT 0,
  group_label   text,
  kind          text NOT NULL CHECK (kind IN ('material','service','installation','transport','other')),
  item_id       uuid,
  opening_ref   uuid,
  description   text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  quantity      numeric(14,3) NOT NULL CHECK (quantity >= 0),
  unit          text NOT NULL,
  unit_price    numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  discount_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  vat_rate      numeric(5,2) NOT NULL DEFAULT 15 CHECK (vat_rate BETWEEN 0 AND 100),
  unit_cost     numeric(14,2) CHECK (unit_cost >= 0),
  net           numeric(14,2) GENERATED ALWAYS AS (round(quantity * unit_price * (1 - discount_pct / 100), 2)) STORED,
  FOREIGN KEY (tenant_id, version_id) REFERENCES sp.quotation_versions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id)
);
CREATE INDEX quotation_lines_version ON sp.quotation_lines (tenant_id, version_id, sort);

-- ---------------------------------------------------------------------------
-- Totals: the only place amounts are computed (see pricing.ts for the same rules).
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.quotation_recalc(p_version uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h numeric; v_sub numeric; v_cost numeric; v_any_cost boolean; v_complete boolean; v_disc numeric; v_vat numeric; v_brk jsonb;
BEGIN
  SELECT discount_pct INTO h FROM sp.quotation_versions WHERE id = p_version;
  IF h IS NULL THEN RETURN; END IF;                                   -- version being deleted
  SELECT coalesce(sum(net), 0),
         coalesce(sum(round(quantity * unit_cost, 2)) FILTER (WHERE unit_cost IS NOT NULL), 0),
         coalesce(bool_or(unit_cost IS NOT NULL), false),
         coalesce(bool_and(unit_cost IS NOT NULL OR net = 0), true)
    INTO v_sub, v_cost, v_any_cost, v_complete
    FROM sp.quotation_lines WHERE version_id = p_version;
  v_disc := round(v_sub * h / 100, 2);
  SELECT coalesce(sum(vat), 0),
         coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'taxable', taxable, 'vat', vat) ORDER BY rate), '[]')
    INTO v_vat, v_brk
    FROM (SELECT vat_rate AS rate, round(sum(net) * (1 - h / 100), 2) AS taxable,
                 round(sum(net) * (1 - h / 100) * vat_rate / 100, 2) AS vat
          FROM sp.quotation_lines WHERE version_id = p_version GROUP BY vat_rate) r;
  UPDATE sp.quotation_versions SET
    subtotal = v_sub, discount_amount = v_disc, taxable = v_sub - v_disc, vat = v_vat, total = v_sub - v_disc + v_vat,
    vat_breakdown = v_brk, cost = CASE WHEN v_any_cost THEN v_cost END, cost_complete = v_complete,
    margin_pct = CASE WHEN v_sub - v_disc > 0 AND v_complete THEN round((v_sub - v_disc - v_cost) / (v_sub - v_disc) * 100, 1) END
  WHERE id = p_version;
END $$;

CREATE FUNCTION sp.quotation_lines_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sp.quotation_recalc(CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END);
  IF TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id THEN PERFORM sp.quotation_recalc(OLD.version_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER quotation_lines_changed AFTER INSERT OR UPDATE OR DELETE ON sp.quotation_lines FOR EACH ROW EXECUTE FUNCTION sp.quotation_lines_changed();

CREATE FUNCTION sp.quotation_versions_discount_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM sp.quotation_recalc(NEW.id); RETURN NULL; END $$;
CREATE TRIGGER quotation_versions_discount_changed AFTER UPDATE OF discount_pct ON sp.quotation_versions
  FOR EACH ROW WHEN (NEW.discount_pct IS DISTINCT FROM OLD.discount_pct) EXECUTE FUNCTION sp.quotation_versions_discount_changed();

-- Lines can only change while their version is a draft.
CREATE FUNCTION sp.quotation_lines_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.quotation_versions WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'quotation version is locked (%); create a new version to change it', v_status USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER quotation_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON sp.quotation_lines FOR EACH ROW EXECUTE FUNCTION sp.quotation_lines_lock();

-- Version status machine; content (discount, notes, terms) is editable only as a draft.
CREATE FUNCTION sp.quotation_versions_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    IF OLD.status <> 'draft' AND (NEW.discount_pct IS DISTINCT FROM OLD.discount_pct OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.terms IS DISTINCT FROM OLD.terms) THEN
      RAISE EXCEPTION 'quotation version is locked (%); create a new version to change it', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'pending_approval' THEN
    IF NOT EXISTS (SELECT 1 FROM sp.quotation_lines WHERE version_id = NEW.id) THEN
      RAISE EXCEPTION 'a quotation needs at least one line' USING ERRCODE = 'check_violation';
    END IF;
    NEW.submitted_by := sp.current_user_id(); NEW.submitted_at := now();
  ELSIF OLD.status = 'pending_approval' AND NEW.status = 'draft' THEN
    NEW.submitted_by := NULL; NEW.submitted_at := NULL;
  ELSIF OLD.status = 'pending_approval' AND NEW.status = 'approved' THEN
    NEW.approved_by := sp.current_user_id(); NEW.approved_at := now();
  ELSIF OLD.status = 'approved' AND NEW.status = 'sent' THEN
    NEW.sent_at := now();
  ELSIF OLD.status = 'sent' AND NEW.status IN ('accepted','rejected') THEN
    NEW.decided_at := now();
  ELSIF NEW.status = 'superseded' AND OLD.status IN ('draft','pending_approval','approved','sent','rejected') THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'invalid quotation transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_versions_transition BEFORE UPDATE ON sp.quotation_versions FOR EACH ROW EXECUTE FUNCTION sp.quotation_versions_transition();

CREATE FUNCTION sp.quotation_versions_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'a quotation version starts as draft' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_versions_insert BEFORE INSERT ON sp.quotation_versions FOR EACH ROW EXECUTE FUNCTION sp.quotation_versions_insert();

-- ---------------------------------------------------------------------------
-- RLS, audit, grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pricing_settings','quotations','quotation_versions','quotation_lines'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
CREATE TRIGGER quotations_audit AFTER INSERT OR UPDATE OR DELETE ON sp.quotations FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER quotation_lines_audit AFTER INSERT OR UPDATE OR DELETE ON sp.quotation_lines FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
-- Versions: audit decisions and content changes, not every recalculation of totals.
CREATE TRIGGER quotation_versions_audit AFTER INSERT OR DELETE OR UPDATE OF status, discount_pct, notes, terms ON sp.quotation_versions
  FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER pricing_settings_audit AFTER INSERT OR UPDATE ON sp.pricing_settings FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
REVOKE DELETE ON sp.quotation_versions FROM sp_app;   -- versions are history; quotations in draft can still be deleted as a whole

COMMIT;
