-- Rollback of 011 only. Drops finance data (invoices, receipts, supplier invoices and payments); earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.supplier_payments, sp.supplier_invoices, sp.receipts, sp.invoice_lines, sp.invoices, sp.finance_settings CASCADE;
DROP FUNCTION IF EXISTS sp.invoice_recalc(uuid), sp.invoice_lines_changed(), sp.invoice_lines_lock(), sp.invoice_credited(uuid),
  sp.invoices_guard(), sp.receipts_guard(), sp.supplier_invoices_guard(), sp.supplier_payments_guard();
COMMIT;
