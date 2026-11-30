import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe,
  Patch, Post, Put, Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { isSaudiVatNumber, zatcaQr } from '@smart-projects/measure';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';

export const FinanceSettings = z.object({
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  sellerAddress: z.string().trim().max(300).default(''),
  crNumber: z.string().trim().max(30).default(''),
  bankDetails: z.string().trim().max(500).default(''),
  invoiceNotes: z.string().trim().max(2000).default('شكراً لتعاملكم معنا.'),
});
type FinanceSettings = z.infer<typeof FinanceSettings>;

const money = (max = 1e10) => z.union([z.number(), z.string()]).transform((v) => String(v).trim())
  .refine((s) => /^\d+(\.\d{1,2})?$/.test(s) && Number(s) <= max, 'amount with at most 2 decimals');
const dec3 = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) > 0, 'positive, 3 decimals');
const pct = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,2})?$/.test(s) && Number(s) <= 100, 'percentage');

const NewInvoice = z.object({
  mode: z.enum(['quotation', 'blank']),
  quotationVersionId: z.uuid().optional(),
  pct: pct.optional(),                                       // quotation mode: share of the accepted quotation (default 100)
  title: z.string().trim().min(1).max(200).optional(),
}).refine((b) => b.mode === 'blank' || b.quotationVersionId, 'quotationVersionId is required');
const InvoicePatch = z.object({
  title: z.string().trim().min(1).max(200).optional(), supplyDate: z.iso.date().optional().nullable(), dueDate: z.iso.date().optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});
const LineBody = z.object({
  description: z.string().trim().min(1).max(500), quantity: dec3, unit: z.string().trim().min(1).max(20), unitPrice: money(),
  discountPct: pct.default('0'), vatRate: pct.default('15'), sort: z.number().int().min(0).max(100000).optional(),
});
const LINE_COLS: Record<string, string> = { description: 'description', quantity: 'quantity', unit: 'unit', unitPrice: 'unit_price', discountPct: 'discount_pct', vatRate: 'vat_rate', sort: 'sort' };
const CreditBody = z.object({ reason: z.string().trim().min(3).max(500) });
const ReceiptBody = z.object({
  invoiceId: z.uuid().optional().nullable(), amount: money().refine((s) => Number(s) > 0, 'positive'), method: z.enum(['cash', 'bank_transfer', 'card', 'cheque']),
  reference: z.string().trim().max(100).optional().nullable(), receivedOn: z.iso.date(), notes: z.string().max(1000).optional().nullable(),
});
const Reason = z.object({ reason: z.string().trim().min(3).max(500) });

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const sum = (xs: (string | number | null)[]) => xs.reduce<number>((a, x) => a + Number(x ?? 0), 0);
const r2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

@ApiTags('finance')
@Controller()
export class FinanceController {
  constructor(private readonly db: Db) {}

  static async settings(c: PoolClient): Promise<FinanceSettings> {
    const row = (await c.query('SELECT settings FROM sp.finance_settings')).rows[0];
    return FinanceSettings.parse(row?.settings ?? {});
  }

  @Get('finance-settings')
  @RequireAnyScope('finance.view', 'settings.view')
  getSettings(@Ctx() ctx: RequestContext) { return this.db.tx(ctx, (c) => FinanceController.settings(c)); }

  @Put('finance-settings')
  @RequirePermission('settings.edit')
  @ApiOperation({ summary: 'Seller address, CR number and bank details printed on tax invoices; default payment terms.' })
  @ApiBody({ schema: jsonSchema(FinanceSettings) })
  putSettings(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const s = parse(FinanceSettings, raw);
    return this.db.tx(ctx, async (c) => {
      await c.query(`INSERT INTO sp.finance_settings (settings) VALUES ($1)
                     ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = sp.current_user_id(), updated_at = now()`, [s]);
      return s;
    });
  }

