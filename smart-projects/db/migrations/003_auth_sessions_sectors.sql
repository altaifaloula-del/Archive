-- SMART PROJECTS — 003 Authentication (sessions, lockout, MFA), user invites, protection of
-- system roles and of the last tenant admin, sector templates (first: curtains & furnishings).
BEGIN;
SET search_path = sp, public;

-- ---------------------------------------------------------------------------
-- Users: secrets are never readable by the API role through SELECT.
-- ---------------------------------------------------------------------------
ALTER TABLE sp.users
  ADD COLUMN mfa_secret_enc       text,
  ADD COLUMN password_changed_at  timestamptz,
  ADD COLUMN failed_logins        int NOT NULL DEFAULT 0,
  ADD COLUMN locked_until         timestamptz;

REVOKE SELECT, UPDATE ON sp.users FROM sp_app;
GRANT SELECT (id, email, full_name, locale, mfa_enabled, is_active, created_at) ON sp.users TO sp_app;
-- Own row only (policy users_update_self). Secrets are written, never read back.
GRANT UPDATE (full_name, locale, password_hash, password_changed_at, mfa_secret_enc, mfa_enabled) ON sp.users TO sp_app;

-- ---------------------------------------------------------------------------
-- Sessions: opaque random token in an httpOnly cookie; only its SHA-256 is stored.
-- The API role has no direct table access; it goes through the functions below.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     bytea NOT NULL UNIQUE,
  user_id        uuid NOT NULL REFERENCES sp.users(id),
  tenant_id      uuid NOT NULL REFERENCES sp.tenants(id),
  membership_id  uuid NOT NULL REFERENCES sp.memberships(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  ip             inet,
  user_agent     text
);
CREATE INDEX sessions_user ON sp.sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE sp.login_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  email       citext NOT NULL,
  user_id     uuid,
  tenant_id   uuid,
  outcome     text NOT NULL CHECK (outcome IN ('success','bad_password','unknown_user','locked','mfa_required','bad_mfa','no_tenant')),
  ip          inet
);
REVOKE ALL ON sp.sessions, sp.login_events FROM sp_app;

