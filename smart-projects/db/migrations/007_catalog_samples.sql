-- SMART PROJECTS — 007 Catalogue (categories, items with fabric attributes, prices, barcodes, suppliers),
-- append-only price history, physical sample tracking with an append-only movement log, and links from
-- measured openings to the fabric / lining / track chosen from the catalogue.
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.item_categories (
  id          uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant() REFERENCES sp.tenants(id),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name_ar     text NOT NULL,
  name_en     text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('fabric','lining','track','motor','blind_fabric','accessory','service','other')),
  sort        int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, kind),
  UNIQUE (tenant_id, key)
);

CREATE TABLE sp.items (
  id                   uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id            uuid NOT NULL DEFAULT sp.current_tenant(),
  category_id          uuid NOT NULL,
  kind                 text NOT NULL,
  sku                  text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$'),
  name_ar              text NOT NULL CHECK (length(name_ar) BETWEEN 1 AND 200),
  name_en              text,
  description          text,
  unit                 text NOT NULL CHECK (unit IN ('m','m2','each','set','roll')),
  sale_price           numeric(14,2) NOT NULL CHECK (sale_price >= 0),
  cost_price           numeric(14,2) CHECK (cost_price >= 0),
  vat_rate             numeric(5,2) NOT NULL DEFAULT 15 CHECK (vat_rate BETWEEN 0 AND 100),
  currency             char(3) NOT NULL DEFAULT 'SAR',
  fabric_width_mm      int CHECK (fabric_width_mm BETWEEN 900 AND 6000),
  pattern_repeat_mm    int CHECK (pattern_repeat_mm BETWEEN 0 AND 3000),
  lining_type          text CHECK (lining_type IN ('standard','blackout','thermal')),
  color_name           text,
  color_hex            text CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  composition          text,
  weight_gsm           int CHECK (weight_gsm BETWEEN 1 AND 5000),
  blackout             boolean NOT NULL DEFAULT false,
  fire_retardant       boolean NOT NULL DEFAULT false,
  barcode              text CHECK (barcode ~ '^[0-9A-Za-z-]{4,64}$'),
  supplier_contact_id  uuid,
  supplier_sku         text,
  lead_time_days       int CHECK (lead_time_days BETWEEN 0 AND 365),
  min_order_qty        numeric(12,3) CHECK (min_order_qty > 0),
  attributes           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, kind),
  UNIQUE (tenant_id, sku),
  -- the item's kind always equals its category's kind
  FOREIGN KEY (tenant_id, category_id, kind) REFERENCES sp.item_categories(tenant_id, id, kind),
  FOREIGN KEY (tenant_id, supplier_contact_id) REFERENCES sp.contacts(tenant_id, id),
  -- fabrics need a width for the measurement engine; linings need their type
  CHECK (kind NOT IN ('fabric','lining','blind_fabric') OR fabric_width_mm IS NOT NULL),
  CHECK (kind <> 'lining' OR lining_type IS NOT NULL)
);
CREATE UNIQUE INDEX items_barcode ON sp.items (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX items_search ON sp.items USING gin ((sku || ' ' || name_ar || ' ' || coalesce(name_en, '') || ' ' || coalesce(color_name, '')) gin_trgm_ops);
CREATE INDEX items_category ON sp.items (tenant_id, category_id);
CREATE TRIGGER items_touch BEFORE UPDATE ON sp.items FOR EACH ROW EXECUTE FUNCTION sp.touch_updated_at();

CREATE FUNCTION sp.items_supplier_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.supplier_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sp.contacts WHERE id = NEW.supplier_contact_id AND kind = 'supplier') THEN
    RAISE EXCEPTION 'the supplier must be a contact of kind supplier' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER items_supplier_check BEFORE INSERT OR UPDATE OF supplier_contact_id ON sp.items
  FOR EACH ROW EXECUTE FUNCTION sp.items_supplier_check();

-- ---------------------------------------------------------------------------
-- Price history: every price an item ever had, who set it and when.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.item_price_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT sp.current_tenant(),
  item_id     uuid NOT NULL,
  sale_price  numeric(14,2) NOT NULL,
  cost_price  numeric(14,2),
  changed_by  uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX item_price_history_item ON sp.item_price_history (tenant_id, item_id, id DESC);

CREATE FUNCTION sp.items_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.sale_price IS DISTINCT FROM OLD.sale_price OR NEW.cost_price IS DISTINCT FROM OLD.cost_price THEN
    INSERT INTO sp.item_price_history (tenant_id, item_id, sale_price, cost_price) VALUES (NEW.tenant_id, NEW.id, NEW.sale_price, NEW.cost_price);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER items_price_history AFTER INSERT OR UPDATE ON sp.items FOR EACH ROW EXECUTE FUNCTION sp.items_price_history();

-- ---------------------------------------------------------------------------
-- Physical samples (swatches, sample books) and where they are.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.samples (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL DEFAULT sp.current_tenant(),
  item_id               uuid NOT NULL,
  code                  text NOT NULL,
  location              text,
  status                text NOT NULL DEFAULT 'available' CHECK (status IN ('available','checked_out','lost','retired')),
  holder_contact_id     uuid,
  holder_membership_id  uuid,
  project_id            uuid,
  checked_out_at        timestamptz,
  due_back_at           date,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, item_id) REFERENCES sp.items(tenant_id, id),
  FOREIGN KEY (tenant_id, holder_contact_id) REFERENCES sp.contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, holder_membership_id) REFERENCES sp.memberships(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES sp.projects(tenant_id, id) ON DELETE SET NULL (project_id),
  -- checked out ⇔ exactly one holder; otherwise no holder
  CHECK ((status = 'checked_out') = ((holder_contact_id IS NOT NULL) <> (holder_membership_id IS NOT NULL))),
  CHECK (status = 'checked_out' OR (holder_contact_id IS NULL AND holder_membership_id IS NULL AND project_id IS NULL AND due_back_at IS NULL))
);

