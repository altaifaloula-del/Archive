-- SMART PROJECTS — 014 Reports & document engine.
-- Adds tables and functions only (no change to existing tables). Rollback: 014_reports_documents.down.sql.
--   print_settings : one row per tenant — paper size, the company's logo, header/footer notes, QR on printed reports.
--   report_exports : every export or print of a report (who, when, which report, which filters, how many rows) with a
--                    SHA-256 of the exact data. The QR on a printed report points to this record, so a reader can check
--                    whether the data has changed since it was printed. Append-only.
BEGIN;
SET search_path = sp, public;

CREATE TABLE sp.print_settings (
  tenant_id     uuid NOT NULL DEFAULT sp.current_tenant() PRIMARY KEY,
  paper         text NOT NULL DEFAULT 'A4' CHECK (paper IN ('A4','A5')),
  orientation   text NOT NULL DEFAULT 'portrait' CHECK (orientation IN ('portrait','landscape')),
  logo          bytea CHECK (octet_length(logo) <= 307200),
  logo_type     text CHECK (logo_type IN ('image/png','image/jpeg')),
  header_note   text CHECK (length(header_note) <= 300),
  footer_note   text CHECK (length(footer_note) <= 500),
  show_qr       boolean NOT NULL DEFAULT true,
  updated_by    uuid DEFAULT sp.current_user_id(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo IS NULL) = (logo_type IS NULL))
);

CREATE TABLE sp.report_exports (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid NOT NULL DEFAULT sp.current_tenant(),
  number       text NOT NULL,
  report_key   text NOT NULL CHECK (report_key ~ '^[a-z_]{3,40}$'),
  params       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
  format       text NOT NULL CHECK (format IN ('csv','xlsx','print')),
  locale       text NOT NULL CHECK (locale IN ('ar','en')),
  row_count    integer NOT NULL CHECK (row_count >= 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  exported_by  uuid NOT NULL DEFAULT sp.current_user_id(),
  exported_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX report_exports_recent ON sp.report_exports (tenant_id, exported_at DESC);

CREATE FUNCTION sp.reports_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
CREATE TRIGGER report_exports_append_only BEFORE UPDATE OR DELETE ON sp.report_exports FOR EACH ROW EXECUTE FUNCTION sp.reports_append_only();
CREATE TRIGGER report_exports_no_truncate BEFORE TRUNCATE ON sp.report_exports FOR EACH STATEMENT EXECUTE FUNCTION sp.reports_append_only();

-- Audit without the logo bytes.
CREATE FUNCTION sp.print_settings_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sp.audit_log (tenant_id, action, entity, entity_id, before, after)
  VALUES (NEW.tenant_id, lower(TG_OP), 'print_settings', NULL,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) - 'logo' || jsonb_build_object('has_logo', OLD.logo IS NOT NULL) END,
          to_jsonb(NEW) - 'logo' || jsonb_build_object('has_logo', NEW.logo IS NOT NULL));
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['print_settings','report_exports'] LOOP
    EXECUTE format('ALTER TABLE sp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sp.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON sp.%I USING (tenant_id = sp.current_tenant())
                     WITH CHECK (tenant_id = sp.current_tenant())$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON sp.print_settings TO sp_app;
GRANT SELECT, INSERT ON sp.report_exports TO sp_app;
CREATE TRIGGER print_settings_audit AFTER INSERT OR UPDATE ON sp.print_settings FOR EACH ROW EXECUTE FUNCTION sp.print_settings_audit();
CREATE TRIGGER report_exports_audit AFTER INSERT ON sp.report_exports FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

COMMIT;