  // ---------- project overview ----------
  @Get('projects/:id/finance')
  @RequireAnyScope('finance.view')
  @ApiOperation({ summary: 'Invoices, credit notes, receipts, balances and profitability of a project.' })
  overview(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'finance.view');
      const quotations = (await c.query(
        `SELECT v.id AS version_id, q.number, v.version, v.subtotal, v.discount_amount, v.taxable, v.vat, v.total,
                coalesce((SELECT sum(i.milestone_pct) FROM sp.invoices i WHERE i.quotation_version_id = v.id AND i.status = 'issued' AND i.kind = 'invoice'), 0) AS invoiced_pct
         FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = $1 AND v.status = 'accepted'`, [projectId])).rows;
      const invoices = (await c.query(
        `SELECT i.id, i.number, i.kind, i.status, i.title, i.invoice_type, i.subtotal, i.vat, i.total, i.issued_at, to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
                i.milestone_pct, i.original_invoice_id, o.number AS original_number,
                CASE WHEN i.kind = 'invoice' AND i.status = 'issued' THEN i.total - sp.invoice_credited(i.id)
                     - coalesce((SELECT sum(amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) END AS balance
         FROM sp.invoices i LEFT JOIN sp.invoices o ON o.id = i.original_invoice_id WHERE i.project_id = $1 ORDER BY i.created_at`, [projectId])).rows;
      const receipts = (await c.query(
        `SELECT r.id, r.number, r.amount, r.method, r.reference, to_char(r.received_on, 'YYYY-MM-DD') AS received_on, r.status, r.void_reason, i.number AS invoice_number
         FROM sp.receipts r LEFT JOIN sp.invoices i ON i.id = r.invoice_id WHERE r.project_id = $1 ORDER BY r.created_at`, [projectId])).rows;
      const issued = invoices.filter((i) => i.status === 'issued');
      const inv = issued.filter((i) => i.kind === 'invoice'), cn = issued.filter((i) => i.kind === 'credit_note');
      const posted = receipts.filter((r) => r.status === 'posted');
      const totals = {
        invoiced: r2(sum(inv.map((i) => i.total))), credited: r2(sum(cn.map((i) => i.total))),
        collected: r2(sum(posted.map((r) => r.amount))), on_account: r2(sum(posted.filter((r) => !r.invoice_number).map((r) => r.amount))),
        balance: r2(sum(inv.map((i) => i.balance))),
      };
      // Profitability: everyone who sees the project's finance (finance.view, checked above) sees its costs.
      let profit = null;
      {
        const materials = (await c.query('SELECT coalesce(-sum(quantity * unit_cost), 0)::numeric(14,2) v FROM sp.stock_movements WHERE project_id = $1', [projectId])).rows[0].v;
        const direct = (await c.query(
          "SELECT coalesce(sum(subtotal), 0)::numeric(14,2) v FROM sp.supplier_invoices WHERE project_id = $1 AND po_id IS NULL AND status = 'approved'", [projectId])).rows[0].v;
        const quotedCost = (await c.query(
          "SELECT coalesce(sum(v.cost), 0)::numeric(14,2) cost FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = $1 AND v.status = 'accepted'", [projectId])).rows[0].cost;
        const revenue = sum(inv.map((i) => i.subtotal)) - sum(cn.map((i) => i.subtotal));
        const cost = Number(materials) + Number(direct);
        profit = { revenue: r2(revenue), materials: String(materials), direct_costs: String(direct), cost: r2(cost), gross_profit: r2(revenue - cost),
          margin_pct: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null, quoted_cost: String(quotedCost),
          contract_value: r2(sum(quotations.map((q) => q.taxable))) };
      }
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, projectId])).rows[0].ok as boolean;
      return { quotations, invoices, receipts, totals, profit,
        rights: { create: await can('finance.create'), edit: await can('finance.edit'), approve: await can('finance.approve'),
          receive: await can('payments.create'), voidReceipt: await can('payments.approve') } };
    });
  }

  // ---------- invoices ----------
  private async loadInvoice(c: PoolClient, id: string, perm = 'finance.view') {
    const i = (await c.query("SELECT *, to_char(due_date, 'YYYY-MM-DD') AS due_date, to_char(supply_date, 'YYYY-MM-DD') AS supply_date FROM sp.invoices WHERE id = $1", [id])).rows[0];
    if (!i) throw new NotFoundException({ error: 'invoice_not_found' });
    await requireProject(c, i.project_id, perm);
    return i;
  }
  private requireDraft(i: { status: string }) { if (i.status !== 'draft') throw new ConflictException({ error: 'invoice_issued' }); }

  @Post('projects/:id/invoices')
  @RequireAnyScope('finance.create')
  @ApiOperation({ summary: 'Draft invoice: a share (milestone %) of an accepted quotation, one line per VAT rate, or a blank invoice.' })
  @ApiBody({ schema: jsonSchema(NewInvoice) })
  create(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(NewInvoice, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'finance.create');
      const s = await FinanceController.settings(c);
      let title = b.title ?? 'فاتورة ضريبية';
      let lines: { description: string; quantity: string; unit: string; unit_price: string; vat_rate: string }[] = [];
      let pctValue: string | null = null;
      if (b.mode === 'quotation') {
        const v = (await c.query(
          `SELECT v.id, v.vat_breakdown, q.number, q.title FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id
           WHERE v.id = $1 AND q.project_id = $2 AND v.status = 'accepted'`, [b.quotationVersionId, projectId])).rows[0];
        if (!v) throw new ConflictException({ error: 'quotation_not_accepted' });
        const share = Number(b.pct ?? '100');
        const done = Number((await c.query(
          "SELECT coalesce(sum(milestone_pct), 0) p FROM sp.invoices WHERE quotation_version_id = $1 AND status = 'issued' AND kind = 'invoice'", [v.id])).rows[0].p);
        if (done + share > 100) throw new ConflictException({ error: 'milestone_exceeds_quotation', invoiced_pct: done });
        pctValue = String(share);
        const label = share === 100 ? `توريد وتركيب حسب عرض السعر ${v.number}` : `دفعة ${share}% من قيمة عرض السعر ${v.number}`;
        title = b.title ?? (share === 100 ? `فاتورة — ${v.title}` : `فاتورة دفعة ${share}% — ${v.title}`);
        // The milestone that completes 100 % takes the exact remainder per VAT rate, so the amounts before VAT add up to the
        // quotation to the halala (each milestone rounded on its own could over-bill by 0.01). VAT is then computed on each
        // invoice's own amount, as a tax invoice requires; it can differ from the quotation's VAT by at most 0.01 per invoice.
        const billed = done + share === 100 ? Object.fromEntries((await c.query(
          `SELECT l.vat_rate::text AS rate, sum(l.net) AS net FROM sp.invoice_lines l JOIN sp.invoices i ON i.id = l.invoice_id
           WHERE i.quotation_version_id = $1 AND i.status = 'issued' AND i.kind = 'invoice' GROUP BY l.vat_rate`, [v.id])).rows.map((r) => [Number(r.rate), Number(r.net)])) : null;
        lines = (v.vat_breakdown as { rate: string; taxable: string }[]).filter((x) => Number(x.taxable) > 0).map((x) => ({
          description: v.vat_breakdown.length > 1 ? `${label} (ضريبة ${Number(x.rate)}%)` : label,
          quantity: '1', unit: 'each', vat_rate: x.rate,
          unit_price: billed ? r2(Number(x.taxable) - (billed[Number(x.rate)] ?? 0)) : r2(Number(x.taxable) * share / 100),
        }));
      }
      const inv = (await c.query(
        `INSERT INTO sp.invoices (project_id, title, quotation_version_id, milestone_pct, due_date, supply_date, notes)
         VALUES ($1,$2,$3,$4, sp.today() + $5::int, sp.today(), $6) RETURNING id`,
        [projectId, title, b.mode === 'quotation' ? b.quotationVersionId : null, pctValue, s.paymentTermsDays, s.invoiceNotes || null])).rows[0];
      let n = 0;
      for (const l of lines) await c.query('INSERT INTO sp.invoice_lines (invoice_id, sort, description, quantity, unit, unit_price, vat_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [inv.id, n++, l.description, l.quantity, l.unit, l.unit_price, l.vat_rate]);
      return { id: inv.id };
    });
  }

  @Get('invoices/:id')
  @RequireAnyScope('finance.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const i = await this.loadInvoice(c, id);
      const lines = (await c.query('SELECT * FROM sp.invoice_lines WHERE invoice_id = $1 ORDER BY sort, description', [id])).rows;
      const project = (await c.query(
        `SELECT p.id, p.code, p.name, p.site_address, p.site_city, ct.name AS client_name, ct.vat_number AS client_vat, ct.phone AS client_phone, ct.email AS client_email
         FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1`, [i.project_id])).rows[0];
      const original = i.original_invoice_id ? (await c.query('SELECT id, number, issued_at, total FROM sp.invoices WHERE id = $1', [i.original_invoice_id])).rows[0] : null;
      const credits = (await c.query("SELECT id, number, status, total FROM sp.invoices WHERE original_invoice_id = $1 ORDER BY created_at", [id])).rows;
      const receipts = (await c.query("SELECT id, number, amount, status, to_char(received_on, 'YYYY-MM-DD') AS received_on FROM sp.receipts WHERE invoice_id = $1 ORDER BY created_at", [id])).rows;
      const annex = i.quotation_version_id ? (await c.query(
        'SELECT description, quantity, unit, unit_price, discount_pct, net, group_label FROM sp.quotation_lines WHERE version_id = $1 ORDER BY sort', [i.quotation_version_id])).rows : [];
      const names = (await c.query('SELECT id, full_name FROM sp.users WHERE id = ANY($1)', [[i.created_by, i.issued_by].filter(Boolean)])).rows;
      const balance = i.kind === 'invoice' && i.status === 'issued'
        ? r2(Number(i.total) - Number((await c.query('SELECT sp.invoice_credited($1) v', [id])).rows[0].v) - sum(receipts.filter((r) => r.status === 'posted').map((r) => r.amount))) : null;
      const settings = await FinanceController.settings(c);
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, i.project_id])).rows[0].ok as boolean;
      return {
        invoice: { ...i, created_by_name: names.find((n) => n.id === i.created_by)?.full_name ?? null, issued_by_name: names.find((n) => n.id === i.issued_by)?.full_name ?? null },
        lines, project, original, credits, receipts, annex, balance, settings,
        rights: { edit: await can('finance.edit'), approve: await can('finance.approve'), receive: await can('payments.create') },
      };
    });
  }

  @Patch('invoices/:id')
  @RequireAnyScope('finance.edit')
  @ApiBody({ schema: jsonSchema(InvoicePatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(InvoicePatch, raw);
    const map: Record<string, string> = { title: 'title', supplyDate: 'supply_date', dueDate: 'due_date', notes: 'notes' };
    return this.db.tx(ctx, async (c) => {
      this.requireDraft(await this.loadInvoice(c, id, 'finance.edit'));
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.invoices SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return { status: 'ok' };
    });
  }

  @Delete('invoices/:id')
  @HttpCode(200)
  @RequireAnyScope('finance.edit')
  @ApiOperation({ summary: 'Delete a draft. Issued invoices are never deleted (issue a credit note).' })
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      this.requireDraft(await this.loadInvoice(c, id, 'finance.edit'));
      await c.query('DELETE FROM sp.invoices WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Post('invoices/:id/lines')
  @RequireAnyScope('finance.edit')
  @ApiBody({ schema: jsonSchema(LineBody) })
  addLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(LineBody, raw);
    return this.db.tx(ctx, async (c) => {
      this.requireDraft(await this.loadInvoice(c, id, 'finance.edit'));
      const sort = b.sort ?? (await c.query('SELECT coalesce(max(sort), 0) + 1 n FROM sp.invoice_lines WHERE invoice_id = $1', [id])).rows[0].n;
      return (await c.query(
        'INSERT INTO sp.invoice_lines (invoice_id, sort, description, quantity, unit, unit_price, discount_pct, vat_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [id, sort, b.description, b.quantity, b.unit, b.unitPrice, b.discountPct, b.vatRate])).rows[0];
    });
  }

  private async invoiceOfLine(c: PoolClient, lineId: string) {
    const l = (await c.query('SELECT invoice_id FROM sp.invoice_lines WHERE id = $1', [lineId])).rows[0];
    if (!l) throw new NotFoundException({ error: 'line_not_found' });
    const i = await this.loadInvoice(c, l.invoice_id, 'finance.edit');
    this.requireDraft(i);
    return i;
  }

  @Patch('invoice-lines/:id')
  @RequireAnyScope('finance.edit')
  @ApiBody({ schema: jsonSchema(LineBody.partial()) })
  updateLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(LineBody.partial(), raw);
    return this.db.tx(ctx, async (c) => {
      await this.invoiceOfLine(c, id);
      const keys = Object.keys(LINE_COLS).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.invoice_lines SET ${keys.map((k, i) => `${LINE_COLS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k])]);
      return (await c.query('SELECT * FROM sp.invoice_lines WHERE id = $1', [id])).rows[0];
    });
  }

  @Delete('invoice-lines/:id')
  @HttpCode(200)
  @RequireAnyScope('finance.edit')
  removeLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      await this.invoiceOfLine(c, id);
      await c.query('DELETE FROM sp.invoice_lines WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Post('invoices/:id/issue')
  @HttpCode(200)
  @RequireAnyScope('finance.edit', 'finance.approve')
  @ApiOperation({ summary: 'Issue the tax invoice (or credit note): gapless number, frozen seller and buyer, ZATCA phase-1 QR. Final afterwards. Credit notes need finance.approve.' })
  issue(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      // Invoices are issued with finance.edit; credit notes reduce revenue and need finance.approve.
      const i = await this.loadInvoice(c, id);
      const need = i.kind === 'credit_note' ? 'finance.approve' : 'finance.edit';
      if (!(await c.query('SELECT sp.can_project($1, $2) ok', [need, i.project_id])).rows[0].ok) {
        throw new ForbiddenException({ error: 'permission_denied', required: [need] });
      }
      this.requireDraft(i);
      const company = (await c.query(
        `SELECT co.name_ar, co.name_en, co.vat_number FROM sp.projects p JOIN sp.branches b ON b.id = p.branch_id JOIN sp.companies co ON co.id = b.company_id WHERE p.id = $1`,
        [i.project_id])).rows[0];
      if (!isSaudiVatNumber(company?.vat_number)) throw new ConflictException({ error: 'company_vat_missing' });
      const s = await FinanceController.settings(c);
      if (!s.sellerAddress) throw new ConflictException({ error: 'seller_address_missing' });
      const buyer = (await c.query(
        `SELECT ct.name, ct.company_name, ct.vat_number, ct.phone, ct.email, p.site_address, p.site_city
         FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1`, [i.project_id])).rows[0];
      if (!buyer?.name) throw new ConflictException({ error: 'project_has_no_client' });
      const type = isSaudiVatNumber(buyer.vat_number) ? 'standard' : 'simplified';
      const tot = (await c.query('SELECT total, vat FROM sp.invoices WHERE id = $1', [id])).rows[0];
      const issuedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      const qr = zatcaQr({ sellerName: company.name_ar, vatNumber: company.vat_number, timestamp: iso(issuedAt), total: tot.total, vat: tot.vat });
      const number = (await c.query('SELECT sp.next_number($1, $2) n', i.kind === 'invoice' ? ['tax_invoice', 'INV'] : ['credit_note', 'CN'])).rows[0].n;
      await c.query(
        `UPDATE sp.invoices SET status = 'issued', number = $2, issued_at = $3, invoice_type = $4, qr_tlv = $5, buyer = $6, seller = $7 WHERE id = $1`,
        [id, number, issuedAt, type, qr, JSON.stringify({ name: buyer.company_name || buyer.name, contact: buyer.name, vat_number: buyer.vat_number, phone: buyer.phone,
          email: buyer.email, address: [buyer.site_address, buyer.site_city].filter(Boolean).join('، ') || null }),
        JSON.stringify({ name_ar: company.name_ar, name_en: company.name_en, vat_number: company.vat_number, address: s.sellerAddress, cr_number: s.crNumber || null,
          bank: s.bankDetails || null })]);
      return { number, invoice_type: type, qr };
    });
  }

  @Post('invoices/:id/credit-note')
  @RequireAnyScope('finance.create')
  @ApiOperation({ summary: 'Draft a credit note against an issued invoice, starting from a copy of its lines (edit them down before issuing).' })
  @ApiBody({ schema: jsonSchema(CreditBody) })
  creditNote(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(CreditBody, raw);
    return this.db.tx(ctx, async (c) => {
      const i = await this.loadInvoice(c, id, 'finance.create');
      if (i.status !== 'issued' || i.kind !== 'invoice') throw new ConflictException({ error: 'credit_needs_issued_invoice' });
      const cn = (await c.query(
        `INSERT INTO sp.invoices (project_id, kind, original_invoice_id, title, reason, supply_date) VALUES ($1,'credit_note',$2,$3,$4,sp.today()) RETURNING id`,
        [i.project_id, id, `إشعار دائن على الفاتورة ${i.number}`, b.reason])).rows[0];
      await c.query(`INSERT INTO sp.invoice_lines (invoice_id, sort, description, quantity, unit, unit_price, discount_pct, vat_rate)
                     SELECT $2, sort, description, quantity, unit, unit_price, discount_pct, vat_rate FROM sp.invoice_lines WHERE invoice_id = $1`, [id, cn.id]);
      return { id: cn.id };
    });
  }

  // ---------- receipts ----------
  @Post('projects/:id/receipts')
  @RequireAnyScope('payments.create')
  @ApiOperation({ summary: 'Record money received from the client, against an issued invoice or on account. Never above the balance due.' })
  @ApiBody({ schema: jsonSchema(ReceiptBody) })
  receive(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(ReceiptBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'payments.create');
      const number = (await c.query("SELECT sp.next_number('receipt', 'RCPT') n")).rows[0].n;
      try {
        await c.query('SAVEPOINT r');
        const r = (await c.query(
          `INSERT INTO sp.receipts (number, project_id, invoice_id, amount, method, reference, received_on, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, number`,
          [number, projectId, b.invoiceId ?? null, b.amount, b.method, b.reference ?? null, b.receivedOn, b.notes ?? null])).rows[0];
        return r;
      } catch (e: any) {
        const m = /more than the balance due \((-?[\d.]+)\)/.exec(e?.message ?? '');
        if (m) { await c.query('ROLLBACK TO SAVEPOINT r'); throw new ConflictException({ error: 'exceeds_balance', balance: m[1] }); }
        throw e;
      }
    });
  }

  @Get('receipts/:id')
  @RequireAnyScope('finance.view', 'payments.view')
  getReceipt(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query(
        `SELECT r.*, to_char(r.received_on, 'YYYY-MM-DD') AS received_on, i.number AS invoice_number, u.full_name AS created_by_name, v.full_name AS voided_by_name
         FROM sp.receipts r LEFT JOIN sp.invoices i ON i.id = r.invoice_id LEFT JOIN sp.users u ON u.id = r.created_by LEFT JOIN sp.users v ON v.id = r.voided_by WHERE r.id = $1`, [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'receipt_not_found' });
      await requireProject(c, r.project_id, 'finance.view', 'payments.view');
      const project = (await c.query(
        `SELECT p.code, p.name, ct.name AS client_name, co.name_ar AS company_name_ar, co.name_en AS company_name_en, co.vat_number AS company_vat
         FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id JOIN sp.branches b ON b.id = p.branch_id JOIN sp.companies co ON co.id = b.company_id WHERE p.id = $1`,
        [r.project_id])).rows[0];
      return { receipt: r, project };
    });
  }

  @Post('receipts/:id/void')
  @HttpCode(200)
  @RequireAnyScope('payments.approve')
  @ApiOperation({ summary: 'Void a receipt (e.g. a bounced cheque). It stays on record with the reason.' })
  @ApiBody({ schema: jsonSchema(Reason) })
  voidReceipt(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(Reason, raw);
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT project_id, status FROM sp.receipts WHERE id = $1', [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'receipt_not_found' });
      await requireProject(c, r.project_id, 'payments.approve');
      if (r.status !== 'posted') throw new ConflictException({ error: 'receipt_voided' });
      await c.query("UPDATE sp.receipts SET status = 'voided', void_reason = $2 WHERE id = $1", [id, b.reason]);
      return { status: 'voided' };
    });
  }

  // ---------- receivables ----------
  @Get('receivables')
  @RequireAnyScope('finance.view')
  @ApiOperation({ summary: 'Issued invoices with an amount still due, with ageing by days past the due date.' })
  receivables(@Ctx() ctx: RequestContext, @Query('asOf') asOf?: string) {
    if (asOf && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new BadRequestException({ error: 'invalid_date' });
    return this.db.tx(ctx, async (c) => {
      const rows = (await c.query(
        `SELECT * FROM (
           SELECT i.id, i.number, i.total, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.issued_at, p.id AS project_id, p.code AS project_code, p.name AS project_name,
                  i.buyer->>'name' AS client_name,
                  i.total - sp.invoice_credited(i.id) - coalesce((SELECT sum(amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) AS balance,
                  greatest(0, coalesce($1::date, sp.today()) - i.due_date) AS days_overdue
           FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id
           WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.project_id IN (SELECT sp.visible_projects('finance.view'))) x
         WHERE balance > 0 ORDER BY days_overdue DESC, due_date`, [asOf ?? null])).rows;
      const bucket = (d: number) => (d === 0 ? 'current' : d <= 30 ? 'd1_30' : d <= 60 ? 'd31_60' : d <= 90 ? 'd61_90' : 'd90_plus');
      const aging: Record<string, string> = { current: '0.00', d1_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00' };
      for (const r of rows) aging[bucket(r.days_overdue)] = r2(Number(aging[bucket(r.days_overdue)]) + Number(r.balance));
      return { items: rows.map((r) => ({ ...r, bucket: bucket(r.days_overdue) })), aging, total: r2(sum(rows.map((r) => r.balance))) };
    });
  }
}
