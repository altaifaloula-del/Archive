-- Rollback of 012 only. Drops portal, warranty, maintenance, RFQ and file data; earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.po_acknowledgements, sp.rfq_quotes, sp.rfq_suppliers, sp.rfq_lines, sp.rfqs, sp.maintenance_requests, sp.warranties,
  sp.customer_approvals, sp.portal_messages, sp.files CASCADE;
DROP FUNCTION IF EXISTS sp.files_guard(), sp.messages_guard(), sp.maintenance_guard(), sp.rfq_quotes_guard(), sp.rfq_lines_lock(),
  sp.rfq_suppliers_guard(), sp.append_only(), sp.files_audit();
COMMIT;
