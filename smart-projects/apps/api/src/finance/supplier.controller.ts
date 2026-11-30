import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';

const money = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,2})?$/.test(s) && Number(s) <= 1e10, 'amount');
const SupplierInvoiceBody = z.object({
  supplierId: z.uuid(), supplierRef: z.string().trim().min(1).max(60), poId: z.uuid().optional().nullable(), projectId: z.uuid().optional().nullable(),
  invoiceDate: z.iso.date(), dueDate: z.iso.date().optional().nullable(), subtotal: money, vat: money, notes: z.string().max(2000).optional().nullable(),
});
const Decision = z.object({ note: z.string().trim().max(1000).optional() });
const Reason = z.object({ note: z.string().trim().min(3).max(1000) });
const PaymentBody = z.object({ amount: money.refine((s) => Number(s) > 0, 'positive'), method: z.enum(['cash', 'bank_transfer', 'card', 'cheque']), reference: z.string().trim().max(100).optional().nullable() });
const PaidBody = z.object({ reference: z.string().trim().max(100).optional().nullable(), paidOn: z.iso.date().optional() });
const ListQuery = z.object({ status: z.enum(['draft', 'approved', 'rejected', 'unpaid']).optional(), supplierId: z.uuid().optional() });

/** A variance above this share of the received value needs a written reason before approval. */
const TOLERANCE = 0.01;

@ApiTags('finance')
@Controller()
export class SupplierFinanceController {
  constructor(private readonly db: Db) {}

  private async load(c: PoolClient, id: string) {
    const r = (await c.query(`SELECT si.*, to_char(si.invoice_date, 'YYYY-MM-DD') AS invoice_date, to_char(si.due_date, 'YYYY-MM-DD') AS due_date
                              FROM sp.supplier_invoices si WHERE id = $1`, [id])).rows[0];
    if (!r) throw new NotFoundException({ error: 'supplier_invoice_not_found' });
    return r;
  }