-- Login lookup now also returns MFA secret and lock state. Only callable by the API.
DROP FUNCTION sp.auth_lookup(text);
CREATE FUNCTION sp.auth_lookup(p_email text)
RETURNS TABLE (user_id uuid, password_hash text, mfa_enabled boolean, mfa_secret_enc text,
               locked_until timestamptz, tenant_id uuid, tenant_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, public AS $$
  SELECT u.id, u.password_hash, u.mfa_enabled, u.mfa_secret_enc, u.locked_until, t.id, t.name
  FROM sp.users u
  JOIN sp.memberships m ON m.user_id = u.id AND m.is_active
  JOIN sp.tenants t ON t.id = m.tenant_id AND t.status = 'active'
  WHERE u.email = p_email AND u.is_active
  ORDER BY t.name
$$;

-- Records a login attempt; 5 consecutive failures lock the account for 15 minutes.
CREATE FUNCTION sp.auth_record(p_email text, p_user uuid, p_tenant uuid, p_outcome text, p_ip inet)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
BEGIN
  INSERT INTO sp.login_events (email, user_id, tenant_id, outcome, ip) VALUES (p_email, p_user, p_tenant, p_outcome, p_ip);
  IF p_user IS NULL THEN RETURN; END IF;
  IF p_outcome IN ('bad_password','bad_mfa') THEN
    UPDATE sp.users SET failed_logins = failed_logins + 1,
           locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
     WHERE id = p_user;
  ELSIF p_outcome = 'success' THEN
    UPDATE sp.users SET failed_logins = 0, locked_until = NULL WHERE id = p_user;
  END IF;
END $$;

CREATE FUNCTION sp.session_create(p_user uuid, p_tenant uuid, p_token_hash bytea, p_ip inet, p_ua text,
                                  p_ttl interval DEFAULT interval '12 hours')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
DECLARE v_membership uuid; v_id uuid;
BEGIN
  SELECT m.id INTO v_membership
  FROM sp.memberships m JOIN sp.tenants t ON t.id = m.tenant_id JOIN sp.users u ON u.id = m.user_id
  WHERE m.user_id = p_user AND m.tenant_id = p_tenant AND m.is_active AND t.status = 'active' AND u.is_active;
  IF v_membership IS NULL THEN
    RAISE EXCEPTION 'user has no active membership in tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO sp.sessions (token_hash, user_id, tenant_id, membership_id, expires_at, ip, user_agent)
  VALUES (p_token_hash, p_user, p_tenant, v_membership, now() + p_ttl, p_ip, left(p_ua, 300))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Resolves a session. Fails if revoked, expired, idle > 2 hours, or if the user, the
-- membership or the tenant was deactivated after login.
CREATE FUNCTION sp.session_resolve(p_token_hash bytea)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, membership_id uuid, kind text, contact_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
BEGIN
  RETURN QUERY
  UPDATE sp.sessions s SET last_seen_at = now()
  FROM sp.memberships m, sp.users u, sp.tenants t
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL AND s.expires_at > now() AND s.last_seen_at > now() - interval '2 hours'
    AND m.id = s.membership_id AND m.is_active
    AND u.id = s.user_id AND u.is_active
    AND t.id = s.tenant_id AND t.status = 'active'
  RETURNING s.id, s.user_id, s.tenant_id, s.membership_id, m.kind, m.contact_id;
END $$;

CREATE FUNCTION sp.session_revoke(p_token_hash bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = sp, public AS $$
  UPDATE sp.sessions SET revoked_at = now() WHERE token_hash = p_token_hash AND revoked_at IS NULL
$$;

-- Revokes every session of the calling user except the current one (after a password change).
CREATE FUNCTION sp.session_revoke_others(p_keep uuid) RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = sp, public AS $$
  WITH r AS (UPDATE sp.sessions SET revoked_at = now()
             WHERE user_id = sp.current_user_id() AND id <> p_keep AND revoked_at IS NULL RETURNING 1)
  SELECT count(*)::int FROM r
$$;

-- Reads the caller's own encrypted MFA secret (for verifying a code). Never anyone else's.
CREATE FUNCTION sp.my_mfa_secret() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, public AS $$
  SELECT mfa_secret_enc FROM sp.users WHERE id = sp.current_user_id()
$$;

CREATE FUNCTION sp.my_password_hash() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = sp, public AS $$
  SELECT password_hash FROM sp.users WHERE id = sp.current_user_id()
$$;

-- ---------------------------------------------------------------------------
-- Inviting a user into the current tenant. If the e-mail already exists (in any
-- tenant) the existing account is linked as-is: its name and password are NOT
-- changed, so one tenant can never take over another tenant's user.
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.invite_user(p_email text, p_full_name text, p_password_hash text,
                               p_kind text DEFAULT 'staff', p_contact uuid DEFAULT NULL)
RETURNS TABLE (membership_id uuid, user_id uuid, existing_account boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = sp, public AS $$
DECLARE v_user uuid; v_existing boolean := true; v_m uuid;
BEGIN
  IF sp.current_tenant() IS NULL OR NOT sp.has_permission(sp.current_user_id(), 'users.create') THEN
    RAISE EXCEPTION 'users.create required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id INTO v_user FROM sp.users WHERE email = p_email;
  IF v_user IS NULL THEN
    v_existing := false;
    INSERT INTO sp.users (email, full_name, password_hash, password_changed_at)
    VALUES (p_email, p_full_name, p_password_hash, now()) RETURNING id INTO v_user;
  END IF;
  INSERT INTO sp.memberships (user_id, kind, contact_id) VALUES (v_user, p_kind, p_contact) RETURNING id INTO v_m;
  INSERT INTO sp.audit_log (action, entity, entity_id, after)
  VALUES ('invite', 'memberships', v_m, jsonb_build_object('email', p_email, 'kind', p_kind, 'existing_account', v_existing));
  RETURN QUERY SELECT v_m, v_user, v_existing;
END $$;

-- ---------------------------------------------------------------------------
-- System roles are read-only for the application (only provisioning, which runs
-- as the schema owner, may write them). Custom roles are freely editable.
-- ---------------------------------------------------------------------------
CREATE FUNCTION sp.protect_system_roles() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_role uuid; v_system boolean;
BEGIN
  IF current_user = (SELECT tableowner FROM pg_tables WHERE schemaname = 'sp' AND tablename = 'roles') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_TABLE_NAME = 'roles' THEN
    v_system := OLD.is_system OR (TG_OP = 'UPDATE' AND NEW.is_system);
  ELSE
    v_role := COALESCE(NEW.role_id, OLD.role_id);
    SELECT is_system INTO v_system FROM sp.roles WHERE id = v_role;
  END IF;
  IF v_system THEN
    RAISE EXCEPTION 'system roles cannot be modified; create a custom role instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER roles_protect BEFORE UPDATE OR DELETE ON sp.roles FOR EACH ROW EXECUTE FUNCTION sp.protect_system_roles();
CREATE TRIGGER role_permissions_protect BEFORE INSERT OR UPDATE OR DELETE ON sp.role_permissions FOR EACH ROW EXECUTE FUNCTION sp.protect_system_roles();

CREATE FUNCTION sp.no_system_role_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_system AND current_user <> (SELECT tableowner FROM pg_tables WHERE schemaname = 'sp' AND tablename = 'roles') THEN
    RAISE EXCEPTION 'cannot create system roles' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER roles_no_system_insert BEFORE INSERT ON sp.roles FOR EACH ROW EXECUTE FUNCTION sp.no_system_role_insert();

-- A tenant must always keep at least one active tenant-wide administrator.
CREATE FUNCTION sp.keep_one_admin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_tenant uuid := OLD.tenant_id;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM sp.role_assignments ra
    JOIN sp.roles r ON r.id = ra.role_id AND r.key = 'tenant_admin'
    JOIN sp.memberships m ON m.id = ra.membership_id AND m.is_active
    JOIN sp.users u ON u.id = m.user_id AND u.is_active
    WHERE ra.tenant_id = v_tenant AND ra.scope_type = 'tenant'
  ) THEN
    RAISE EXCEPTION 'the tenant must keep at least one active administrator' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER role_assignments_keep_admin AFTER UPDATE OR DELETE ON sp.role_assignments
  FOR EACH ROW EXECUTE FUNCTION sp.keep_one_admin();
CREATE TRIGGER memberships_keep_admin AFTER UPDATE OF is_active ON sp.memberships
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION sp.keep_one_admin();

-- Membership activation changes are audited.
CREATE TRIGGER memberships_audit AFTER UPDATE OR DELETE ON sp.memberships FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER companies_audit AFTER INSERT OR UPDATE OR DELETE ON sp.companies FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER branches_audit AFTER INSERT OR UPDATE OR DELETE ON sp.branches FOR EACH ROW EXECUTE FUNCTION sp.audit_row();
CREATE TRIGGER project_types_audit AFTER INSERT OR UPDATE OR DELETE ON sp.project_types FOR EACH ROW EXECUTE FUNCTION sp.audit_row();

-- ---------------------------------------------------------------------------
-- Sector templates: a sector is data. Enabling one copies it into the tenant's
-- project_types, where the tenant can adapt stages and fields.
-- ---------------------------------------------------------------------------
CREATE TABLE sp.sector_templates (
  key                   text PRIMARY KEY,
  name_ar               text NOT NULL,
  name_en               text NOT NULL,
  description_ar        text,
  description_en        text,
  default_stages        jsonb NOT NULL CHECK (jsonb_typeof(default_stages) = 'array'),
  custom_fields_schema  jsonb NOT NULL CHECK (jsonb_typeof(custom_fields_schema) = 'object')
);
GRANT SELECT ON sp.sector_templates TO sp_app;

INSERT INTO sp.sector_templates VALUES (
 'curtains_furnishings', 'الستائر والمفروشات', 'Curtains & Furnishings',
 'ستائر، بلاك آوت، شيفون، رول ورومان وخشبية، محركات، تنجيد، سجاد وموكيت، ومفارش.',
 'Curtains, blackout, sheers, roller/roman/wooden blinds, motorisation, upholstery, carpets and bedding.',
 '[
   {"key":"inquiry","name_ar":"استفسار","name_en":"Inquiry"},
   {"key":"site_visit","name_ar":"زيارة الموقع","name_en":"Site visit"},
   {"key":"measuring","name_ar":"القياسات","name_en":"Measuring"},
   {"key":"fabric_selection","name_ar":"اختيار الأقمشة والعينات","name_en":"Fabric & sample selection"},
   {"key":"quotation","name_ar":"عرض السعر","name_en":"Quotation"},
   {"key":"client_approval","name_ar":"اعتماد العميل والدفعة المقدمة","name_en":"Client approval & deposit"},
   {"key":"procurement","name_ar":"طلب الأقمشة والإكسسوارات","name_en":"Fabric & hardware procurement"},
   {"key":"tailoring","name_ar":"التفصيل والخياطة","name_en":"Tailoring"},
   {"key":"installation","name_ar":"التركيب","name_en":"Installation"},
   {"key":"handover","name_ar":"التسليم","name_en":"Handover"},
   {"key":"warranty","name_ar":"الضمان","name_en":"Warranty"}
 ]',
 '{
   "type":"object",
   "properties":{
     "product_lines":{"type":"array","x-title-ar":"خطوط المنتجات","title":"Product lines",
       "items":{"type":"string","enum":["curtains","blackout","sheer","roller_blind","roman_blind","wooden_blind","vertical_blind","motorized","upholstery","carpet","wall_to_wall_carpet","bedding","cushions"]}},
     "building_type":{"type":"string","x-title-ar":"نوع المبنى","title":"Building type",
       "enum":["villa","apartment","palace","office","hotel","hospital","school","mosque","other"]},
     "rooms_count":{"type":"integer","minimum":0,"x-title-ar":"عدد الغرف","title":"Rooms"},
     "installation_surface":{"type":"string","x-title-ar":"سطح التركيب","title":"Mounting surface",
       "enum":["ceiling","wall","recess","mixed"]},
     "default_fullness_ratio":{"type":"number","minimum":1,"maximum":3.5,"default":2.0,
       "x-title-ar":"نسبة الكشكشة الافتراضية","title":"Default fullness ratio"},
     "lining":{"type":"string","x-title-ar":"البطانة","title":"Lining","enum":["none","standard","blackout","thermal"]},
     "motorization":{"type":"boolean","x-title-ar":"محركات كهربائية","title":"Motorisation"},
     "fire_retardant_required":{"type":"boolean","x-title-ar":"أقمشة مقاومة للحريق","title":"Fire-retardant fabrics"}
   }
 }'),
 ('general', 'عام', 'General', 'نوع مشروع عام لأي قطاع.', 'Generic project type for any sector.',
 '[{"key":"lead","name_ar":"فرصة","name_en":"Lead"},{"key":"planning","name_ar":"التخطيط","name_en":"Planning"},
   {"key":"execution","name_ar":"التنفيذ","name_en":"Execution"},{"key":"handover","name_ar":"التسليم","name_en":"Handover"},
   {"key":"closed","name_ar":"مغلق","name_en":"Closed"}]',
 '{"type":"object","properties":{}}');

-- Provisioning now also enables the general template; existing 'general' rows stay as they are.
GRANT EXECUTE ON FUNCTION sp.auth_lookup(text), sp.auth_record(text,uuid,uuid,text,inet),
  sp.session_create(uuid,uuid,bytea,inet,text,interval), sp.session_resolve(bytea), sp.session_revoke(bytea),
  sp.session_revoke_others(uuid), sp.my_mfa_secret(), sp.my_password_hash(),
  sp.invite_user(text,text,text,text,uuid) TO sp_app;
REVOKE EXECUTE ON FUNCTION sp.auth_lookup(text), sp.auth_record(text,uuid,uuid,text,inet),
  sp.session_create(uuid,uuid,bytea,inet,text,interval), sp.session_resolve(bytea), sp.session_revoke(bytea),
  sp.session_revoke_others(uuid), sp.my_mfa_secret(), sp.my_password_hash(),
  sp.invite_user(text,text,text,text,uuid) FROM PUBLIC;

COMMIT;
