-- SMART PROJECTS — 011 Finance: customer tax invoices and credit notes, receipts, supplier invoices and payments.
-- Adds tables only (no change to existing tables). Rollback: 011_finance.down.sql.
-- Rules enforced here (not only in the application):
--   * an invoice gets its number only when it is issued (gapless, in the issuing transaction) and is then final;
--     corrections are credit notes, never edits or deletions;
--   * credit notes cannot exceed what is left of the original invoice; milestone invoices cannot exceed 100 % of the
--     accepted quotation;
--   * receipts cannot exceed what is still due on the invoice; receipts are never deleted, only voided with a reason;
--   * supplier payments need approval by someone other than the requester, and cannot exceed the supplier invoice.
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.finance_settings (
  tenant_id   uuid PRIMARY KEY DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  updated_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Customer invoices and credit notes
-- ---------------------------------------------------------------------------
CREATE TABLE sp.invoices (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  number                text,                               -- assigned at issue
  kind                  text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice','credit_note')),
  original_invoice_id   uuid,                               -- credit notes only
  project_id            uuid NOT NULL,
  quotation_version_id  uuid,
  milestone_pct         numeric(5,2) CHECK (milestone_pct > 0 AND milestone_pct <= 100),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued')),
  invoice_type          text CHECK (invoice_type IN ('standard','simplified')),   -- B2B tax invoice / B2C simplified
  title                 text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  supply_date           date,
  due_date              date,
  reason                text,                               -- credit notes: why
  notes                 text,
  buyer                 jsonb NOT NULL DEFAULT '{}',        -- frozen at issue
  seller                jsonb NOT NULL DEFAULT '{}',
  subtotal              numeric(14,2) NOT NULL DEFAULT 0,   -- totals maintained only by sp.invoice_recalc()
  vat                   numeric(14,2) NOT NULL DEFAULT 0,
  total                 numeric(14,2) NOT NULL DEFAULT 0,
  vat_breakdown         jsonb NOT NULL DEFAULT '[]',
  qr_tlv                text,
  issued_at             timestamptz,
  issued_by             uuid REFERENCES sp.users(id),
  created_by            uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((kind = 'credit_note') = (original_invoice_id IS NOT NULL)),
  CHECK (kind = 'invoice' OR (reason IS NOT NULL AND length(reason) >= 3)),
  CHECK (status = 'draft' OR (number IS NOT NULL AND issued_at IS NOT NULL AND qr_tlv IS NOT NULL AND invoice_type IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, original_invoice_id) REFERENCES sp.invoices(tenant_id, id),
  FOREIGN KEY (tenant_id, quotation_version_id) REFERENCES sp.quotation_versions(tenant_id, id)
);
CREATE INDEX invoices_project ON sp.invoices (tenant_id, project_id);

CREATE TABLE sp.invoice_lines (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  invoice_id    uuid NOT NULL,
  sort          int NOT NULL DEFAULT 0,
  description   text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  quantity      numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit          text NOT NULL,
  unit_price    numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  discount_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  vat_rate      numeric(5,2) NOT NULL DEFAULT 15 CHECK (vat_rate BETWEEN 0 AND 100),
  net           numeric(14,2) GENERATED ALWAYS AS (round(quantity * unit_price * (1 - discount_pct / 100), 2)) STORED,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sp.invoices(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX invoice_lines_invoice ON sp.invoice_lines (tenant_id, invoice_id, sort);

-- Same rounding rules as quotations (and packages/measure pricing.ts): VAT per rate on the summed nets.
CREATE FUNCTION sp.invoice_recalc(p_invoice uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_sub numeric; v_vat numeric; v_brk jsonb;
BEGIN
  SELECT coalesce(sum(net), 0) INTO v_sub FROM sp.invoice_lines WHERE invoice_id = p_invoice;
  SELECT coalesce(sum(vat), 0), coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'taxable', taxable, 'vat', vat) ORDER BY rate), '[]')
    INTO v_vat, v_brk
    FROM (SELECT vat_rate AS rate, sum(net) AS taxable, round(sum(net) * vat_rate / 100, 2) AS vat
          FROM sp.invoice_lines WHERE invoice_id = p_invoice GROUP BY vat_rate) r;
  UPDATE sp.invoices SET subtotal = v_sub, vat = v_vat, total = v_sub + v_vat, vat_breakdown = v_brk WHERE id = p_invoice;
END $$;
CREATE FUNCTION sp.invoice_lines_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM sp.invoice_recalc(CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END); RETURN NULL; END $$;
CREATE TRIGGER invoice_lines_changed AFTER INSERT OR UPDATE OR DELETE ON sp.invoice_lines FOR EACH ROW EXECUTE FUNCTION sp.invoice_lines_changed();

CREATE FUNCTION sp.invoice_lines_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM sp.invoices WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  IF v_status = 'issued' THEN
    RAISE EXCEPTION 'an issued invoice is final; issue a credit note instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoice_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON sp.invoice_lines FOR EACH ROW EXECUTE FUNCTION sp.invoice_lines_lock();

-- What a credit note can still take from an invoice, and what is still due on it.
CREATE FUNCTION sp.invoice_credited(p_invoice uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(total), 0) FROM sp.invoices WHERE original_invoice_id = p_invoice AND status = 'issued'
$$;

CREATE FUNCTION sp.invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_orig sp.invoices%ROWTYPE; v_pct numeric; v_paid numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'an invoice starts as draft' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.number IS NOT NULL THEN RAISE EXCEPTION 'invoice numbers are assigned when issuing' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'issued' THEN RAISE EXCEPTION 'an issued invoice cannot be deleted; issue a credit note' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  -- UPDATE
  IF OLD.status = 'issued' THEN
    -- Totals may be "recalculated" to the same values; anything else is refused.
    IF (to_jsonb(NEW) - 'subtotal' - 'vat' - 'total' - 'vat_breakdown') <> (to_jsonb(OLD) - 'subtotal' - 'vat' - 'total' - 'vat_breakdown')
       OR (NEW.subtotal, NEW.vat, NEW.total) IS DISTINCT FROM (OLD.subtotal, OLD.vat, OLD.total) THEN
      RAISE EXCEPTION 'an issued invoice is final; issue a credit note instead' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'issued' THEN
    IF NEW.total <= 0 THEN RAISE EXCEPTION 'an invoice needs at least one line with a value' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.kind = 'credit_note' THEN
      SELECT * INTO v_orig FROM sp.invoices WHERE id = NEW.original_invoice_id FOR UPDATE;
      IF v_orig.status <> 'issued' OR v_orig.kind <> 'invoice' THEN
        RAISE EXCEPTION 'a credit note must refer to an issued invoice' USING ERRCODE = 'check_violation';
      END IF;
      SELECT coalesce(sum(amount), 0) INTO v_paid FROM sp.receipts WHERE invoice_id = v_orig.id AND status = 'posted';
      IF NEW.total > v_orig.total - sp.invoice_credited(v_orig.id) - v_paid THEN
        RAISE EXCEPTION 'credit note % is more than what remains unpaid and uncredited on the invoice (%)', NEW.total,
          v_orig.total - sp.invoice_credited(v_orig.id) - v_paid USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW.milestone_pct IS NOT NULL THEN
      PERFORM 1 FROM sp.quotation_versions WHERE id = NEW.quotation_version_id FOR UPDATE;
      SELECT coalesce(sum(milestone_pct), 0) INTO v_pct FROM sp.invoices
        WHERE quotation_version_id = NEW.quotation_version_id AND status = 'issued' AND kind = 'invoice' AND id <> NEW.id;
      IF v_pct + NEW.milestone_pct > 100 THEN
        RAISE EXCEPTION 'milestones would exceed 100%% of the quotation (already % %%)', v_pct USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    NEW.issued_by := sp.current_user_id();
  ELSIF NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'invalid invoice transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.invoices FOR EACH ROW EXECUTE FUNCTION sp.invoices_guard();

-- ---------------------------------------------------------------------------
-- Receipts from customers
-- ---------------------------------------------------------------------------
CREATE TABLE sp.receipts (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant(),
  number        text NOT NULL,
  project_id    uuid NOT NULL,
  invoice_id    uuid,                                    -- null = on account (e.g. a deposit before invoicing)
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  method        text NOT NULL CHECK (method IN ('cash','bank_transfer','card','cheque')),
  reference     text,
  received_on   date NOT NULL,
  notes         text,
  status        text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','voided')),
  void_reason   text,
  voided_by     uuid REFERENCES sp.users(id),
  voided_at     timestamptz,
  created_by    uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (status = 'posted' OR (void_reason IS NOT NULL AND length(void_reason) >= 3)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sp.invoices(tenant_id, id)
);
CREATE INDEX receipts_project ON sp.receipts (tenant_id, project_id);

CREATE FUNCTION sp.receipts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_inv sp.invoices%ROWTYPE; v_paid numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'posted' THEN RAISE EXCEPTION 'a receipt starts as posted' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.invoice_id IS NOT NULL THEN
      SELECT * INTO v_inv FROM sp.invoices WHERE id = NEW.invoice_id FOR UPDATE;      -- serialise payments of one invoice
      IF v_inv.status <> 'issued' OR v_inv.kind <> 'invoice' THEN
        RAISE EXCEPTION 'payments are recorded against issued invoices' USING ERRCODE = 'check_violation';
      END IF;
      IF v_inv.project_id <> NEW.project_id THEN RAISE EXCEPTION 'the invoice belongs to another project' USING ERRCODE = 'check_violation'; END IF;
      SELECT coalesce(sum(amount), 0) INTO v_paid FROM sp.receipts WHERE invoice_id = NEW.invoice_id AND status = 'posted';
      IF NEW.amount > v_inv.total - sp.invoice_credited(v_inv.id) - v_paid THEN
        RAISE EXCEPTION 'payment % is more than the balance due (%)', NEW.amount, v_inv.total - sp.invoice_credited(v_inv.id) - v_paid
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'receipts are never deleted; void them with a reason' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.status = 'voided' OR (to_jsonb(NEW) - 'status' - 'void_reason' - 'voided_by' - 'voided_at') <> (to_jsonb(OLD) - 'status' - 'void_reason' - 'voided_by' - 'voided_at') THEN
    RAISE EXCEPTION 'a receipt cannot be changed; void it and record a new one' USING ERRCODE = 'check_violation';
  END IF;
  NEW.voided_by := sp.current_user_id(); NEW.voided_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER receipts_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.receipts FOR EACH ROW EXECUTE FUNCTION sp.receipts_guard();

-- ---------------------------------------------------------------------------
-- Supplier invoices and payments
-- ---------------------------------------------------------------------------
CREATE TABLE sp.supplier_invoices (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  supplier_contact_id   uuid NOT NULL,
  supplier_ref          text NOT NULL CHECK (length(supplier_ref) BETWEEN 1 AND 60),   -- the supplier's own invoice number
  po_id                 uuid,
  project_id            uuid,
  invoice_date          date NOT NULL,
  due_date              date,
  subtotal              numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  vat                   numeric(14,2) NOT NULL CHECK (vat >= 0),
  total                 numeric(14,2) GENERATED ALWAYS AS (subtotal + vat) STORED,
  received_value        numeric(14,2),                     -- PO match: value of goods received not yet invoiced, at order cost
  variance              numeric(14,2),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  notes                 text,
  decision_note         text,
  created_by            uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  approved_by           uuid REFERENCES sp.users(id),
  approved_at           timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, supplier_contact_id, supplier_ref),       -- the same supplier invoice cannot be booked twice
  FOREIGN KEY (tenant_id, supplier_contact_id) REFERENCES sp.contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES sp.purchase_orders(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id)
);

CREATE FUNCTION sp.supplier_invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'a supplier invoice starts as draft' USING ERRCODE = 'check_violation'; END IF;
    IF NOT EXISTS (SELECT 1 FROM sp.contacts WHERE id = NEW.supplier_contact_id AND kind = 'supplier') THEN
      RAISE EXCEPTION 'the contact must be a supplier' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'only draft supplier invoices can be deleted' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'supplier invoice is % and cannot change', OLD.status USING ERRCODE = 'check_violation'; END IF;
  IF NEW.status = 'approved' THEN
    IF NEW.created_by = sp.current_user_id() AND EXISTS (
         SELECT 1 FROM sp.memberships m WHERE m.is_active AND m.kind = 'staff' AND m.user_id <> sp.current_user_id()
           AND sp.has_permission(m.user_id, 'finance.approve')) THEN
      RAISE EXCEPTION 'the person who entered a supplier invoice cannot approve it' USING ERRCODE = 'check_violation';
    END IF;
    NEW.approved_by := sp.current_user_id(); NEW.approved_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.supplier_invoices FOR EACH ROW EXECUTE FUNCTION sp.supplier_invoices_guard();

CREATE TABLE sp.supplier_payments (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  number                text NOT NULL,
  supplier_invoice_id   uuid NOT NULL,
  amount                numeric(14,2) NOT NULL CHECK (amount > 0),
  method                text NOT NULL CHECK (method IN ('cash','bank_transfer','card','cheque')),
  reference             text,
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','rejected')),
  requested_by          uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  requested_at          timestamptz NOT NULL DEFAULT now(),
  approved_by           uuid REFERENCES sp.users(id), approved_at timestamptz,
  paid_by               uuid REFERENCES sp.users(id), paid_at timestamptz, paid_on date,
  decision_note         text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, supplier_invoice_id) REFERENCES sp.supplier_invoices(tenant_id, id)
);

CREATE FUNCTION sp.supplier_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_inv sp.supplier_invoices%ROWTYPE; v_used numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payments are never deleted; reject them with a reason' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN RAISE EXCEPTION 'a payment starts as a pending request' USING ERRCODE = 'check_violation'; END IF;
    SELECT * INTO v_inv FROM sp.supplier_invoices WHERE id = NEW.supplier_invoice_id FOR UPDATE;
    IF v_inv.status <> 'approved' THEN RAISE EXCEPTION 'pay only approved supplier invoices' USING ERRCODE = 'check_violation'; END IF;
    SELECT coalesce(sum(amount), 0) INTO v_used FROM sp.supplier_payments WHERE supplier_invoice_id = NEW.supplier_invoice_id AND status <> 'rejected';
    IF NEW.amount > v_inv.total - v_used THEN
      RAISE EXCEPTION 'payment % is more than what is left to pay (%)', NEW.amount, v_inv.total - v_used USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'approved_by' - 'approved_at' - 'paid_by' - 'paid_at' - 'paid_on' - 'decision_note' - 'reference')
     <> (to_jsonb(OLD) - 'status' - 'approved_by' - 'approved_at' - 'paid_by' - 'paid_at' - 'paid_on' - 'decision_note' - 'reference') THEN
    RAISE EXCEPTION 'a payment request cannot be changed; reject it and request a new one' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    -- Four eyes, always: money leaves the company only with a second person's approval.
    IF OLD.requested_by = sp.current_user_id() THEN
      RAISE EXCEPTION 'the person who requested a payment cannot approve it' USING ERRCODE = 'check_violation';
    END IF;
    NEW.approved_by := sp.current_user_id(); NEW.approved_at := now();
  ELSIF OLD.status = 'pending' AND NEW.status = 'rejected' THEN
    IF NEW.decision_note IS NULL OR length(NEW.decision_note) < 3 THEN RAISE EXCEPTION 'a rejection needs a reason' USING ERRCODE = 'check_violation'; END IF;
  ELSIF OLD.status = 'approved' AND NEW.status = 'paid' THEN
    NEW.paid_by := sp.current_user_id(); NEW.paid_at := now(); NEW.paid_on := coalesce(NEW.paid_on, sp.today());
  ELSE
    RAISE EXCEPTION 'invalid payment transition % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON sp.supplier_payments FOR EACH ROW EXECUTE FUNCTION sp.supplier_payments_guard();

-- ---------------------------------------------------------------------------
-- RLS, grants, audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_settings','invoices','invoice_lines','receipts','supplier_invoices','supplier_payments'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
END $$;
REVOKE DELETE ON sp.receipts, sp.supplier_payments FROM sp_app;
GRANT EXECUTE ON FUNCTION sp.invoice_credited(uuid) TO sp_app;

CREATE TRIGGER invoices_audit AFTER INSERT OR DELETE OR UPDATE OF status, title, due_date, supply_date, notes, buyer ON sp.invoices
  FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER invoice_lines_audit AFTER INSERT OR UPDATE OR DELETE ON sp.invoice_lines FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER receipts_audit AFTER INSERT OR UPDATE ON sp.receipts FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER supplier_invoices_audit AFTER INSERT OR UPDATE OR DELETE ON sp.supplier_invoices FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER supplier_payments_audit AFTER INSERT OR UPDATE ON sp.supplier_payments FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER finance_settings_audit AFTER INSERT OR UPDATE ON sp.finance_settings FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

COMMIT;
