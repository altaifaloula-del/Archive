import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AllowPortal, Ctx, RequestContext } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { advanceStage } from '../execution/execution.util';
import { sendFile, storeFile, supplierPerformance, writeFile } from './files';
import { ServiceController } from './service.controller';

/**
 * The customer and supplier portals. Portal users hold no roles; every query here is limited to the contact the
 * session's membership belongs to (ctx.contactId), on top of the tenant isolation enforced by the database.
 */
const Decision = z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(2000).optional() })
  .refine((b) => b.decision === 'approved' || (b.note ?? '').length >= 3, 'a reason is required when rejecting');
const NoteBody = z.object({ note: z.string().trim().max(2000).optional() });
const Reason = z.object({ note: z.string().trim().min(3).max(2000) });
const MaintenanceBody = z.object({
  title: z.string().trim().min(3).max(200), description: z.string().trim().max(4000).optional().nullable(),
  category: z.enum(['motor', 'track', 'fabric', 'installation', 'cleaning', 'other']).default('other'), priority: z.enum(['low', 'normal', 'urgent']).default('normal'),
});
const RateBody = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional() });
const MessageBody = z.object({ body: z.string().trim().min(1).max(4000), projectId: z.uuid().optional().nullable() });
const ProfileBody = z.object({
  phone: z.string().trim().max(30).optional().nullable(), email: z.email().optional().nullable().or(z.literal('')).transform((v) => v || null),
  companyName: z.string().trim().max(200).optional().nullable(), address: z.string().trim().max(300).optional().nullable(), city: z.string().trim().max(100).optional().nullable(),
  vatNumber: z.string().regex(/^3\d{13}3$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
});
const money = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,2})?$/.test(s), 'amount');
const QuoteBody = z.object({
  decline: z.boolean().default(false), note: z.string().trim().max(500).optional(),
  lines: z.array(z.object({ lineId: z.uuid(), unitPrice: money, leadTimeDays: z.number().int().min(0).max(365).optional().nullable(), note: z.string().trim().max(500).optional() })).max(200).default([]),
});
const AckBody = z.object({ confirmedDate: z.iso.date().optional().nullable(), note: z.string().trim().max(1000).optional() });
const SupplierInvoiceBody = z.object({ poId: z.uuid().optional().nullable(), supplierRef: z.string().trim().min(1).max(60), invoiceDate: z.iso.date(), subtotal: money, vat: money,
  notes: z.string().max(2000).optional().nullable() });

@ApiTags('portal')
@Controller('portal')
export class PortalController {
  constructor(private readonly db: Db) {}

  private customer(ctx: RequestContext) { if (ctx.kind !== 'customer' || !ctx.contactId) throw new ForbiddenException({ error: 'customers_only' }); return ctx.contactId; }
  private supplier(ctx: RequestContext) { if (ctx.kind !== 'supplier' || !ctx.contactId) throw new ForbiddenException({ error: 'suppliers_only' }); return ctx.contactId; }
  /** The project, only if it belongs to this client; otherwise it does not exist for them. */
  private async ownProject(c: PoolClient, contactId: string, projectId: string) {
    const p = (await c.query('SELECT * FROM sp.projects WHERE id = $1 AND client_contact_id = $2', [projectId, contactId])).rows[0];
    if (!p) throw new NotFoundException({ error: 'project_not_found' });
    return p;
  }

  @Get('me')
  @AllowPortal()
  me(@Ctx() ctx: RequestContext) {
    if (ctx.kind === 'staff' || !ctx.contactId) throw new ForbiddenException({ error: 'portal_only' });
    return this.db.tx(ctx, async (c) => {
      const contact = (await c.query('SELECT id, kind, name, company_name, phone, email, vat_number, city, address FROM sp.contacts WHERE id = $1', [ctx.contactId])).rows[0];
      const company = (await c.query('SELECT name_ar, name_en FROM sp.companies ORDER BY created_at LIMIT 1')).rows[0];
      const unread = (await c.query("SELECT count(*)::int n FROM sp.portal_messages WHERE contact_id = $1 AND direction = 'to_contact' AND read_at IS NULL", [ctx.contactId])).rows[0].n;
      return { kind: ctx.kind, contact, company, unread };
    });
  }

