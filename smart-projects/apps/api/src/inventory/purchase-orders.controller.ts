import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';
import { postStock, requireStockItems, requireWarehouse } from './stock';

const dec = (places: number, max = 1e9) => z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine(
  (s) => new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(s) && Number(s) <= max, `non-negative number, at most ${places} decimals`);
const positive = dec(3).refine((s) => Number(s) > 0, 'must be greater than zero');

const WarehouseBody = z.object({
  branchId: z.uuid(), code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/), name: z.string().trim().min(1).max(120),
  address: z.string().trim().max(300).optional().nullable(), isActive: z.boolean().optional(),
});
const LineBody = z.object({
  itemId: z.uuid(), description: z.string().trim().min(1).max(500).optional(), quantity: positive,
  unitCost: dec(2).optional(), vatRate: dec(2, 100).optional(), sort: z.number().int().min(0).max(100000).optional(),
});
const PoBody = z.object({
  supplierId: z.uuid(), warehouseId: z.uuid(), projectId: z.uuid().optional().nullable(),
  expectedDate: z.iso.date().optional().nullable(), notes: z.string().max(4000).optional().nullable(),
  lines: z.array(LineBody).max(500).optional(),
});
const PoPatch = PoBody.omit({ lines: true }).partial();
const NoteBody = z.object({ note: z.string().trim().max(1000).optional() });
const ReasonBody = z.object({ note: z.string().trim().min(3).max(1000) });
const ReceiveBody = z.object({
  note: z.string().trim().max(1000).optional(),
  lines: z.array(z.object({ lineId: z.uuid(), quantity: positive })).min(1).max(500),
});
const ListQuery = z.object({
  status: z.enum(['draft', 'pending_approval', 'approved', 'sent', 'partially_received', 'received', 'cancelled', 'closed', 'open', 'overdue']).optional(),
  projectId: z.uuid().optional(), supplierId: z.uuid().optional(),
});
const GenerateBody = z.object({ warehouseId: z.uuid() });

const OPEN = ['approved', 'sent', 'partially_received'];

@ApiTags('procurement')
@Controller()
export class PurchaseOrdersController {
  constructor(private readonly db: Db) {}