  @Get('supplier-invoices')
  @RequireAnyScope('finance.view')
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw ?? {});
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT * FROM (
         SELECT si.id, si.supplier_contact_id, si.supplier_ref, si.status, si.subtotal, si.vat, si.total, si.variance, to_char(si.invoice_date, 'YYYY-MM-DD') AS invoice_date,
                to_char(si.due_date, 'YYYY-MM-DD') AS due_date, s.name AS supplier_name, po.number AS po_number, p.name AS project_name,
                si.total - coalesce((SELECT sum(amount) FROM sp.supplier_payments sp2 WHERE sp2.supplier_invoice_id = si.id AND sp2.status = 'paid'), 0) AS unpaid,
                (SELECT count(*) FROM sp.supplier_payments sp3 WHERE sp3.supplier_invoice_id = si.id AND sp3.status = 'pending')::int AS pending_payments
         FROM sp.supplier_invoices si JOIN sp.contacts s ON s.id = si.supplier_contact_id
         LEFT JOIN sp.purchase_orders po ON po.id = si.po_id LEFT JOIN sp.projects p ON p.id = si.project_id
         WHERE sp.has_permission($1, 'finance.view') OR (si.project_id IS NOT NULL AND si.project_id IN (SELECT sp.visible_projects('finance.view')))) x
       WHERE ($2::text IS NULL OR ($2 = 'unpaid' AND status = 'approved' AND unpaid > 0) OR status = $2) AND ($3::uuid IS NULL OR supplier_contact_id = $3)
       ORDER BY invoice_date DESC LIMIT 500`, [ctx.userId, q.status ?? null, q.supplierId ?? null])).rows);
  }

  @Post('supplier-invoices')
  @RequirePermission('finance.create')
  @ApiOperation({ summary: 'Book a supplier invoice. With a purchase order it is matched against the value received and not yet invoiced.' })
  @ApiBody({ schema: jsonSchema(SupplierInvoiceBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(SupplierInvoiceBody, raw);
    return this.db.tx(ctx, async (c) => {
      let projectId = b.projectId ?? null, received: string | null = null, variance: string | null = null;
      if (b.poId) {
        const po = (await c.query('SELECT supplier_contact_id, project_id, status FROM sp.purchase_orders WHERE id = $1', [b.poId])).rows[0];
        if (!po) throw new ConflictException({ error: 'purchase_order_not_found' });
        if (po.supplier_contact_id !== b.supplierId) throw new ConflictException({ error: 'po_supplier_mismatch' });
        projectId = po.project_id;
        const v = (await c.query(
          `SELECT coalesce(sum(round(received_qty * unit_cost, 2)), 0) - coalesce((SELECT sum(subtotal) FROM sp.supplier_invoices
             WHERE po_id = $1 AND status <> 'rejected'), 0) AS open_value FROM sp.purchase_order_lines WHERE po_id = $1`, [b.poId])).rows[0];
        received = Number(v.open_value).toFixed(2);
        variance = (Number(b.subtotal) - Number(received)).toFixed(2);
      }
      if (projectId) await requireProject(c, projectId, 'finance.create');
      try {
        await c.query('SAVEPOINT si');
        return (await c.query(
          `INSERT INTO sp.supplier_invoices (supplier_contact_id, supplier_ref, po_id, project_id, invoice_date, due_date, subtotal, vat, received_value, variance, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, total, received_value, variance`,
          [b.supplierId, b.supplierRef, b.poId ?? null, projectId, b.invoiceDate, b.dueDate ?? null, b.subtotal, b.vat, received, variance, b.notes ?? null])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') { await c.query('ROLLBACK TO SAVEPOINT si'); throw new ConflictException({ error: 'supplier_invoice_duplicate' }); }
        throw e;
      }
    });
  }

  @Get('supplier-invoices/:id')
  @RequireAnyScope('finance.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const si = await this.load(c, id);
      if (si.project_id) await requireProject(c, si.project_id, 'finance.view');
      else if (!(await c.query("SELECT sp.has_permission($1, 'finance.view') ok", [ctx.userId])).rows[0].ok) throw new NotFoundException({ error: 'supplier_invoice_not_found' });
      const supplier = (await c.query('SELECT id, name, vat_number, phone FROM sp.contacts WHERE id = $1', [si.supplier_contact_id])).rows[0];
      const po = si.po_id ? (await c.query('SELECT id, number, status, total FROM sp.purchase_orders WHERE id = $1', [si.po_id])).rows[0] : null;
      const payments = (await c.query(
        `SELECT p.*, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, r.full_name AS requested_by_name, a.full_name AS approved_by_name
         FROM sp.supplier_payments p LEFT JOIN sp.users r ON r.id = p.requested_by LEFT JOIN sp.users a ON a.id = p.approved_by
         WHERE p.supplier_invoice_id = $1 ORDER BY p.requested_at`, [id])).rows;
      const names = (await c.query('SELECT id, full_name FROM sp.users WHERE id = ANY($1)', [[si.created_by, si.approved_by].filter(Boolean)])).rows;
      const paid = payments.filter((p) => p.status === 'paid').reduce((a, p) => a + Number(p.amount), 0);
      const committed = payments.filter((p) => p.status !== 'rejected').reduce((a, p) => a + Number(p.amount), 0);
      const perm = async (k: string) => (await c.query('SELECT sp.has_permission($1, $2) ok', [ctx.userId, k])).rows[0].ok as boolean;
      return {
        invoice: { ...si, created_by_name: names.find((n) => n.id === si.created_by)?.full_name ?? null, approved_by_name: names.find((n) => n.id === si.approved_by)?.full_name ?? null,
          needs_reason: si.variance != null && Math.abs(Number(si.variance)) > Math.max(1, Math.abs(Number(si.received_value ?? 0)) * TOLERANCE) },
        supplier, po, payments, paid: paid.toFixed(2), available: (Number(si.total) - committed).toFixed(2),
        rights: { approve: await perm('finance.approve'), request: await perm('payments.create'), approvePayment: await perm('payments.approve'), pay: await perm('payments.edit'),
          delete: await perm('finance.edit') },
      };
    });
  }

  @Post('supplier-invoices/:id/approve')
  @HttpCode(200)
  @RequirePermission('finance.approve')
  @ApiOperation({ summary: 'Approve for payment. Not by the person who entered it; a variance against the received goods needs a reason.' })
  @ApiBody({ schema: jsonSchema(Decision) })
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(Decision, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      const si = await this.load(c, id);
      if (si.status !== 'draft') throw new ConflictException({ error: 'invalid_supplier_invoice_status', status: si.status });
      if (si.created_by === ctx.userId && (await c.query(
        `SELECT EXISTS (SELECT 1 FROM sp.memberships m WHERE m.is_active AND m.kind = 'staff' AND m.user_id <> $1 AND sp.has_permission(m.user_id, 'finance.approve')) ok`,
        [ctx.userId])).rows[0].ok) throw new ForbiddenException({ error: 'same_user_cannot_approve' });
      const big = si.variance != null && Math.abs(Number(si.variance)) > Math.max(1, Math.abs(Number(si.received_value ?? 0)) * TOLERANCE);
      if (big && !b.note) throw new ConflictException({ error: 'variance_needs_reason', variance: si.variance, received_value: si.received_value });
      await c.query("UPDATE sp.supplier_invoices SET status = 'approved', decision_note = $2 WHERE id = $1", [id, b.note ?? null]);
      return { status: 'approved' };
    });
  }

  @Post('supplier-invoices/:id/reject')
  @HttpCode(200)
  @RequirePermission('finance.approve')
  @ApiBody({ schema: jsonSchema(Reason) })
  reject(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(Reason, raw);
    return this.db.tx(ctx, async (c) => {
      const si = await this.load(c, id);
      if (si.status !== 'draft') throw new ConflictException({ error: 'invalid_supplier_invoice_status', status: si.status });
      await c.query("UPDATE sp.supplier_invoices SET status = 'rejected', decision_note = $2 WHERE id = $1", [id, b.note]);
      return { status: 'rejected' };
    });
  }

  @Delete('supplier-invoices/:id')
  @HttpCode(200)
  @RequirePermission('finance.edit')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const si = await this.load(c, id);
      if (si.status !== 'draft') throw new ConflictException({ error: 'invalid_supplier_invoice_status', status: si.status });
      await c.query('DELETE FROM sp.supplier_invoices WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---------- supplier payments ----------
  @Post('supplier-invoices/:id/payments')
  @RequirePermission('payments.create')
  @ApiOperation({ summary: 'Request a payment to the supplier. Nothing is paid until another person approves it.' })
  @ApiBody({ schema: jsonSchema(PaymentBody) })
  requestPayment(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(PaymentBody, raw);
    return this.db.tx(ctx, async (c) => {
      await this.load(c, id);
      const number = (await c.query("SELECT sp.next_number('supplier_payment', 'PAY') n")).rows[0].n;
      try {
        await c.query('SAVEPOINT p');
        return (await c.query(
          `INSERT INTO sp.supplier_payments (number, supplier_invoice_id, amount, method, reference) VALUES ($1,$2,$3,$4,$5) RETURNING id, number, status`,
          [number, id, b.amount, b.method, b.reference ?? null])).rows[0];
      } catch (e: any) {
        const m = /more than what is left to pay \((-?[\d.]+)\)/.exec(e?.message ?? '');
        if (m) { await c.query('ROLLBACK TO SAVEPOINT p'); throw new ConflictException({ error: 'exceeds_supplier_balance', available: m[1] }); }
        if (/only approved supplier invoices/.test(e?.message ?? '')) { await c.query('ROLLBACK TO SAVEPOINT p'); throw new ConflictException({ error: 'supplier_invoice_not_approved' }); }
        throw e;
      }
    });
  }

  @Get('supplier-payments')
  @RequireAnyScope('payments.view')
  payments(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    if (status && !['pending', 'approved', 'paid', 'rejected'].includes(status)) throw new ConflictException({ error: 'invalid_status' });
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT p.id, p.number, p.amount, p.method, p.status, p.requested_at, r.full_name AS requested_by_name, si.id AS supplier_invoice_id, si.supplier_ref,
              s.name AS supplier_name
       FROM sp.supplier_payments p JOIN sp.supplier_invoices si ON si.id = p.supplier_invoice_id JOIN sp.contacts s ON s.id = si.supplier_contact_id
       LEFT JOIN sp.users r ON r.id = p.requested_by WHERE ($1::text IS NULL OR p.status = $1) ORDER BY p.requested_at DESC LIMIT 500`, [status ?? null])).rows);
  }

  private async movePayment(ctx: RequestContext, id: string, to: string, extra: Record<string, unknown> = {}) {
    return this.db.tx(ctx, async (c) => {
      const p = (await c.query('SELECT status, requested_by FROM sp.supplier_payments WHERE id = $1', [id])).rows[0];
      if (!p) throw new NotFoundException({ error: 'payment_not_found' });
      const from = { approved: ['pending'], rejected: ['pending'], paid: ['approved'] }[to]!;
      if (!from.includes(p.status)) throw new ConflictException({ error: 'invalid_payment_status', status: p.status });
      if (to === 'approved' && p.requested_by === ctx.userId) throw new ForbiddenException({ error: 'same_user_cannot_approve' });
      const keys = Object.keys(extra);
      await c.query(`UPDATE sp.supplier_payments SET status = $2${keys.map((k, i) => `, ${k} = $${i + 3}`).join('')} WHERE id = $1`, [id, to, ...keys.map((k) => extra[k])]);
      return (await c.query('SELECT id, number, status, approved_at, paid_on FROM sp.supplier_payments WHERE id = $1', [id])).rows[0];
    });
  }

  @Post('supplier-payments/:id/approve') @HttpCode(200) @RequirePermission('payments.approve')
  @ApiOperation({ summary: 'Approve a payment request (always a different person from the requester).' })
  approvePayment(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.movePayment(ctx, id, 'approved'); }

  @Post('supplier-payments/:id/reject') @HttpCode(200) @RequirePermission('payments.approve') @ApiBody({ schema: jsonSchema(Reason) })
  rejectPayment(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.movePayment(ctx, id, 'rejected', { decision_note: parse(Reason, raw).note });
  }

  @Post('supplier-payments/:id/paid') @HttpCode(200) @RequirePermission('payments.edit') @ApiBody({ schema: jsonSchema(PaidBody) })
  @ApiOperation({ summary: 'Record that an approved payment was made (bank reference, date).' })
  markPaid(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(PaidBody, raw ?? {});
    return this.movePayment(ctx, id, 'paid', { reference: b.reference ?? null, paid_on: b.paidOn ?? null });
  }
}