  // =============================== customers ===============================
  @Get('projects')
  @AllowPortal()
  projects(@Ctx() ctx: RequestContext) {
    const me = this.customer(ctx);
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT p.id, p.code, p.name, p.status, p.stage_key, to_char(p.due_date, 'YYYY-MM-DD') AS due_date, p.site_city,
              (SELECT s FROM jsonb_array_elements(t.default_stages) s WHERE s->>'key' = p.stage_key) AS stage,
              (SELECT i FROM jsonb_array_elements(t.default_stages) WITH ORDINALITY x(s, i) WHERE s->>'key' = p.stage_key)::int AS stage_index,
              jsonb_array_length(t.default_stages) AS stages,
              (SELECT min(j.starts_at) FROM sp.installation_jobs j WHERE j.project_id = p.id AND j.status = 'scheduled' AND j.starts_at > now()) AS next_visit
       FROM sp.projects p JOIN sp.project_types t ON t.id = p.project_type_id WHERE p.client_contact_id = $1 ORDER BY p.created_at DESC`, [me])).rows);
  }

  @Get('projects/:id')
  @AllowPortal()
  @ApiOperation({ summary: 'Everything the client may see about one of their projects.' })
  project(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.customer(ctx);
    return this.db.tx(ctx, async (c) => {
      const p = await this.ownProject(c, me, id);
      const type = (await c.query('SELECT default_stages FROM sp.project_types WHERE id = $1', [p.project_type_id])).rows[0];
      const approval = (await c.query('SELECT version, approved_at, snapshot FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
      const measurements = approval ? {
        version: approval.version, approved_at: approval.approved_at,
        openings: (approval.snapshot.openings ?? []).filter((o: any) => o.result).map((o: any) => ({
          location: `${o.floor} — ${o.room}`, label: o.label, product: o.product, quantity: o.input.quantity ?? 1, width_mm: o.input.widthMm, height_mm: o.input.heightMm,
          fabric: o.items?.fabric ? { sku: o.items.fabric.sku, name_ar: o.items.fabric.name_ar, color_hex: o.items.fabric.color_hex ?? null } : null,
        })),
      } : null;
      const approvals = (await c.query('SELECT subject, ref_id, ref_version, decision, note, decided_at FROM sp.customer_approvals WHERE project_id = $1 ORDER BY decided_at DESC', [id])).rows;
      const quotations = (await c.query(
        `SELECT v.id AS version_id, q.number, q.title, v.version, v.status, v.subtotal, v.discount_amount, v.vat, v.total, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until,
                v.sent_at, v.decided_at, v.decision_note
         FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id
         WHERE q.project_id = $1 AND v.status IN ('sent','accepted','rejected') ORDER BY v.sent_at DESC`, [id])).rows;
      const invoices = (await c.query(
        `SELECT i.id, i.number, i.kind, i.title, i.total, i.issued_at, to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
                CASE WHEN i.kind = 'invoice' THEN i.total - sp.invoice_credited(i.id) - coalesce((SELECT sum(amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) END AS balance
         FROM sp.invoices i WHERE i.project_id = $1 AND i.status = 'issued' ORDER BY i.issued_at`, [id])).rows;
      const receipts = (await c.query("SELECT id, number, amount, method, to_char(received_on, 'YYYY-MM-DD') AS received_on FROM sp.receipts WHERE project_id = $1 AND status = 'posted' ORDER BY received_on", [id])).rows;
      const visits = (await c.query(
        "SELECT j.number, j.status, j.starts_at, j.ends_at, t.name AS team_name FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id WHERE j.project_id = $1 AND j.status <> 'cancelled' ORDER BY j.starts_at", [id])).rows;
      const handovers = (await c.query("SELECT id, number, signed_at FROM sp.handovers WHERE project_id = $1 AND status = 'signed'", [id])).rows;
      const warranty = (await c.query("SELECT to_char(starts_on, 'YYYY-MM-DD') starts_on, to_char(ends_on, 'YYYY-MM-DD') ends_on, terms, ends_on >= sp.today() AS active FROM sp.warranties WHERE project_id = $1", [id])).rows[0] ?? null;
      const maintenance = (await c.query('SELECT id, number, title, status, under_warranty, rating, created_at, resolution FROM sp.maintenance_requests WHERE project_id = $1 ORDER BY created_at DESC', [id])).rows;
      const files = (await c.query(`SELECT * FROM (SELECT DISTINCT ON (document_key) id, title, category, content_type, version, created_at FROM sp.files
         WHERE project_id = $1 AND entity = 'project' AND visible_to_portal ORDER BY document_key, version DESC) latest ORDER BY created_at DESC`, [id])).rows;
      return {
        project: { id: p.id, code: p.code, name: p.name, status: p.status, stage_key: p.stage_key, due_date: p.due_date, site_city: p.site_city, site_address: p.site_address },
        stages: type.default_stages, measurements, approvals, quotations, invoices, receipts, visits, handovers, warranty, maintenance, files,
      };
    });
  }

  @Post('projects/:id/measurements/decision')
  @HttpCode(200)
  @AllowPortal()
  @ApiOperation({ summary: 'The client approves (or questions, with a reason) the latest approved measurements and fabrics.' })
  @ApiBody({ schema: jsonSchema(Decision) })
  measurementsDecision(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.customer(ctx);
    const b = parse(Decision, raw);
    return this.db.tx(ctx, async (c) => {
      await this.ownProject(c, me, id);
      const v = (await c.query('SELECT version FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
      if (!v) throw new ConflictException({ error: 'measurements_not_approved' });
      await c.query("INSERT INTO sp.customer_approvals (project_id, contact_id, subject, ref_version, decision, note) VALUES ($1,$2,'measurements',$3,$4,$5)",
        [id, me, v.version, b.decision, b.note ?? null]);
      if (b.decision === 'rejected') {
        await c.query("INSERT INTO sp.portal_messages (contact_id, project_id, direction, body) VALUES ($1,$2,'from_contact',$3)", [me, id, `ملاحظة على القياسات: ${b.note}`]);
      }
      return { decision: b.decision };
    });
  }

  private async ownSentVersion(c: PoolClient, contactId: string, versionId: string) {
    const v = (await c.query(
      `SELECT v.*, q.project_id, q.number, q.valid_until FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id JOIN sp.projects p ON p.id = q.project_id
       WHERE v.id = $1 AND p.client_contact_id = $2`, [versionId, contactId])).rows[0];
    if (!v || !['sent', 'accepted', 'rejected'].includes(v.status)) throw new NotFoundException({ error: 'quotation_not_found' });
    return v;
  }

  @Get('quotation-versions/:id')
  @AllowPortal()
  quotation(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.customer(ctx);
    return this.db.tx(ctx, async (c) => {
      const v = await this.ownSentVersion(c, me, id);
      const lines = (await c.query('SELECT group_label, kind, description, quantity, unit, unit_price, discount_pct, vat_rate, net FROM sp.quotation_lines WHERE version_id = $1 ORDER BY sort', [id])).rows;
      const { cost: _c, margin_pct: _m, cost_complete: _cc, ...version } = v;   // the client never sees costs
      return { version, lines };
    });
  }

  @Post('quotation-versions/:id/accept')
  @HttpCode(200)
  @AllowPortal()
  @ApiOperation({ summary: 'The client accepts a quotation sent to them: recorded with their name; the project budget and stage follow.' })
  @ApiBody({ schema: jsonSchema(NoteBody) })
  accept(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.customer(ctx);
    const b = parse(NoteBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      const v = await this.ownSentVersion(c, me, id);
      if (v.status !== 'sent') throw new ConflictException({ error: 'invalid_quotation_status', status: v.status });
      if (v.valid_until && (await c.query('SELECT $1::date < sp.today() AS past', [v.valid_until])).rows[0].past) throw new ConflictException({ error: 'quotation_expired' });
      await c.query("UPDATE sp.quotation_versions SET status = 'accepted', decision_note = $2 WHERE id = $1", [id, `قبول العميل عبر البوابة${b.note ? `: ${b.note}` : ''}`]);
      await c.query("INSERT INTO sp.customer_approvals (project_id, contact_id, subject, ref_id, decision, note) VALUES ($1,$2,'quotation',$3,'approved',$4)", [v.project_id, me, id, b.note ?? null]);
      await c.query('UPDATE sp.projects SET budget = $2 WHERE id = $1', [v.project_id, v.total]);
      await advanceStage(c, v.project_id, 'client_approval', `قبول عرض السعر ${v.number} (الإصدار ${v.version}) من العميل عبر البوابة`);
      return { status: 'accepted' };
    });
  }

  @Post('quotation-versions/:id/reject')
  @HttpCode(200)
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(Reason) })
  reject(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.customer(ctx);
    const b = parse(Reason, raw);
    return this.db.tx(ctx, async (c) => {
      const v = await this.ownSentVersion(c, me, id);
      if (v.status !== 'sent') throw new ConflictException({ error: 'invalid_quotation_status', status: v.status });
      await c.query("UPDATE sp.quotation_versions SET status = 'rejected', decision_note = $2 WHERE id = $1", [id, `رفض العميل عبر البوابة: ${b.note}`]);
      await c.query("INSERT INTO sp.customer_approvals (project_id, contact_id, subject, ref_id, decision, note) VALUES ($1,$2,'quotation',$3,'rejected',$4)", [v.project_id, me, id, b.note]);
      return { status: 'rejected' };
    });
  }

  @Get('invoices/:id')
  @AllowPortal()
  invoice(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.customer(ctx);
    return this.db.tx(ctx, async (c) => {
      const i = (await c.query(
        `SELECT i.* FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id WHERE i.id = $1 AND p.client_contact_id = $2 AND i.status = 'issued'`, [id, me])).rows[0];
      if (!i) throw new NotFoundException({ error: 'invoice_not_found' });
      const lines = (await c.query('SELECT description, quantity, unit, unit_price, discount_pct, vat_rate, net FROM sp.invoice_lines WHERE invoice_id = $1 ORDER BY sort', [id])).rows;
      const paid = (await c.query("SELECT coalesce(sum(amount), 0) v FROM sp.receipts WHERE invoice_id = $1 AND status = 'posted'", [id])).rows[0].v;
      const credited = (await c.query('SELECT sp.invoice_credited($1) v', [id])).rows[0].v;
      const { created_by: _a, issued_by: _b, ...invoice } = i;
      return { invoice, lines, paid, balance: i.kind === 'invoice' ? (Number(i.total) - Number(credited) - Number(paid)).toFixed(2) : null };
    });
  }

  @Get('handovers/:id')
  @AllowPortal()
  handover(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.customer(ctx);
    return this.db.tx(ctx, async (c) => {
      const h = (await c.query(
        `SELECT h.number, h.summary, h.remarks, h.client_name, h.signed_at, h.signature_png, p.name AS project_name, p.code AS project_code
         FROM sp.handovers h JOIN sp.projects p ON p.id = h.project_id WHERE h.id = $1 AND p.client_contact_id = $2 AND h.status = 'signed'`, [id, me])).rows[0];
      if (!h) throw new NotFoundException({ error: 'handover_not_found' });
      const { signature_png, ...rest } = h;
      return { ...rest, signature: `data:image/png;base64,${Buffer.from(signature_png).toString('base64')}` };
    });
  }

  @Post('projects/:id/maintenance')
  @AllowPortal()
  @ApiOperation({ summary: 'The client reports a problem. Whether it is under warranty is decided from the warranty dates.' })
  @ApiBody({ schema: jsonSchema(MaintenanceBody) })
  report(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.customer(ctx);
    const b = parse(MaintenanceBody, raw);
    return this.db.tx(ctx, async (c) => { await this.ownProject(c, me, id); return ServiceController.createRequest(c, id, { ...b, itemId: null }, 'portal'); });
  }

  private async ownRequest(c: PoolClient, contactId: string, id: string) {
    const r = (await c.query('SELECT r.* FROM sp.maintenance_requests r JOIN sp.projects p ON p.id = r.project_id WHERE r.id = $1 AND p.client_contact_id = $2', [id, contactId])).rows[0];
    if (!r) throw new NotFoundException({ error: 'request_not_found' });
    return r;
  }

  @Post('maintenance/:id/photos')
  @AllowPortal()
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp')
  photo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Query('filename') filename?: string) {
    const me = this.customer(ctx);
    if (!String(req.headers['content-type']).startsWith('image/')) throw new BadRequestException({ error: 'unsupported_image_type' });
    return this.db.tx(ctx, async (c) => {
      const r = await this.ownRequest(c, me, id);
      if (!['open', 'scheduled'].includes(r.status)) throw new ConflictException({ error: 'request_closed' });
      return storeFile(c, req.body, req.headers['content-type'], { entity: 'maintenance_request', entityId: id, projectId: r.project_id, category: 'photo', filename, visibleToPortal: true, via: 'portal' });
    });
  }

  @Post('maintenance/:id/rate')
  @HttpCode(200)
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(RateBody) })
  rate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.customer(ctx);
    const b = parse(RateBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = await this.ownRequest(c, me, id);
      if (!['resolved', 'closed'].includes(r.status)) throw new ConflictException({ error: 'not_resolved_yet' });
      if (r.rating != null) throw new ConflictException({ error: 'already_rated' });
      await c.query('UPDATE sp.maintenance_requests SET rating = $2, rating_comment = $3, rated_at = now() WHERE id = $1', [id, b.rating, b.comment ?? null]);
      return { status: 'ok' };
    });
  }

  // =============================== both ===============================
  @Get('messages')
  @AllowPortal()
  messages(@Ctx() ctx: RequestContext) {
    if (ctx.kind === 'staff' || !ctx.contactId) throw new ForbiddenException({ error: 'portal_only' });
    return this.db.tx(ctx, async (c) => {
      const rows = (await c.query(
        `SELECT m.id, m.direction, m.body, m.created_at, m.read_at, p.name AS project_name FROM sp.portal_messages m LEFT JOIN sp.projects p ON p.id = m.project_id
         WHERE m.contact_id = $1 ORDER BY m.created_at`, [ctx.contactId])).rows;
      await c.query("UPDATE sp.portal_messages SET read_at = now() WHERE contact_id = $1 AND direction = 'to_contact' AND read_at IS NULL", [ctx.contactId]);
      return rows;
    });
  }

  @Post('messages')
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(MessageBody) })
  send(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    if (ctx.kind === 'staff' || !ctx.contactId) throw new ForbiddenException({ error: 'portal_only' });
    const b = parse(MessageBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (b.projectId && ctx.kind === 'customer') await this.ownProject(c, ctx.contactId!, b.projectId);
      if (b.projectId && ctx.kind === 'supplier') throw new BadRequestException({ error: 'invalid_project' });
      return (await c.query("INSERT INTO sp.portal_messages (contact_id, project_id, direction, body) VALUES ($1,$2,'from_contact',$3) RETURNING id, created_at",
        [ctx.contactId, b.projectId ?? null, b.body])).rows[0];
    });
  }

  @Get('files/:id')
  @AllowPortal()
  async file(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    if (ctx.kind === 'staff' || !ctx.contactId) throw new ForbiddenException({ error: 'portal_only' });
    const row = await this.db.tx(ctx, (c) => sendFile(c, id, res, async (f) => {
      if (!f.visible_to_portal && f.uploaded_via !== 'portal') return false;
      if (ctx.kind === 'customer') return !!f.project_id && (await c.query('SELECT 1 FROM sp.projects WHERE id = $1 AND client_contact_id = $2', [f.project_id, ctx.contactId])).rowCount === 1;
      if (f.entity === 'supplier_invoice') return (await c.query('SELECT 1 FROM sp.supplier_invoices WHERE id = $1 AND supplier_contact_id = $2', [f.entity_id, ctx.contactId])).rowCount === 1;
      if (f.entity === 'purchase_order') return (await c.query('SELECT 1 FROM sp.purchase_orders WHERE id = $1 AND supplier_contact_id = $2', [f.entity_id, ctx.contactId])).rowCount === 1;
      return false;
    }));
    writeFile(res, row);
  }

  // =============================== suppliers ===============================
  @Get('supplier')
  @AllowPortal()
  @ApiOperation({ summary: 'Supplier home: open requests for quotation, purchase orders, invoices and performance.' })
  supplierHome(@Ctx() ctx: RequestContext) {
    const me = this.supplier(ctx);
    return this.db.tx(ctx, async (c) => {
      const rfqs = (await c.query(
        `SELECT r.id, r.number, r.title, r.status, to_char(r.due_date, 'YYYY-MM-DD') AS due_date, s.status AS my_status, (r.awarded_contact_id = $1) AS awarded
         FROM sp.rfq_suppliers s JOIN sp.rfqs r ON r.id = s.rfq_id WHERE s.contact_id = $1 AND r.status IN ('sent','closed') ORDER BY r.sent_at DESC LIMIT 100`, [me])).rows;
      const orders = (await c.query(
        `SELECT po.id, po.number, po.status, po.total, to_char(po.expected_date, 'YYYY-MM-DD') AS expected_date, po.sent_at,
                (SELECT max(a.created_at) FROM sp.po_acknowledgements a WHERE a.po_id = po.id) AS acknowledged_at
         FROM sp.purchase_orders po WHERE po.supplier_contact_id = $1 AND po.status IN ('sent','partially_received','received','closed') ORDER BY po.sent_at DESC LIMIT 100`, [me])).rows;
      const invoices = (await c.query(
        `SELECT si.id, si.supplier_ref, si.status, si.total, to_char(si.invoice_date, 'YYYY-MM-DD') AS invoice_date, po.number AS po_number,
                coalesce((SELECT sum(amount) FROM sp.supplier_payments p WHERE p.supplier_invoice_id = si.id AND p.status = 'paid'), 0) AS paid
         FROM sp.supplier_invoices si LEFT JOIN sp.purchase_orders po ON po.id = si.po_id WHERE si.supplier_contact_id = $1 ORDER BY si.invoice_date DESC LIMIT 100`, [me])).rows;
      return { rfqs, orders, invoices, performance: await supplierPerformance(c, me) };
    });
  }

  @Patch('supplier/profile')
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(ProfileBody) })
  profile(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const me = this.supplier(ctx);
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(ProfileBody, raw);
    const map: Record<string, string> = { phone: 'phone', email: 'email', companyName: 'company_name', address: 'address', city: 'city', vatNumber: 'vat_number' };
    return this.db.tx(ctx, async (c) => {
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.contacts SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [me, ...keys.map((k) => (b as any)[k] ?? null)]);
      return (await c.query('SELECT name, company_name, phone, email, vat_number, city, address FROM sp.contacts WHERE id = $1', [me])).rows[0];
    });
  }

  private async ownRfq(c: PoolClient, me: string, id: string) {
    const r = (await c.query(
      `SELECT r.*, to_char(r.due_date, 'YYYY-MM-DD') AS due_date, s.status AS my_status FROM sp.rfqs r JOIN sp.rfq_suppliers s ON s.rfq_id = r.id AND s.contact_id = $2
       WHERE r.id = $1 AND r.status IN ('sent','closed')`, [id, me])).rows[0];
    if (!r) throw new NotFoundException({ error: 'rfq_not_found' });
    return r;
  }

  @Get('rfqs/:id')
  @AllowPortal()
  rfq(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.supplier(ctx);
    return this.db.tx(ctx, async (c) => {
      const r = await this.ownRfq(c, me, id);
      const lines = (await c.query('SELECT id, description, quantity, unit FROM sp.rfq_lines WHERE rfq_id = $1 ORDER BY sort', [id])).rows;
      const quotes = (await c.query('SELECT line_id, unit_price, lead_time_days, note, submitted_at FROM sp.rfq_quotes WHERE rfq_id = $1 AND contact_id = $2', [id, me])).rows;
      // Other suppliers' prices are never shown.
      return { rfq: { id: r.id, number: r.number, title: r.title, status: r.status, due_date: r.due_date, notes: r.notes, my_status: r.my_status, awarded: r.awarded_contact_id === me }, lines, quotes };
    });
  }

  @Post('rfqs/:id/quote')
  @HttpCode(200)
  @AllowPortal()
  @ApiOperation({ summary: 'Submit (or revise while the request is open) prices for the requested lines, or decline.' })
  @ApiBody({ schema: jsonSchema(QuoteBody) })
  quote(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.supplier(ctx);
    const b = parse(QuoteBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = await this.ownRfq(c, me, id);
      if (r.status !== 'sent') throw new ConflictException({ error: 'rfq_closed' });
      if (b.decline) {
        await c.query('DELETE FROM sp.rfq_quotes WHERE rfq_id = $1 AND contact_id = $2', [id, me]);
        await c.query("UPDATE sp.rfq_suppliers SET status = 'declined', responded_at = now(), note = $3 WHERE rfq_id = $1 AND contact_id = $2", [id, me, b.note ?? null]);
        return { status: 'declined' };
      }
      if (!b.lines.length) throw new BadRequestException({ error: 'no_prices' });
      for (const l of b.lines) {
        await c.query(
          `INSERT INTO sp.rfq_quotes (rfq_id, contact_id, line_id, unit_price, lead_time_days, note) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, rfq_id, contact_id, line_id) DO UPDATE SET unit_price = EXCLUDED.unit_price, lead_time_days = EXCLUDED.lead_time_days, note = EXCLUDED.note`,
          [id, me, l.lineId, l.unitPrice, l.leadTimeDays ?? null, l.note ?? null]);
      }
      await c.query("UPDATE sp.rfq_suppliers SET status = 'responded', responded_at = now(), note = $3 WHERE rfq_id = $1 AND contact_id = $2", [id, me, b.note ?? null]);
      return { status: 'responded' };
    });
  }

  private async ownPo(c: PoolClient, me: string, id: string) {
    const po = (await c.query("SELECT *, to_char(expected_date, 'YYYY-MM-DD') AS expected_date FROM sp.purchase_orders WHERE id = $1 AND supplier_contact_id = $2 AND status IN ('sent','partially_received','received','closed')", [id, me])).rows[0];
    if (!po) throw new NotFoundException({ error: 'purchase_order_not_found' });
    return po;
  }

  @Get('purchase-orders/:id')
  @AllowPortal()
  po(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const me = this.supplier(ctx);
    return this.db.tx(ctx, async (c) => {
      const po = await this.ownPo(c, me, id);
      const lines = (await c.query('SELECT l.description, l.quantity, l.unit, l.unit_cost, l.vat_rate, l.net, l.received_qty, i.supplier_sku FROM sp.purchase_order_lines l JOIN sp.items i ON i.id = l.item_id WHERE l.po_id = $1 ORDER BY l.sort', [id])).rows;
      const warehouse = (await c.query('SELECT name, address FROM sp.warehouses WHERE id = $1', [po.warehouse_id])).rows[0];
      const acks = (await c.query("SELECT to_char(confirmed_date, 'YYYY-MM-DD') AS confirmed_date, note, created_at FROM sp.po_acknowledgements WHERE po_id = $1 ORDER BY created_at", [id])).rows;
      const receipts = (await c.query('SELECT number, created_at FROM sp.stock_documents WHERE po_id = $1 ORDER BY created_at', [id])).rows;
      return { po: { id: po.id, number: po.number, status: po.status, subtotal: po.subtotal, vat: po.vat, total: po.total, expected_date: po.expected_date, notes: po.notes },
        lines, warehouse, acknowledgements: acks, receipts };
    });
  }

  @Post('purchase-orders/:id/acknowledge')
  @HttpCode(200)
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(AckBody) })
  acknowledge(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const me = this.supplier(ctx);
    const b = parse(AckBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      await this.ownPo(c, me, id);
      await c.query('INSERT INTO sp.po_acknowledgements (po_id, contact_id, confirmed_date, note) VALUES ($1,$2,$3,$4)', [id, me, b.confirmedDate ?? null, b.note ?? null]);
      return { status: 'ok' };
    });
  }

  @Post('supplier-invoices')
  @AllowPortal()
  @ApiOperation({ summary: 'The supplier submits an invoice (awaits approval by the company; nothing is paid automatically).' })
  @ApiBody({ schema: jsonSchema(SupplierInvoiceBody) })
  submitInvoice(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const me = this.supplier(ctx);
    const b = parse(SupplierInvoiceBody, raw);
    return this.db.tx(ctx, async (c) => {
      let project: string | null = null, received: string | null = null, variance: string | null = null;
      if (b.poId) {
        const po = await this.ownPo(c, me, b.poId);
        project = po.project_id;
        const v = (await c.query(
          `SELECT coalesce(sum(round(received_qty * unit_cost, 2)), 0) - coalesce((SELECT sum(subtotal) FROM sp.supplier_invoices WHERE po_id = $1 AND status <> 'rejected'), 0) AS open_value
           FROM sp.purchase_order_lines WHERE po_id = $1`, [b.poId])).rows[0];
        received = Number(v.open_value).toFixed(2);
        variance = (Number(b.subtotal) - Number(received)).toFixed(2);
      }
      try {
        await c.query('SAVEPOINT s');
        return (await c.query(
          `INSERT INTO sp.supplier_invoices (supplier_contact_id, supplier_ref, po_id, project_id, invoice_date, subtotal, vat, received_value, variance, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, status, total, received_value, variance`,
          [me, b.supplierRef, b.poId ?? null, project, b.invoiceDate, b.subtotal, b.vat, received, variance, `مرفوعة من بوابة المورد${b.notes ? ` — ${b.notes}` : ''}`])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') { await c.query('ROLLBACK TO SAVEPOINT s'); throw new ConflictException({ error: 'supplier_invoice_duplicate' }); }
        throw e;
      }
    });
  }

  @Post('supplier-invoices/:id/file')
  @AllowPortal()
  @ApiConsumes('application/pdf', 'image/jpeg', 'image/png')
  invoiceFile(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Query('filename') filename?: string) {
    const me = this.supplier(ctx);
    return this.db.tx(ctx, async (c) => {
      const si = (await c.query('SELECT id, project_id, status FROM sp.supplier_invoices WHERE id = $1 AND supplier_contact_id = $2', [id, me])).rows[0];
      if (!si) throw new NotFoundException({ error: 'supplier_invoice_not_found' });
      if (si.status !== 'draft') throw new ConflictException({ error: 'invalid_supplier_invoice_status', status: si.status });
      return storeFile(c, req.body, req.headers['content-type'], { entity: 'supplier_invoice', entityId: id, projectId: si.project_id, category: 'invoice', filename, via: 'portal' });
    });
  }
}