  // ---------- warehouses ----------
  @Get('warehouses')
  @RequireAnyScope('inventory.view', 'purchase_orders.view', 'procurement.view')
  warehouses(@Ctx() ctx: RequestContext, @Query('all') all?: string) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT w.*, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en,
              (SELECT count(*) FROM sp.stock_levels l WHERE l.warehouse_id = w.id AND l.quantity > 0)::int AS items_in_stock
       FROM sp.warehouses w JOIN sp.branches b ON b.id = w.branch_id
       WHERE ($1 OR w.is_active) ORDER BY w.code`, [all === 'true'])).rows);
  }

  @Post('warehouses')
  @RequirePermission('inventory.create')
  @ApiBody({ schema: jsonSchema(WarehouseBody) })
  createWarehouse(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(WarehouseBody, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      'INSERT INTO sp.warehouses (branch_id, code, name, address, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [b.branchId, b.code.toUpperCase(), b.name, b.address ?? null, b.isActive ?? true])).rows[0]);
  }

  @Patch('warehouses/:id')
  @RequirePermission('inventory.edit')
  @ApiBody({ schema: jsonSchema(WarehouseBody.partial()) })
  updateWarehouse(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(WarehouseBody.partial(), raw);
    const map: Record<string, string> = { branchId: 'branch_id', code: 'code', name: 'name', address: 'address', isActive: 'is_active' };
    return this.db.tx(ctx, async (c) => {
      await requireWarehouse(c, id, false);
      if (b.isActive === false && (await c.query('SELECT 1 FROM sp.stock_levels WHERE warehouse_id = $1 AND quantity > 0', [id])).rowCount) {
        throw new ConflictException({ error: 'warehouse_has_stock' });
      }
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.warehouses SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`,
        [id, ...keys.map((k) => (k === 'code' ? String((b as any)[k]).toUpperCase() : (b as any)[k] ?? null))]);
      return (await c.query('SELECT * FROM sp.warehouses WHERE id = $1', [id])).rows[0];
    });
  }

  // ---------- helpers ----------
  /** Tenant-wide right, or the right on the order's project. */
  private async canPo(c: PoolClient, ctx: RequestContext, perm: string, projectId: string | null) {
    const r = (await c.query('SELECT sp.has_permission($1, $2) OR ($3::uuid IS NOT NULL AND sp.can_project($2, $3)) ok', [ctx.userId, perm, projectId])).rows[0];
    return r.ok as boolean;
  }
  private async loadPo(c: PoolClient, ctx: RequestContext, id: string, perm = 'purchase_orders.view') {
    const po = (await c.query("SELECT *, to_char(expected_date, 'YYYY-MM-DD') AS expected_date FROM sp.purchase_orders WHERE id = $1", [id])).rows[0];
    if (!po || !(await this.canPo(c, ctx, 'purchase_orders.view', po.project_id))) throw new NotFoundException({ error: 'purchase_order_not_found' });
    if (perm !== 'purchase_orders.view' && !(await this.canPo(c, ctx, perm, po.project_id))) {
      throw new ForbiddenException({ error: 'permission_denied', required: [perm] });
    }
    return po;
  }
  private requireDraft(po: { status: string }) {
    if (po.status !== 'draft') throw new ConflictException({ error: 'purchase_order_locked', status: po.status });
  }
  private async checkRefs(c: PoolClient, b: { supplierId?: string; warehouseId?: string; projectId?: string | null }) {
    if (b.supplierId) {
      const s = (await c.query('SELECT kind FROM sp.contacts WHERE id = $1', [b.supplierId])).rows[0];
      if (!s) throw new BadRequestException({ error: 'supplier_not_found' });
      if (s.kind !== 'supplier') throw new BadRequestException({ error: 'not_a_supplier' });
    }
    if (b.warehouseId) await requireWarehouse(c, b.warehouseId);
    if (b.projectId) await requireProject(c, b.projectId, 'procurement.view', 'purchase_orders.view');
  }
  private async insertLine(c: PoolClient, poId: string, l: z.infer<typeof LineBody>, sort: number) {
    await requireStockItems(c, [l.itemId]);
    const it = (await c.query('SELECT sku, name_ar, unit, cost_price, vat_rate, is_active FROM sp.items WHERE id = $1', [l.itemId])).rows[0];
    if (!it.is_active) throw new ConflictException({ error: 'item_inactive' });
    return (await c.query(
      `INSERT INTO sp.purchase_order_lines (po_id, sort, item_id, description, quantity, unit, unit_cost, vat_rate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [poId, l.sort ?? sort, l.itemId, l.description ?? `${it.name_ar} (${it.sku})`, l.quantity, it.unit, l.unitCost ?? it.cost_price ?? 0, l.vatRate ?? it.vat_rate])).rows[0];
  }

  // ---------- purchase orders ----------
  @Get('purchase-orders')
  @RequireAnyScope('purchase_orders.view')
  @ApiOperation({ summary: 'Purchase orders the user may see. status=open: approved/sent/partially received; overdue: open and past the expected date.' })
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw ?? {});
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT po.id, po.number, po.status, po.total, po.currency, to_char(po.expected_date, 'YYYY-MM-DD') AS expected_date, po.created_at,
              s.name AS supplier_name, w.name AS warehouse_name, p.id AS project_id, p.code AS project_code, p.name AS project_name,
              (po.status IN ('approved','sent','partially_received') AND po.expected_date < sp.today()) AS overdue,
              (SELECT round(100 * sum(received_qty) / nullif(sum(quantity), 0)) FROM sp.purchase_order_lines l WHERE l.po_id = po.id)::int AS received_pct
       FROM sp.purchase_orders po JOIN sp.contacts s ON s.id = po.supplier_contact_id JOIN sp.warehouses w ON w.id = po.warehouse_id
       LEFT JOIN sp.projects p ON p.id = po.project_id
       WHERE (sp.has_permission($1, 'purchase_orders.view') OR (po.project_id IS NOT NULL AND po.project_id IN (SELECT sp.visible_projects('purchase_orders.view'))))
         AND ($2::text IS NULL OR ($2 = 'open' AND po.status IN ('approved','sent','partially_received'))
              OR ($2 = 'overdue' AND po.status IN ('approved','sent','partially_received') AND po.expected_date < sp.today())
              OR po.status = $2)
         AND ($3::uuid IS NULL OR po.project_id = $3) AND ($4::uuid IS NULL OR po.supplier_contact_id = $4)
       ORDER BY po.created_at DESC LIMIT 500`, [ctx.userId, q.status ?? null, q.projectId ?? null, q.supplierId ?? null])).rows);
  }

  @Get('purchase-orders/:id')
  @RequireAnyScope('purchase_orders.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id);
      const lines = (await c.query(
        `SELECT l.*, i.sku, i.name_ar AS item_name_ar, i.name_en AS item_name_en, i.supplier_sku
         FROM sp.purchase_order_lines l JOIN sp.items i ON i.id = l.item_id WHERE l.po_id = $1 ORDER BY l.sort, l.description`, [id])).rows;
      const supplier = (await c.query('SELECT id, name, company_name, phone, email, vat_number, address FROM sp.contacts WHERE id = $1', [po.supplier_contact_id])).rows[0];
      const warehouse = (await c.query('SELECT id, code, name, address FROM sp.warehouses WHERE id = $1', [po.warehouse_id])).rows[0];
      const project = po.project_id ? (await c.query('SELECT id, code, name FROM sp.projects WHERE id = $1', [po.project_id])).rows[0] : null;
      const company = (await c.query(
        `SELECT co.name_ar, co.name_en, co.vat_number FROM sp.companies co JOIN sp.branches b ON b.company_id = co.id
         JOIN sp.warehouses w ON w.branch_id = b.id WHERE w.id = $1`, [po.warehouse_id])).rows[0];
      const receipts = (await c.query(
        `SELECT d.id, d.number, d.created_at, d.note, u.full_name AS created_by_name,
                json_agg(json_build_object('item_id', m.item_id, 'quantity', m.quantity, 'po_line_id', m.po_line_id)) AS lines
         FROM sp.stock_documents d JOIN sp.stock_movements m ON m.document_id = d.id LEFT JOIN sp.users u ON u.id = d.created_by
         WHERE d.po_id = $1 GROUP BY d.id, u.full_name ORDER BY d.created_at`, [id])).rows;
      const names = (await c.query('SELECT id, full_name FROM sp.users WHERE id = ANY($1)', [[po.created_by, po.submitted_by, po.approved_by].filter(Boolean)])).rows;
      const nameOf = (u: string | null) => names.find((n) => n.id === u)?.full_name ?? null;
      const r = async (k: string) => this.canPo(c, ctx, k, po.project_id);
      return {
        po: { ...po, created_by_name: nameOf(po.created_by), submitted_by_name: nameOf(po.submitted_by), approved_by_name: nameOf(po.approved_by),
          overdue: OPEN.includes(po.status) && po.expected_date && po.expected_date < new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date()) },
        lines, supplier, warehouse, project, company, receipts,
        rights: { edit: await r('purchase_orders.edit'), approve: await r('purchase_orders.approve'), delete: await r('purchase_orders.delete'),
          receive: (await c.query("SELECT sp.has_permission($1, 'inventory.create') ok", [ctx.userId])).rows[0].ok },
      };
    });
  }

  @Post('purchase-orders')
  @RequireAnyScope('purchase_orders.create')
  @ApiOperation({ summary: 'Create a draft purchase order (to a supplier, delivered to a warehouse, optionally for a project).' })
  @ApiBody({ schema: jsonSchema(PoBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(PoBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await this.canPo(c, ctx, 'purchase_orders.create', b.projectId ?? null))) throw new ForbiddenException({ error: 'permission_denied', required: ['purchase_orders.create'] });
      await this.checkRefs(c, b);
      const number = (await c.query("SELECT sp.next_number('purchase_order', 'PO') n")).rows[0].n;
      const po = (await c.query(
        `INSERT INTO sp.purchase_orders (number, supplier_contact_id, warehouse_id, project_id, expected_date, notes)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, number`, [number, b.supplierId, b.warehouseId, b.projectId ?? null, b.expectedDate ?? null, b.notes ?? null])).rows[0];
      let n = 0;
      for (const l of b.lines ?? []) await this.insertLine(c, po.id, l, n++);
      return po;
    });
  }

  @Patch('purchase-orders/:id')
  @RequireAnyScope('purchase_orders.edit')
  @ApiBody({ schema: jsonSchema(PoPatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(PoPatch, raw);
    const map: Record<string, string> = { supplierId: 'supplier_contact_id', warehouseId: 'warehouse_id', projectId: 'project_id', expectedDate: 'expected_date', notes: 'notes' };
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id, 'purchase_orders.edit');
      this.requireDraft(po);
      await this.checkRefs(c, b);
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.purchase_orders SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return { status: 'ok' };
    });
  }

  @Delete('purchase-orders/:id')
  @HttpCode(200)
  @RequireAnyScope('purchase_orders.delete')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id, 'purchase_orders.delete');
      if (po.status !== 'draft' || po.submitted_at) throw new ConflictException({ error: 'purchase_order_has_history' });
      await c.query('DELETE FROM sp.purchase_orders WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Post('purchase-orders/:id/lines')
  @RequireAnyScope('purchase_orders.edit')
  @ApiOperation({ summary: 'Add a line (draft only). Unit and description come from the item; cost defaults to the catalogue cost.' })
  @ApiBody({ schema: jsonSchema(LineBody) })
  addLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(LineBody, raw);
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id, 'purchase_orders.edit');
      this.requireDraft(po);
      const sort = (await c.query('SELECT coalesce(max(sort), 0) + 1 n FROM sp.purchase_order_lines WHERE po_id = $1', [id])).rows[0].n;
      return this.insertLine(c, id, b, sort);
    });
  }

  private async poOfLine(c: PoolClient, ctx: RequestContext, lineId: string) {
    const l = (await c.query('SELECT po_id FROM sp.purchase_order_lines WHERE id = $1', [lineId])).rows[0];
    if (!l) throw new NotFoundException({ error: 'line_not_found' });
    const po = await this.loadPo(c, ctx, l.po_id, 'purchase_orders.edit');
    this.requireDraft(po);
    return po;
  }

  @Patch('purchase-order-lines/:id')
  @RequireAnyScope('purchase_orders.edit')
  @ApiBody({ schema: jsonSchema(LineBody.omit({ itemId: true }).partial()) })
  updateLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(LineBody.omit({ itemId: true }).partial(), raw);
    const map: Record<string, string> = { description: 'description', quantity: 'quantity', unitCost: 'unit_cost', vatRate: 'vat_rate', sort: 'sort' };
    return this.db.tx(ctx, async (c) => {
      await this.poOfLine(c, ctx, id);
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.purchase_order_lines SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k])]);
      return (await c.query('SELECT * FROM sp.purchase_order_lines WHERE id = $1', [id])).rows[0];
    });
  }

  @Delete('purchase-order-lines/:id')
  @HttpCode(200)
  @RequireAnyScope('purchase_orders.edit')
  removeLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      await this.poOfLine(c, ctx, id);
      await c.query('DELETE FROM sp.purchase_order_lines WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---------- workflow ----------
  private move(ctx: RequestContext, id: string, perm: string, from: string[], to: string, note?: string, extra?: (c: PoolClient, po: any) => Promise<void>) {
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id, perm);
      if (!from.includes(po.status)) throw new ConflictException({ error: 'invalid_purchase_order_status', status: po.status, expected: from });
      if (extra) await extra(c, po);
      await c.query('UPDATE sp.purchase_orders SET status = $2, status_note = coalesce($3, status_note) WHERE id = $1', [id, to, note ?? null]);
      return (await c.query('SELECT id, number, status, total, submitted_at, approved_at, sent_at, closed_at FROM sp.purchase_orders WHERE id = $1', [id])).rows[0];
    });
  }

  @Post('purchase-orders/:id/submit') @HttpCode(200) @RequireAnyScope('purchase_orders.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  submit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.edit', ['draft'], 'pending_approval', parse(NoteBody, raw ?? {}).note);
  }

  @Post('purchase-orders/:id/approve') @HttpCode(200) @RequireAnyScope('purchase_orders.approve') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'Human approval of a purchase order (purchase_orders.approve). The person who submitted it cannot approve it.' })
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.approve', ['pending_approval'], 'approved', parse(NoteBody, raw ?? {}).note, async (c, po) => {
      if (po.submitted_by !== ctx.userId) return;
      // Spending needs four eyes, unless the submitter is the only person able to approve.
      const others = (await c.query(
        `SELECT count(DISTINCT m.user_id)::int n FROM sp.memberships m WHERE m.is_active AND m.kind = 'staff' AND m.user_id <> $1
           AND sp.has_permission(m.user_id, 'purchase_orders.approve')`, [ctx.userId])).rows[0].n;
      if (others > 0) throw new ForbiddenException({ error: 'same_user_cannot_approve' });
    });
  }

  @Post('purchase-orders/:id/return') @HttpCode(200) @RequireAnyScope('purchase_orders.approve') @ApiBody({ schema: jsonSchema(NoteBody) })
  giveBack(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.approve', ['pending_approval'], 'draft', parse(NoteBody, raw ?? {}).note);
  }

  @Post('purchase-orders/:id/send') @HttpCode(200) @RequireAnyScope('purchase_orders.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  send(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.edit', ['approved'], 'sent', parse(NoteBody, raw ?? {}).note);
  }

  @Post('purchase-orders/:id/cancel') @HttpCode(200) @RequireAnyScope('purchase_orders.edit') @ApiBody({ schema: jsonSchema(ReasonBody) })
  cancel(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.edit', ['draft', 'pending_approval', 'approved', 'sent'], 'cancelled', parse(ReasonBody, raw).note);
  }

  @Post('purchase-orders/:id/close') @HttpCode(200) @RequireAnyScope('purchase_orders.edit') @ApiBody({ schema: jsonSchema(ReasonBody) })
  @ApiOperation({ summary: 'Short-close a partially received order: the rest will not be delivered.' })
  close(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'purchase_orders.edit', ['partially_received'], 'closed', parse(ReasonBody, raw).note);
  }

  @Post('purchase-orders/:id/receive')
  @HttpCode(200)
  @RequirePermission('inventory.create')
  @ApiOperation({ summary: 'Record a goods receipt (partial or full) into the order\'s warehouse at the order cost.' })
  @ApiBody({ schema: jsonSchema(ReceiveBody) })
  receive(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(ReceiveBody, raw);
    return this.db.tx(ctx, async (c) => {
      const po = await this.loadPo(c, ctx, id);
      if (!OPEN.includes(po.status)) throw new ConflictException({ error: 'invalid_purchase_order_status', status: po.status, expected: OPEN });
      const lines = new Map((await c.query('SELECT * FROM sp.purchase_order_lines WHERE po_id = $1', [id])).rows.map((l) => [l.id, l]));
      for (const r of b.lines) {
        const l = lines.get(r.lineId);
        if (!l) throw new BadRequestException({ error: 'line_not_found', lineId: r.lineId });
        if (Number(r.quantity) > Number(l.quantity) - Number(l.received_qty) + 1e-9) {
          throw new ConflictException({ error: 'over_receipt', lineId: r.lineId, open: String(Number(l.quantity) - Number(l.received_qty)) });
        }
      }
      const doc = await postStock(c, { kind: 'receipt', warehouseId: po.warehouse_id, poId: id, projectId: null, note: b.note ?? null },
        b.lines.map((r) => ({ itemId: lines.get(r.lineId).item_id, warehouseId: po.warehouse_id, quantity: r.quantity, poLineId: r.lineId })));
      const status = (await c.query('SELECT status FROM sp.purchase_orders WHERE id = $1', [id])).rows[0].status;
      return { id: doc.id, number: doc.number, status };
    });
  }

  // ---------- project procurement ----------
  /** Needs per item for a project: accepted quotations vs orders, receipts and issues. */
  static needsSql = `
    WITH need AS (
      SELECT l.item_id, sum(l.quantity) qty, sum(l.quantity * l.unit_cost) FILTER (WHERE l.unit_cost IS NOT NULL) est_cost
      FROM sp.quotation_lines l JOIN sp.quotation_versions v ON v.id = l.version_id JOIN sp.quotations q ON q.id = v.quotation_id
      JOIN sp.items i ON i.id = l.item_id
      WHERE q.project_id = $1 AND v.status = 'accepted' AND l.item_id IS NOT NULL AND i.kind <> 'service'
      GROUP BY l.item_id),
    ord AS (
      SELECT pl.item_id, sum(CASE WHEN po.status = 'closed' THEN pl.received_qty ELSE pl.quantity END) ordered, sum(pl.received_qty) received,
             sum(CASE WHEN po.status = 'closed' THEN round(pl.received_qty * pl.unit_cost, 2) ELSE pl.net END) ordered_cost
      FROM sp.purchase_order_lines pl JOIN sp.purchase_orders po ON po.id = pl.po_id
      WHERE po.project_id = $1 AND po.status <> 'cancelled' GROUP BY pl.item_id),
    iss AS (
      SELECT item_id, -sum(quantity) issued, -sum(quantity * unit_cost) issued_cost FROM sp.stock_movements WHERE project_id = $1 GROUP BY item_id),
    stk AS (SELECT item_id, sum(quantity) on_hand FROM sp.stock_levels GROUP BY item_id),
    ids AS (SELECT item_id FROM need UNION SELECT item_id FROM ord UNION SELECT item_id FROM iss)
    SELECT i.id AS item_id, i.sku, i.name_ar, i.name_en, i.unit, i.kind, i.cost_price, i.lead_time_days, i.min_order_qty,
           i.supplier_contact_id, s.name AS supplier_name,
           coalesce(need.qty, 0) needed, need.est_cost, coalesce(ord.ordered, 0) ordered, coalesce(ord.received, 0) received,
           coalesce(ord.ordered_cost, 0) ordered_cost, coalesce(iss.issued, 0) issued, coalesce(iss.issued_cost, 0) issued_cost,
           coalesce(stk.on_hand, 0) on_hand,
           -- issued beyond what this project's orders delivered came from general stock
           greatest(0, coalesce(need.qty, 0) - coalesce(ord.ordered, 0) - greatest(0, coalesce(iss.issued, 0) - coalesce(ord.received, 0))) to_order
    FROM ids JOIN sp.items i ON i.id = ids.item_id LEFT JOIN sp.contacts s ON s.id = i.supplier_contact_id
    LEFT JOIN need ON need.item_id = ids.item_id LEFT JOIN ord ON ord.item_id = ids.item_id
    LEFT JOIN iss ON iss.item_id = ids.item_id LEFT JOIN stk ON stk.item_id = ids.item_id
    ORDER BY i.kind, i.sku`;

  @Get('projects/:id/procurement')
  @RequireAnyScope('procurement.view', 'purchase_orders.view', 'inventory.view')
  @ApiOperation({ summary: 'Material needs of the project from its accepted quotation(s), against orders, receipts, issues and stock on hand.' })
  needs(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'procurement.view', 'purchase_orders.view', 'inventory.view');
      const items = (await c.query(PurchaseOrdersController.needsSql, [projectId])).rows;
      const accepted = (await c.query(
        `SELECT q.id, q.number, v.version, v.total FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id
         WHERE q.project_id = $1 AND v.status = 'accepted'`, [projectId])).rows;
      const orders = (await c.query(
        `SELECT po.id, po.number, po.status, po.total, s.name AS supplier_name, to_char(po.expected_date, 'YYYY-MM-DD') AS expected_date
         FROM sp.purchase_orders po JOIN sp.contacts s ON s.id = po.supplier_contact_id WHERE po.project_id = $1 ORDER BY po.created_at`, [projectId])).rows;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, projectId])).rows[0].ok as boolean;
      const seeCost = (await c.query(
        `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
          WHERE ra.membership_id = $1 AND rp.permission_key IN ('catalog.edit','finance.view')) ok`, [ctx.membershipId])).rows[0].ok;
      const strip = (r: any) => { if (seeCost) return r; const { cost_price: _a, est_cost: _b, ordered_cost: _c, issued_cost: _d, ...rest } = r; return rest; };
      return {
        accepted, orders, items: items.map(strip), costVisible: seeCost,
        rights: { generate: (await can('procurement.create')) && (await can('purchase_orders.create')), issue: await can('inventory.create') },
      };
    });
  }

  @Post('projects/:id/procurement/generate')
  @HttpCode(200)
  @RequireAnyScope('procurement.create')
  @ApiOperation({ summary: 'Create DRAFT purchase orders, one per supplier, for the quantities still to order. Nothing is sent or approved.' })
  @ApiBody({ schema: jsonSchema(GenerateBody) })
  generate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(GenerateBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'procurement.create');
      if (!(await this.canPo(c, ctx, 'purchase_orders.create', projectId))) throw new ForbiddenException({ error: 'permission_denied', required: ['purchase_orders.create'] });
      await requireWarehouse(c, b.warehouseId);
      const rows = (await c.query(PurchaseOrdersController.needsSql, [projectId])).rows.filter((r) => Number(r.to_order) > 0);
      if (!rows.length) throw new ConflictException({ error: 'nothing_to_order' });
      const skipped = rows.filter((r) => !r.supplier_contact_id).map((r) => ({ itemId: r.item_id, sku: r.sku, reason: 'no_supplier' }));
      const bySupplier = new Map<string, any[]>();
      for (const r of rows.filter((x) => x.supplier_contact_id)) bySupplier.set(r.supplier_contact_id, [...(bySupplier.get(r.supplier_contact_id) ?? []), r]);
      const created: { id: string; number: string; supplier: string; lines: number }[] = [];
      for (const [supplier, items] of bySupplier) {
        const lead = Math.max(0, ...items.map((i) => i.lead_time_days ?? 0));
        const number = (await c.query("SELECT sp.next_number('purchase_order', 'PO') n")).rows[0].n;
        const po = (await c.query(
          `INSERT INTO sp.purchase_orders (number, supplier_contact_id, warehouse_id, project_id, expected_date, notes)
           VALUES ($1,$2,$3,$4, sp.today() + $5::int, $6) RETURNING id, number`,
          [number, supplier, b.warehouseId, projectId, lead, 'مُنشأ من احتياجات المشروع حسب عرض السعر المقبول'])).rows[0];
        let n = 0;
        for (const it of items) {
          // Round up to the supplier's minimum order quantity when one is set.
          const min = it.min_order_qty ? Number(it.min_order_qty) : 0;
          const qty = Math.max(Number(it.to_order), min);
          await this.insertLine(c, po.id, { itemId: it.item_id, quantity: String(Math.round(qty * 1000) / 1000) } as any, n++);
        }
        created.push({ id: po.id, number: po.number, supplier: items[0].supplier_name, lines: items.length });
      }
      return { created, skipped };
    });
  }

  @Get('projects/:id/cost-comparison')
  @RequireAnyScope('finance.view', 'catalog.edit')
  @ApiOperation({ summary: 'Estimated cost (accepted quotation) against actual material cost issued to the project, per item.' })
  costs(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'finance.view', 'catalog.edit');
      const items = (await c.query(PurchaseOrdersController.needsSql, [projectId])).rows.map((r) => ({
        item_id: r.item_id, sku: r.sku, name_ar: r.name_ar, name_en: r.name_en, unit: r.unit,
        est_qty: r.needed, est_cost: r.est_cost == null ? null : Number(r.est_cost).toFixed(2),
        actual_qty: r.issued, actual_cost: Number(r.issued_cost).toFixed(2), committed_cost: Number(r.ordered_cost).toFixed(2),
        // Only meaningful once material has been issued; before that a negative number would look like a saving.
        variance: r.est_cost == null || Number(r.issued) === 0 ? null : (Number(r.issued_cost) - Number(r.est_cost)).toFixed(2),
      }));
      const other = (await c.query(
        `SELECT coalesce(sum(l.quantity * l.unit_cost), 0)::numeric(14,2) AS est_cost, coalesce(sum(l.net), 0)::numeric(14,2) AS revenue
         FROM sp.quotation_lines l JOIN sp.quotation_versions v ON v.id = l.version_id JOIN sp.quotations q ON q.id = v.quotation_id
         LEFT JOIN sp.items i ON i.id = l.item_id
         WHERE q.project_id = $1 AND v.status = 'accepted' AND (l.item_id IS NULL OR i.kind = 'service')`, [projectId])).rows[0];
      const accepted = (await c.query(
        `SELECT coalesce(sum(v.taxable), 0)::numeric(14,2) taxable, coalesce(sum(v.cost), 0)::numeric(14,2) cost
         FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = $1 AND v.status = 'accepted'`, [projectId])).rows[0];
      const sum = (k: 'est_cost' | 'actual_cost' | 'committed_cost') => items.reduce((a, r) => a + Number(r[k] ?? 0), 0).toFixed(2);
      return {
        items,
        totals: { materials_est: sum('est_cost'), materials_actual: sum('actual_cost'), materials_committed: sum('committed_cost'),
          services_est: other.est_cost, revenue: accepted.taxable, quoted_cost: accepted.cost },
      };
    });
  }
}
