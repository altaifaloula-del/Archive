import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { hasAnyScope } from '../auth/perm';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';
import { postStock, requireStockItems, requireWarehouse } from './stock';

const qty = z.union([z.number(), z.string()]).transform((v) => String(v).trim())
  .refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) > 0 && Number(s) <= 1e9, 'positive number, at most 3 decimals');
const count = z.union([z.number(), z.string()]).transform((v) => String(v).trim())
  .refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) <= 1e9, 'non-negative number, at most 3 decimals');
const money = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,2})?$/.test(s), 'amount');
const Lines = z.array(z.object({ itemId: z.uuid(), quantity: qty })).min(1).max(500)
  .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, 'each item once');
const IssueBody = z.object({ warehouseId: z.uuid(), projectId: z.uuid(), note: z.string().trim().max(1000).optional(), lines: Lines });
const TransferBody = z.object({ fromWarehouseId: z.uuid(), toWarehouseId: z.uuid(), note: z.string().trim().max(1000).optional(), lines: Lines })
  .refine((b) => b.fromWarehouseId !== b.toWarehouseId, 'different warehouses');
const CountBody = z.object({
  warehouseId: z.uuid(), note: z.string().trim().min(3).max(1000),
  lines: z.array(z.object({ itemId: z.uuid(), countedQty: count, unitCost: money.optional() })).min(1).max(1000)
    .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, 'each item once'),
});
const MinBody = z.object({ itemId: z.uuid(), warehouseId: z.uuid(), minQty: count.nullable() });
const LevelsQuery = z.object({ warehouseId: z.uuid().optional(), q: z.string().trim().max(100).optional(), low: z.enum(['true', 'false']).optional() });
const LedgerQuery = z.object({
  itemId: z.uuid().optional(), warehouseId: z.uuid().optional(), projectId: z.uuid().optional(),
  kind: z.enum(['receipt', 'issue', 'return', 'transfer', 'adjustment']).optional(), limit: z.coerce.number().int().min(1).max(500).default(100),
});

@ApiTags('inventory')
@Controller('stock')
export class StockController {
  constructor(private readonly db: Db) {}

  private seeCost(c: any, ctx: RequestContext) { return hasAnyScope(c, ctx.membershipId, ['catalog.edit', 'finance.view']); }

