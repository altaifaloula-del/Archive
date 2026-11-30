-- Rollback of 015 only: removes the triggers it added to earlier tables, then its own tables and functions.
-- tenants.plan (from 001) is left as it is.
BEGIN;
DROP TRIGGER IF EXISTS audit_actor_kind ON sp.audit_log;
DROP TRIGGER IF EXISTS plan_limit_users ON sp.memberships;
DROP TRIGGER IF EXISTS plan_limit_projects ON sp.projects;
DROP TRIGGER IF EXISTS plan_limit_storage ON sp.files;
DROP TRIGGER IF EXISTS events_invoices ON sp.invoices;
DROP TRIGGER IF EXISTS events_receipts ON sp.receipts;
DROP TRIGGER IF EXISTS events_quotations ON sp.quotation_versions;
DROP TRIGGER IF EXISTS events_purchase_orders ON sp.purchase_orders;
DROP TRIGGER IF EXISTS events_projects ON sp.projects;
DROP TRIGGER IF EXISTS events_maintenance ON sp.maintenance_requests;
DROP TRIGGER IF EXISTS events_handovers ON sp.handovers;
DROP TABLE IF EXISTS sp.webhook_deliveries, sp.integration_events, sp.webhook_subscriptions, sp.integration_log, sp.api_keys, sp.plans CASCADE;
DROP FUNCTION IF EXISTS sp.my_sessions(), sp.revoke_my_session(uuid), sp.tenant_sessions(), sp.revoke_user_sessions(uuid), sp.tenant_login_history(int),
  sp.my_login_history(), sp.tenant_usage(), sp.plan_has(text), sp.enforce_plan_limits(), sp.api_keys_guard(), sp.api_key_resolve(bytea),
  sp.emit_event(uuid, text, text, uuid, jsonb), sp.events_from_business(), sp.webhook_claim(int), sp.webhook_result(uuid, boolean, int, text),
  sp.integrations_append_only(), sp.audit_actor_kind();
COMMIT;
