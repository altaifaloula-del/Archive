-- SMART PROJECTS — 009 Procurement & inventory.
-- Adds tables only (no change to existing tables). Rollback: 009_procurement_inventory.down.sql.
--   warehouses            per branch
--   purchase_orders       numbered, per supplier, optional project, status machine, totals computed here
--   purchase_order_lines  content locked unless draft; received_qty maintained only by receipts
--   stock_documents       receipt | issue | return | transfer | adjustment — append-only, numbered
--   stock_movements       the ledger: signed quantities, append-only
--   stock_levels          balance + moving average cost per item and warehouse, maintained only by the ledger
--                         trigger; CHECK quantity >= 0 makes negative stock impossible, even under concurrency.
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.warehouses (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  branch_id   uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  address     text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sp.branches(tenant_id, id)
);

CREATE TABLE sp.purchase_orders (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  number                text NOT NULL,
  supplier_contact_id   uuid NOT NULL,
  warehouse_id          uuid NOT NULL,               -- delivery destination
  project_id            uuid,                        -- ordered for a project (optional: stock replenishment)
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN
                        ('draft','pending_approval','approved','sent','partially_received','received','cancelled','closed')),
  expected_date         date,
  notes                 text,
  currency              char(3) NOT NULL DEFAULT 'SAR',
  subtotal              numeric(14,2) NOT NULL DEFAULT 0,   -- totals maintained only by sp.po_recalc()
  vat                   numeric(14,2) NOT NULL DEFAULT 0,
  total                 numeric(14,2) NOT NULL DEFAULT 0,
  created_by            uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  submitted_by          uuid REFERENCES sp.users(id), submitted_at timestamptz,
  approved_by           uuid REFERENCES sp.users(id), approved_at  timestamptz,
  sent_at               timestamptz,
  closed_at             timestamptz,
  status_note           text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, supplier_contact_id) REFERENCES sp.contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sp.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX purchase_orders_project ON sp.purchase_orders (tenant_id, project_id);
CREATE INDEX purchase_orders_status ON sp.purchase_orders (tenant_id, status);

CREATE TABLE sp.purchase_order_lines (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id           uuid NOT NULL DEFAULT sp.current_tenant(),
  po_id               uuid NOT NULL,
  sort                int NOT NULL DEFAULT 0,
  item_id             uuid NOT NULL,
  description         text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  quantity            numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit                text NOT NULL,
  unit_cost           numeric(14,2) NOT NULL CHECK (unit_cost >= 0),
  vat_rate            numeric(5,2) NOT NULL DEFAULT 15 CHECK (vat_rate BETWEEN 0 AND 100),
  received_qty        numeric(14,3) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  net                 numeric(14,2) GENERATED ALWAYS AS (round(quantity * unit_cost, 2)) STORED,
  UNIQUE (tenant_id, id),
  CHECK (received_qty <= quantity),
  FOREIGN KEY (tenant_id, po_id) REFERENCES sp.purchase_orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id)
);
CREATE INDEX purchase_order_lines_po ON sp.purchase_order_lines (tenant_id, po_id, sort);
CREATE INDEX purchase_order_lines_item ON sp.purchase_order_lines (tenant_id, item_id);

CREATE TABLE sp.stock_documents (
  id                uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id         uuid NOT NULL DEFAULT sp.current_tenant(),
  number            text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('receipt','issue','return','transfer','adjustment')),
  warehouse_id      uuid NOT NULL,
  to_warehouse_id   uuid,
  project_id        uuid,
  po_id             uuid,
  note              text,
  created_by        uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((kind = 'transfer') = (to_warehouse_id IS NOT NULL) AND to_warehouse_id IS DISTINCT FROM warehouse_id),
  CHECK ((kind = 'receipt') = (po_id IS NOT NULL)),
  CHECK (kind NOT IN ('issue','return') OR project_id IS NOT NULL),
  CHECK (kind <> 'adjustment' OR length(coalesce(note, '')) >= 3),   -- a count correction must say why
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sp.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES sp.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES sp.purchase_orders(tenant_id, id)
);