  @Get()
  @RequireAnyScope('inventory.view')
  @ApiOperation({ summary: 'Stock on hand per item and warehouse. Average cost and value only for catalog.edit / finance.view. low=true: at or below the reorder point.' })
  levels(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(LevelsQuery, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      const cost = await this.seeCost(c, ctx);
      const rows = (await c.query(
        `SELECT l.item_id, l.warehouse_id, l.quantity, l.avg_cost, l.min_qty, l.updated_at, round(l.quantity * l.avg_cost, 2) AS value,
                i.sku, i.name_ar, i.name_en, i.unit, i.kind, i.color_hex, w.code AS warehouse_code, w.name AS warehouse_name,
                (l.min_qty IS NOT NULL AND l.quantity <= l.min_qty) AS low,
                (SELECT coalesce(sum(pl.quantity - pl.received_qty), 0) FROM sp.purchase_order_lines pl JOIN sp.purchase_orders po ON po.id = pl.po_id
                  WHERE pl.item_id = l.item_id AND po.warehouse_id = l.warehouse_id AND po.status IN ('approved','sent','partially_received')) AS on_order
         FROM sp.stock_levels l JOIN sp.items i ON i.id = l.item_id JOIN sp.warehouses w ON w.id = l.warehouse_id
         WHERE ($1::uuid IS NULL OR l.warehouse_id = $1)
           AND ($2::text IS NULL OR (i.sku || ' ' || i.name_ar || ' ' || coalesce(i.name_en, '') || ' ' || coalesce(i.barcode, '')) ILIKE '%' || $2 || '%')
           AND ($3::boolean IS NOT TRUE OR (l.min_qty IS NOT NULL AND l.quantity <= l.min_qty))
           AND (l.quantity <> 0 OR l.min_qty IS NOT NULL)
         ORDER BY i.kind, i.sku, w.code LIMIT 2000`, [q.warehouseId ?? null, q.q || null, q.low === 'true'])).rows;
      const out = rows.map((r) => (cost ? r : (({ avg_cost: _a, value: _v, ...rest }) => rest)(r)));
      return { items: out, costVisible: cost, totalValue: cost ? rows.reduce((a, r) => a + Number(r.value), 0).toFixed(2) : undefined };
    });
  }

  @Get('movements')
  @RequireAnyScope('inventory.view')
  @ApiOperation({ summary: 'The stock ledger (newest first), filterable by item, warehouse, project or kind.' })
  ledger(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(LedgerQuery, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      if (q.projectId) await requireProject(c, q.projectId, 'inventory.view', 'procurement.view');
      const cost = await this.seeCost(c, ctx);
      const rows = (await c.query(
        `SELECT m.id, m.quantity, m.unit_cost, m.created_at, d.id AS document_id, d.number, d.kind, d.note, d.po_id,
                po.number AS po_number, i.id AS item_id, i.sku, i.name_ar, i.name_en, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
                p.id AS project_id, p.code AS project_code, p.name AS project_name, u.full_name AS created_by_name
         FROM sp.stock_movements m JOIN sp.stock_documents d ON d.id = m.document_id JOIN sp.items i ON i.id = m.item_id
         JOIN sp.warehouses w ON w.id = m.warehouse_id LEFT JOIN sp.projects p ON p.id = m.project_id
         LEFT JOIN sp.purchase_orders po ON po.id = d.po_id LEFT JOIN sp.users u ON u.id = d.created_by
         WHERE ($1::uuid IS NULL OR m.item_id = $1) AND ($2::uuid IS NULL OR m.warehouse_id = $2)
           AND ($3::uuid IS NULL OR m.project_id = $3) AND ($4::text IS NULL OR d.kind = $4)
         ORDER BY m.id DESC LIMIT $5`, [q.itemId ?? null, q.warehouseId ?? null, q.projectId ?? null, q.kind ?? null, q.limit])).rows;
      return rows.map((r) => (cost ? r : (({ unit_cost: _u, ...rest }) => rest)(r)));
    });
  }

  @Post('issue')
  @HttpCode(200)
  @RequirePermission('inventory.create')
  @ApiOperation({ summary: 'Issue materials from a warehouse to a project, valued at the moving average cost. Refused if stock is short.' })
  @ApiBody({ schema: jsonSchema(IssueBody) })
  issue(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(IssueBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, b.warehouseId);
      await requireProject(c, b.projectId, 'projects.view', 'inventory.view');
      await this.requireActiveProject(c, b.projectId);
      await requireStockItems(c, b.lines.map((l) => l.itemId));
      const d = await postStock(c, { kind: 'issue', warehouseId: b.warehouseId, projectId: b.projectId, note: b.note ?? null },
        b.lines.map((l) => ({ itemId: l.itemId, warehouseId: b.warehouseId, quantity: `-${l.quantity}` })));
      return { id: d.id, number: d.number, value: d.movements.reduce((a: number, m: any) => a - Number(m.quantity) * Number(m.unit_cost), 0).toFixed(2) };
    });
  }

  @Post('return')
  @HttpCode(200)
  @RequirePermission('inventory.create')
  @ApiOperation({ summary: 'Return unused material from a project to a warehouse, at the project\'s own average issue cost. At most what the project holds.' })
  @ApiBody({ schema: jsonSchema(IssueBody) })
  giveBack(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(IssueBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, b.warehouseId);
      await requireProject(c, b.projectId, 'projects.view', 'inventory.view');
      await requireStockItems(c, b.lines.map((l) => l.itemId));
      // Serialise returns for the project, then check what it holds.
      await c.query('SELECT 1 FROM sp.projects WHERE id = $1 FOR UPDATE', [b.projectId]);
      const held = new Map((await c.query(
        `SELECT item_id, -sum(quantity) AS qty, CASE WHEN sum(quantity) <> 0 THEN round(sum(quantity * unit_cost) / sum(quantity), 4) END AS cost
         FROM sp.stock_movements WHERE project_id = $1 AND item_id = ANY($2) GROUP BY item_id`, [b.projectId, b.lines.map((l) => l.itemId)])).rows
        .map((r) => [r.item_id, r]));
      for (const l of b.lines) {
        const h = held.get(l.itemId);
        if (!h || Number(l.quantity) > Number(h.qty) + 1e-9) {
          throw new ConflictException({ error: 'return_exceeds_issued', itemId: l.itemId, issued: h ? String(Math.max(0, Number(h.qty))) : '0' });
        }
      }
      const d = await postStock(c, { kind: 'return', warehouseId: b.warehouseId, projectId: b.projectId, note: b.note ?? null },
        b.lines.map((l) => ({ itemId: l.itemId, warehouseId: b.warehouseId, quantity: l.quantity, unitCost: held.get(l.itemId).cost })));
      return { id: d.id, number: d.number };
    });
  }

  @Post('transfer')
  @HttpCode(200)
  @RequirePermission('inventory.edit')
  @ApiOperation({ summary: 'Move stock between warehouses at the average cost of the source.' })
  @ApiBody({ schema: jsonSchema(TransferBody) })
  transfer(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(TransferBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, b.fromWarehouseId);
      await requireWarehouse(c, b.toWarehouseId);
      await requireStockItems(c, b.lines.map((l) => l.itemId));
      const moves = b.lines.flatMap((l) => [
        { itemId: l.itemId, warehouseId: b.fromWarehouseId, quantity: `-${l.quantity}` },
        (prev: any[]) => ({ itemId: l.itemId, warehouseId: b.toWarehouseId, quantity: l.quantity, unitCost: prev[prev.length - 1].unit_cost }),
      ]);
      const d = await postStock(c, { kind: 'transfer', warehouseId: b.fromWarehouseId, toWarehouseId: b.toWarehouseId, note: b.note ?? null }, moves);
      return { id: d.id, number: d.number };
    });
  }

  @Post('count')
  @HttpCode(200)
  @RequirePermission('inventory.approve')
  @ApiOperation({ summary: 'Stock count: post the difference between counted and recorded quantities (needs a reason and inventory.approve). Also used for opening balances.' })
  @ApiBody({ schema: jsonSchema(CountBody) })
  countStock(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(CountBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, b.warehouseId);
      await requireStockItems(c, b.lines.map((l) => l.itemId));
      const current = new Map((await c.query(
        'SELECT item_id, quantity, avg_cost FROM sp.stock_levels WHERE warehouse_id = $1 AND item_id = ANY($2)', [b.warehouseId, b.lines.map((l) => l.itemId)])).rows
        .map((r) => [r.item_id, r]));
      const items = new Map((await c.query('SELECT id, cost_price FROM sp.items WHERE id = ANY($1)', [b.lines.map((l) => l.itemId)])).rows.map((r) => [r.id, r]));
      const diffs = b.lines.map((l) => {
        const cur = current.get(l.itemId);
        const diff = Math.round((Number(l.countedQty) - Number(cur?.quantity ?? 0)) * 1000) / 1000;
        // A surplus is valued at the given cost, else the current average, else the catalogue cost.
        const unitCost = diff > 0 ? (l.unitCost ?? (cur && Number(cur.quantity) > 0 ? cur.avg_cost : items.get(l.itemId)?.cost_price ?? 0)) : null;
        return { itemId: l.itemId, diff, unitCost, before: cur?.quantity ?? '0', counted: l.countedQty };
      });
      const changes = diffs.filter((d) => d.diff !== 0);
      if (!changes.length) return { id: null, number: null, changes: [] };
      const d = await postStock(c, { kind: 'adjustment', warehouseId: b.warehouseId, note: b.note },
        changes.map((x) => ({ itemId: x.itemId, warehouseId: b.warehouseId, quantity: x.diff.toFixed(3), unitCost: x.unitCost })));
      return { id: d.id, number: d.number, changes: changes.map(({ itemId, before, counted, diff }) => ({ itemId, before, counted, diff: diff.toFixed(3) })) };
    });
  }

  @Put('min-qty')
  @RequirePermission('inventory.edit')
  @ApiOperation({ summary: 'Set (or clear with null) the reorder point of an item in a warehouse.' })
  @ApiBody({ schema: jsonSchema(MinBody) })
  setMin(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(MinBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, b.warehouseId, false);
      await requireStockItems(c, [b.itemId]);
      await c.query(`INSERT INTO sp.stock_levels (item_id, warehouse_id, min_qty) VALUES ($1,$2,$3)
                     ON CONFLICT (tenant_id, item_id, warehouse_id) DO UPDATE SET min_qty = EXCLUDED.min_qty`, [b.itemId, b.warehouseId, b.minQty]);
      return { status: 'ok' };
    });
  }

  @Get('documents/:id')
  @RequireAnyScope('inventory.view')
  document(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const d = (await c.query(
        `SELECT d.*, w.name AS warehouse_name, tw.name AS to_warehouse_name, p.code AS project_code, p.name AS project_name,
                po.number AS po_number, u.full_name AS created_by_name
         FROM sp.stock_documents d JOIN sp.warehouses w ON w.id = d.warehouse_id LEFT JOIN sp.warehouses tw ON tw.id = d.to_warehouse_id
         LEFT JOIN sp.projects p ON p.id = d.project_id LEFT JOIN sp.purchase_orders po ON po.id = d.po_id
         LEFT JOIN sp.users u ON u.id = d.created_by WHERE d.id = $1`, [id])).rows[0];
      if (!d) throw new BadRequestException({ error: 'document_not_found' });
      const cost = await this.seeCost(c, ctx);
      const lines = (await c.query(
        `SELECT m.quantity, m.unit_cost, i.sku, i.name_ar, i.name_en, i.unit, w.name AS warehouse_name
         FROM sp.stock_movements m JOIN sp.items i ON i.id = m.item_id JOIN sp.warehouses w ON w.id = m.warehouse_id
         WHERE m.document_id = $1 ORDER BY m.id`, [id])).rows;
      return { document: d, lines: lines.map((l) => (cost ? l : (({ unit_cost: _u, ...rest }) => rest)(l))) };
    });
  }

  private async requireActiveProject(c: any, projectId: string) {
    const p = (await c.query('SELECT status FROM sp.projects WHERE id = $1', [projectId])).rows[0];
    if (p.status === 'closed' || p.status === 'cancelled') throw new ConflictException({ error: 'project_not_active', status: p.status });
  }
}
