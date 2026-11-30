-- Rollback of 009 only. Drops procurement and inventory data; earlier phases are untouched.
BEGIN;
DROP TABLE IF EXISTS sp.stock_movements, sp.stock_levels, sp.stock_documents, sp.purchase_order_lines, sp.purchase_orders, sp.warehouses CASCADE;
DROP FUNCTION IF EXISTS sp.stock_apply(), sp.reject_change(), sp.po_insert(), sp.po_transition(), sp.po_lines_lock(), sp.po_lines_changed(), sp.po_recalc(uuid);
COMMIT;