CREATE TABLE sp.sample_movements (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid NOT NULL DEFAULT sp.current_tenant(),
  sample_id      uuid NOT NULL,
  action         text NOT NULL CHECK (action IN ('created','checkout','return','lost','found','retired')),
  contact_id     uuid,
  membership_id  uuid,
  project_id     uuid,
  due_back_at    date,
  note           text,
  by_user        uuid DEFAULT sp.current_user_id() REFERENCES sp.users(id),
  at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, sample_id) REFERENCES sp.samples(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX sample_movements_sample ON sp.sample_movements (tenant_id, sample_id, id DESC);

-- Every status change writes the movement log (the API cannot forget it).
CREATE FUNCTION sp.samples_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_action text;
BEGIN
  IF TG_OP = 'INSERT' THEN v_action := 'created';
  ELSIF NEW.status = OLD.status THEN RETURN NULL;
  ELSIF NEW.status = 'checked_out' THEN v_action := 'checkout';
  ELSIF NEW.status = 'available' THEN v_action := CASE WHEN OLD.status = 'lost' THEN 'found' ELSE 'return' END;
  ELSIF NEW.status = 'lost' THEN v_action := 'lost';
  ELSE v_action := 'retired';
  END IF;
  INSERT INTO sp.sample_movements (tenant_id, sample_id, action, contact_id, membership_id, project_id, due_back_at, note)
  VALUES (NEW.tenant_id, NEW.id, v_action, NEW.holder_contact_id, NEW.holder_membership_id, NEW.project_id, NEW.due_back_at,
          nullif(current_setting('app.change_note', true), ''));
  RETURN NULL;
END $$;
CREATE TRIGGER samples_movement AFTER INSERT OR UPDATE ON sp.samples FOR EACH ROW EXECUTE FUNCTION sp.samples_movement();

-- ---------------------------------------------------------------------------
-- Openings ↔ catalogue: the fabric, lining and track chosen for a measured opening.
-- ---------------------------------------------------------------------------
ALTER TABLE sp.openings
  ADD COLUMN fabric_item_id uuid,
  ADD COLUMN fabric_item_kind text GENERATED ALWAYS AS (CASE WHEN product = 'roller_blind' THEN 'blind_fabric' ELSE 'fabric' END) STORED,
  ADD COLUMN lining_item_id uuid,
  ADD COLUMN lining_item_kind text GENERATED ALWAYS AS ('lining') STORED,
  ADD COLUMN track_item_id uuid,
  ADD COLUMN track_item_kind text GENERATED ALWAYS AS ('track') STORED,
  -- (tenant, id, kind) keys: a curtain can only use a curtain fabric, a blind a blind fabric, etc.
  ADD FOREIGN KEY (tenant_id, fabric_item_id, fabric_item_kind) REFERENCES sp.items(tenant_id, id, kind),
  ADD FOREIGN KEY (tenant_id, lining_item_id, lining_item_kind) REFERENCES sp.items(tenant_id, id, kind),
  ADD FOREIGN KEY (tenant_id, track_item_id, track_item_kind) REFERENCES sp.items(tenant_id, id, kind);

-- ---------------------------------------------------------------------------
-- Default curtain & furnishings categories (also run when a tenant enables the sector).
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.seed_curtain_categories() RETURNS int LANGUAGE sql AS $$
  WITH ins AS (
    INSERT INTO sp.item_categories (key, name_ar, name_en, kind, sort) VALUES
      ('curtain_fabric', 'أقمشة الستائر', 'Curtain fabrics', 'fabric', 1),
      ('sheer_fabric', 'أقمشة الشيفون', 'Sheer fabrics', 'fabric', 2),
      ('lining', 'البطانات', 'Linings', 'lining', 3),
      ('blind_fabric', 'أقمشة الرول', 'Roller blind fabrics', 'blind_fabric', 4),
      ('track', 'السكك', 'Tracks', 'track', 5),
      ('motor', 'المحركات', 'Motors', 'motor', 6),
      ('accessory', 'الإكسسوارات', 'Accessories', 'accessory', 7),
      ('service', 'الخدمات (تفصيل وتركيب)', 'Services (tailoring, installation)', 'service', 8)
    ON CONFLICT (tenant_id, key) DO NOTHING RETURNING 1)
  SELECT count(*)::int FROM ins
$$;

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    IF EXISTS (SELECT 1 FROM sp.project_types WHERE key = 'curtains_furnishings') THEN PERFORM sp.seed_curtain_categories(); END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- ---------------------------------------------------------------------------
-- RLS, audit, grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['item_categories','items','item_price_history','samples','sample_movements'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sp.%I TO sp_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['item_categories','items','samples'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON sp.%I FOR EACH ROW EXECUTE FUNCTION sp.audit_row()', t, t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON sp.item_price_history, sp.sample_movements FROM sp_app;
GRANT EXECUTE ON FUNCTION sp.seed_curtain_categories() TO sp_app;

COMMIT;
