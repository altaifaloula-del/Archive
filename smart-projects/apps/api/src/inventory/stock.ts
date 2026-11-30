import { ConflictException } from '@nestjs/common';
import { PoolClient } from 'pg';

export const DOC_PREFIX: Record<string, [string, string]> = {
  receipt: ['stock_receipt', 'GRN'], issue: ['stock_issue', 'ISS'], return: ['stock_return', 'RET'],
  transfer: ['stock_transfer', 'TRF'], adjustment: ['stock_adjustment', 'ADJ'],
};

export interface DocInput { kind: keyof typeof DOC_PREFIX; warehouseId: string; toWarehouseId?: string | null; projectId?: string | null; poId?: string | null; note?: string | null }
export interface MoveInput { itemId: string; warehouseId: string; quantity: string | number; unitCost?: string | number | null; poLineId?: string | null }

/** Creates a numbered stock document and its movements. The database applies them to the balances and refuses
 *  anything that would make stock negative; that refusal is reported as 409 insufficient_stock. */
export async function postStock(c: PoolClient, d: DocInput, moves: (MoveInput | ((prev: any[]) => MoveInput))[]) {
  const [type, prefix] = DOC_PREFIX[d.kind];
  const number = (await c.query('SELECT sp.next_number($1, $2) n', [type, prefix])).rows[0].n;
  const doc = (await c.query(
    `INSERT INTO sp.stock_documents (number, kind, warehouse_id, to_warehouse_id, project_id, po_id, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [number, d.kind, d.warehouseId, d.toWarehouseId ?? null, d.projectId ?? null, d.poId ?? null, d.note ?? null])).rows[0];
  const done: any[] = [];
  for (const m0 of moves) {
    const m = typeof m0 === 'function' ? m0(done) : m0;
    try {
      await c.query('SAVEPOINT mv');
      done.push((await c.query(
        `INSERT INTO sp.stock_movements (document_id, item_id, warehouse_id, quantity, unit_cost, po_line_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [doc.id, m.itemId, m.warehouseId, m.quantity, m.unitCost ?? null, m.poLineId ?? null])).rows[0]);
      await c.query('RELEASE SAVEPOINT mv');
    } catch (e: any) {
      if (e?.constraint === 'stock_not_negative') {
        await c.query('ROLLBACK TO SAVEPOINT mv');
        const it = (await c.query(
          `SELECT i.sku, i.name_ar, coalesce(l.quantity, 0) AS available FROM sp.items i
           LEFT JOIN sp.stock_levels l ON l.item_id = i.id AND l.warehouse_id = $2 WHERE i.id = $1`, [m.itemId, m.warehouseId])).rows[0];
        throw new ConflictException({ error: 'insufficient_stock', sku: it?.sku, name: it?.name_ar, available: it?.available, requested: String(m.quantity).replace('-', '') });
      }
      throw e;
    }
  }
  return { ...doc, movements: done };
}

/** Items that can be stocked (services cannot). */
export async function requireStockItems(c: PoolClient, ids: string[]) {
  const rows = (await c.query('SELECT id, kind, unit, is_active FROM sp.items WHERE id = ANY($1)', [ids])).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const it = byId.get(id);
    if (!it) throw new ConflictException({ error: 'item_not_found', itemId: id });
    if (it.kind === 'service') throw new ConflictException({ error: 'service_not_stocked', itemId: id });
  }
  return byId;
}

export async function requireWarehouse(c: PoolClient, id: string, active = true) {
  const w = (await c.query('SELECT * FROM sp.warehouses WHERE id = $1', [id])).rows[0];
  if (!w) throw new ConflictException({ error: 'warehouse_not_found' });
  if (active && !w.is_active) throw new ConflictException({ error: 'warehouse_inactive' });
  return w;
}