CREATE TABLE sp.stock_movements (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  document_id   uuid NOT NULL,
  item_id       uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  quantity      numeric(14,3) NOT NULL CHECK (quantity <> 0),   -- + in, − out
  unit_cost     numeric(14,4),                                  -- set by the ledger trigger when not given
  po_line_id    uuid,
  project_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sp.stock_documents(tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sp.warehouses(tenant_id, id),
  FOREIGN KEY (tenant_id, po_line_id) REFERENCES sp.purchase_order_lines(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);
CREATE INDEX stock_movements_item ON sp.stock_movements (tenant_id, item_id, warehouse_id, id);
CREATE INDEX stock_movements_project ON sp.stock_movements (tenant_id, project_id, item_id) WHERE project_id IS NOT NULL;
CREATE INDEX stock_movements_document ON sp.stock_movements (tenant_id, document_id);

CREATE TABLE sp.stock_levels (
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  item_id       uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  quantity      numeric(14,3) NOT NULL DEFAULT 0 CONSTRAINT stock_not_negative CHECK (quantity >= 0),
  avg_cost      numeric(14,4) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  min_qty       numeric(14,3) CHECK (min_qty >= 0),            -- reorder point (optional)
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, item_id, warehouse_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sp.warehouses(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Purchase order totals (same rules as quotations without discounts).
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.po_recalc(p_po uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_sub numeric; v_vat numeric;
BEGIN
  SELECT coalesce(sum(net), 0) INTO v_sub FROM sp.purchase_order_lines WHERE po_id = p_po;
  SELECT coalesce(sum(round(s * vat_rate / 100, 2)), 0) INTO v_vat
    FROM (SELECT vat_rate, sum(net) s FROM sp.purchase_order_lines WHERE po_id = p_po GROUP BY vat_rate) r;
  UPDATE sp.purchase_orders SET subtotal = v_sub, vat = v_vat, total = v_sub + v_vat WHERE id = p_po;
END $$;

CREATE FUNCTION sp.po_lines_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.quantity = OLD.quantity AND NEW.unit_cost = OLD.unit_cost AND NEW.vat_rate = OLD.vat_rate THEN RETURN NULL; END IF;
  PERFORM sp.po_recalc(CASE WHEN TG_OP = 'DELETE' THEN OLD.po_id ELSE NEW.po_id END);
  RETURN NULL;
END $$;
CREATE TRIGGER po_lines_changed AFTER INSERT OR UPDATE OR DELETE ON sp.purchase_order_lines FOR EACH ROW EXECUTE FUNCTION sp.po_lines_changed();

-- Lines change only while the order is a draft. Receiving changes received_qty alone (through the ledger).
CREATE FUNCTION sp.po_lines_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.purchase_orders WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.po_id ELSE NEW.po_id END;
  -- (net is a generated column: not yet computed in a BEFORE trigger, so it is left out of the comparison)
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'received_qty' - 'net') = (to_jsonb(OLD) - 'received_qty' - 'net') THEN RETURN NEW; END IF;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'purchase order is locked (%)', v_status USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER po_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON sp.purchase_order_lines FOR EACH ROW EXECUTE FUNCTION sp.po_lines_lock();

-- Status machine. Receiving statuses are set by the ledger only (see stock_apply), never directly.
CREATE FUNCTION sp.po_transition() RETURNS trigger LANGUAGE plpgsql AS $$
-- Receiving statuses come only from sp.stock_apply (SECURITY DEFINER, runs as the owner, which is not an sp_app member).
DECLARE internal boolean := NOT pg_has_role(current_user, 'sp_app', 'MEMBER');
BEGIN
  IF NEW.status = OLD.status THEN
    IF OLD.status <> 'draft' AND (NEW.supplier_contact_id, NEW.warehouse_id, NEW.project_id, NEW.notes, NEW.expected_date)
         IS DISTINCT FROM (OLD.supplier_contact_id, OLD.warehouse_id, OLD.project_id, OLD.notes, OLD.expected_date) THEN
      RAISE EXCEPTION 'purchase order is locked (%)', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'pending_approval' THEN
    IF NOT EXISTS (SELECT 1 FROM sp.purchase_order_lines WHERE po_id = NEW.id) THEN
      RAISE EXCEPTION 'a purchase order needs at least one line' USING ERRCODE = 'check_violation';
    END IF;
    NEW.submitted_by := sp.current_user_id(); NEW.submitted_at := now();
  ELSIF OLD.status = 'pending_approval' AND NEW.status = 'draft' THEN
    NEW.submitted_by := NULL; NEW.submitted_at := NULL;
  ELSIF OLD.status = 'pending_approval' AND NEW.status = 'approved' THEN
    NEW.approved_by := sp.current_user_id(); NEW.approved_at := now();
  ELSIF OLD.status = 'approved' AND NEW.status = 'sent' THEN
    NEW.sent_at := now();
  ELSIF internal AND OLD.status IN ('approved','sent','partially_received') AND NEW.status IN ('partially_received','received') THEN
    IF NEW.status = 'received' THEN NEW.closed_at := now(); END IF;
  ELSIF NEW.status = 'cancelled' AND OLD.status IN ('draft','pending_approval','approved','sent') THEN
    IF EXISTS (SELECT 1 FROM sp.purchase_order_lines WHERE po_id = NEW.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'goods were received; close the order instead of cancelling' USING ERRCODE = 'check_violation';
    END IF;
    NEW.closed_at := now();
  ELSIF NEW.status = 'closed' AND OLD.status = 'partially_received' THEN   -- short-close: the rest will not come
    NEW.closed_at := now();
  ELSE
    RAISE EXCEPTION 'invalid purchase order transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER po_transition BEFORE UPDATE ON sp.purchase_orders FOR EACH ROW EXECUTE FUNCTION sp.po_transition();

CREATE FUNCTION sp.po_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'a purchase order starts as draft' USING ERRCODE = 'check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM sp.contacts WHERE id = NEW.supplier_contact_id AND kind = 'supplier') THEN
    RAISE EXCEPTION 'the purchase order contact must be a supplier' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER po_insert BEFORE INSERT ON sp.purchase_orders FOR EACH ROW EXECUTE FUNCTION sp.po_insert();

-- ---------------------------------------------------------------------------
-- The ledger. Every movement updates the balance and moving average cost atomically.
-- SECURITY DEFINER: the application role can read but never write stock_levels or received_qty itself.
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.stock_apply() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
DECLARE
  d sp.stock_documents%ROWTYPE; lvl sp.stock_levels%ROWTYPE; pol sp.purchase_order_lines%ROWTYPE;
  v_status text; v_open numeric;
BEGIN
  SELECT * INTO d FROM sp.stock_documents WHERE id = NEW.document_id;
  -- Which signs and warehouses each document kind allows.
  IF d.kind = 'receipt' AND (NEW.quantity < 0 OR NEW.po_line_id IS NULL OR NEW.warehouse_id <> d.warehouse_id)
     OR d.kind = 'issue' AND (NEW.quantity > 0 OR NEW.warehouse_id <> d.warehouse_id)
     OR d.kind = 'return' AND (NEW.quantity < 0 OR NEW.warehouse_id <> d.warehouse_id)
     OR d.kind = 'transfer' AND NOT (NEW.quantity < 0 AND NEW.warehouse_id = d.warehouse_id OR NEW.quantity > 0 AND NEW.warehouse_id = d.to_warehouse_id)
     OR d.kind = 'adjustment' AND NEW.warehouse_id <> d.warehouse_id
     OR d.kind <> 'receipt' AND NEW.po_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'movement does not match its % document', d.kind USING ERRCODE = 'check_violation';
  END IF;
  NEW.project_id := d.project_id;
  IF (SELECT kind FROM sp.items WHERE id = NEW.item_id) = 'service' THEN
    RAISE EXCEPTION 'services are not stocked' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO sp.stock_levels (tenant_id, item_id, warehouse_id) VALUES (NEW.tenant_id, NEW.item_id, NEW.warehouse_id)
    ON CONFLICT DO NOTHING;
  SELECT * INTO lvl FROM sp.stock_levels WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id FOR UPDATE;

  IF d.kind = 'receipt' THEN
    SELECT * INTO pol FROM sp.purchase_order_lines WHERE id = NEW.po_line_id FOR UPDATE;
    SELECT status INTO v_status FROM sp.purchase_orders WHERE id = d.po_id;
    IF pol.po_id IS DISTINCT FROM d.po_id OR pol.item_id <> NEW.item_id THEN
      RAISE EXCEPTION 'receipt line does not belong to the purchase order' USING ERRCODE = 'check_violation';
    END IF;
    IF v_status NOT IN ('approved','sent','partially_received') THEN
      RAISE EXCEPTION 'cannot receive against a % purchase order', v_status USING ERRCODE = 'check_violation';
    END IF;
    IF pol.received_qty + NEW.quantity > pol.quantity THEN
      RAISE EXCEPTION 'receiving % exceeds the open quantity %', NEW.quantity, pol.quantity - pol.received_qty USING ERRCODE = 'check_violation';
    END IF;
    NEW.unit_cost := pol.unit_cost;
    UPDATE sp.purchase_order_lines SET received_qty = received_qty + NEW.quantity WHERE id = pol.id;
    SELECT sum(quantity - received_qty) INTO v_open FROM sp.purchase_order_lines WHERE po_id = d.po_id;
    UPDATE sp.purchase_orders SET status = CASE WHEN v_open = 0 THEN 'received' ELSE 'partially_received' END
      WHERE id = d.po_id AND status <> CASE WHEN v_open = 0 THEN 'received' ELSE 'partially_received' END;
  END IF;

  IF NEW.quantity < 0 THEN
    NEW.unit_cost := lvl.avg_cost;                                -- goods leave at the current average cost
  ELSIF NEW.unit_cost IS NULL THEN
    NEW.unit_cost := lvl.avg_cost;                                -- e.g. a count surplus with no price given
  END IF;

  UPDATE sp.stock_levels SET
    avg_cost = CASE WHEN NEW.quantity > 0 AND lvl.quantity + NEW.quantity > 0
                    THEN round((lvl.quantity * lvl.avg_cost + NEW.quantity * NEW.unit_cost) / (lvl.quantity + NEW.quantity), 4)
                    ELSE avg_cost END,
    quantity = quantity + NEW.quantity,    -- CHECK stock_not_negative stops over-issuing
    updated_at = now()
  WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_apply BEFORE INSERT ON sp.stock_movements FOR EACH ROW EXECUTE FUNCTION sp.stock_apply();

-- The ledger and its documents are history.
CREATE FUNCTION sp.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
-- Statement-level, so it fires even when no row matches, and also on TRUNCATE.
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sp.stock_movements FOR EACH STATEMENT EXECUTE FUNCTION sp.reject_change();
CREATE TRIGGER stock_documents_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sp.stock_documents FOR EACH STATEMENT EXECUTE FUNCTION sp.reject_change();

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['warehouses','purchase_orders','purchase_order_lines','stock_documents','stock_movements','stock_levels'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON sp.warehouses TO sp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sp.purchase_orders TO sp_app;
GRANT SELECT, INSERT, DELETE ON sp.purchase_order_lines TO sp_app;
GRANT UPDATE (sort, description, quantity, unit, unit_cost, vat_rate) ON sp.purchase_order_lines TO sp_app;   -- not received_qty
GRANT SELECT, INSERT ON sp.stock_documents, sp.stock_movements TO sp_app;
GRANT SELECT ON sp.stock_levels TO sp_app;
GRANT UPDATE (min_qty) ON sp.stock_levels TO sp_app;
GRANT INSERT (tenant_id, item_id, warehouse_id, min_qty) ON sp.stock_levels TO sp_app;   -- set a reorder point before any stock exists

CREATE TRIGGER warehouses_audit AFTER INSERT OR UPDATE OR DELETE ON sp.warehouses FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER purchase_orders_audit AFTER INSERT OR DELETE OR UPDATE OF status, supplier_contact_id, warehouse_id, project_id, notes, expected_date
  ON sp.purchase_orders FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER purchase_order_lines_audit AFTER INSERT OR DELETE OR UPDATE OF description, quantity, unit_cost, vat_rate
  ON sp.purchase_order_lines FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER stock_documents_audit AFTER INSERT ON sp.stock_documents FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

COMMIT;
