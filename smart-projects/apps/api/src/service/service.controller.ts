import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequireFeature, RequirePermission } from '../auth/context';
import { hashPassword } from '../common/crypto';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { executionSettings } from '../execution/execution.util';
import { requireProject } from '../projects/access';
import { sendFile, storeFile, supplierPerformance, writeFile } from './files';

const MaintenanceBody = z.object({
  title: z.string().trim().min(3).max(200), description: z.string().trim().max(4000).optional().nullable(),
  category: z.enum(['motor', 'track', 'fabric', 'installation', 'cleaning', 'other']).default('other'), priority: z.enum(['low', 'normal', 'urgent']).default('normal'),
  itemId: z.uuid().optional().nullable(),
});
const ScheduleBody = z.object({ teamId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }) });
const ResolveBody = z.object({ resolution: z.string().trim().min(3).max(2000), itemId: z.uuid().optional().nullable() });
const Reason = z.object({ note: z.string().trim().min(3).max(1000) });
const MessageBody = z.object({ body: z.string().trim().min(1).max(4000), projectId: z.uuid().optional().nullable() });
const PortalAccessBody = z.object({ email: z.email(), fullName: z.string().trim().min(2).max(120), initialPassword: z.string().min(10).max(200).optional() });
const qty = z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) > 0, 'positive');
const RfqBody = z.object({
  title: z.string().trim().min(1).max(200), projectId: z.uuid().optional().nullable(), dueDate: z.iso.date().optional().nullable(), notes: z.string().max(2000).optional().nullable(),
  lines: z.array(z.object({ itemId: z.uuid(), quantity: qty })).min(1).max(200), supplierIds: z.array(z.uuid()).min(1).max(30),
});
const AwardBody = z.object({ contactId: z.uuid(), warehouseId: z.uuid() });
const FilePatch = z.object({ title: z.string().trim().min(1).max(200).optional(), category: z.enum(['contract', 'design', 'photo', 'invoice', 'quotation', 'drawing', 'warranty', 'other']).optional(), visibleToPortal: z.boolean().optional() });

@ApiTags('service')
@Controller()
export class ServiceController {
  constructor(private readonly db: Db) {}

  // ---------- warranty & maintenance ----------
  private async loadRequest(c: PoolClient, id: string, perm = 'warranty.view') {
    const r = (await c.query('SELECT * FROM sp.maintenance_requests WHERE id = $1', [id])).rows[0];
    if (!r) throw new NotFoundException({ error: 'request_not_found' });
    await requireProject(c, r.project_id, perm);
    return r;
  }

  static async createRequest(c: PoolClient, projectId: string, b: z.infer<typeof MaintenanceBody>, source: 'portal' | 'staff') {
    const w = (await c.query('SELECT ends_on >= sp.today() AND starts_on <= sp.today() AS active FROM sp.warranties WHERE project_id = $1', [projectId])).rows[0];
    const number = (await c.query("SELECT sp.next_number('maintenance', 'MR') n")).rows[0].n;
    return (await c.query(
      `INSERT INTO sp.maintenance_requests (number, project_id, title, description, category, priority, source, under_warranty, item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, number, under_warranty`,
      [number, projectId, b.title, b.description ?? null, b.category, b.priority, source, !!w?.active, b.itemId ?? null])).rows[0];
  }

  @Get('maintenance')
  @RequireAnyScope('warranty.view')
  @ApiOperation({ summary: 'Maintenance requests on visible projects (open ones first).' })
  list(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT r.id, r.number, r.title, r.category, r.priority, r.status, r.source, r.under_warranty, r.rating, r.created_at, p.id AS project_id, p.code AS project_code,
              p.name AS project_name, ct.name AS client_name, j.starts_at AS visit_at
       FROM sp.maintenance_requests r JOIN sp.projects p ON p.id = r.project_id LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id
       LEFT JOIN sp.installation_jobs j ON j.id = r.job_id
       WHERE r.project_id IN (SELECT sp.visible_projects('warranty.view')) AND ($1::text IS NULL OR r.status = $1)
       ORDER BY (r.status IN ('open','scheduled')) DESC, (r.priority = 'urgent') DESC, r.created_at DESC LIMIT 500`, [status || null])).rows);
  }

  @Get('maintenance/stats')
  @RequireAnyScope('warranty.view')
  @ApiOperation({ summary: 'Failure statistics: by category, product and supplier; average client rating.' })
  stats(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const where = "r.project_id IN (SELECT sp.visible_projects('warranty.view'))";
      const byCategory = (await c.query(`SELECT r.category, count(*)::int n FROM sp.maintenance_requests r WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`)).rows;
      const byItem = (await c.query(
        `SELECT i.sku, i.name_ar, s.name AS supplier_name, count(*)::int n FROM sp.maintenance_requests r JOIN sp.items i ON i.id = r.item_id
         LEFT JOIN sp.contacts s ON s.id = i.supplier_contact_id WHERE ${where} GROUP BY i.sku, i.name_ar, s.name ORDER BY n DESC LIMIT 20`)).rows;
      const totals = (await c.query(
        `SELECT count(*)::int total, count(*) FILTER (WHERE status IN ('open','scheduled'))::int open, count(*) FILTER (WHERE under_warranty)::int under_warranty,
                round(avg(rating), 2) AS avg_rating, count(rating)::int rated,
                round(avg(extract(epoch FROM resolved_at - created_at) / 86400) FILTER (WHERE resolved_at IS NOT NULL), 1) AS avg_days_to_resolve
         FROM sp.maintenance_requests r WHERE ${where}`)).rows[0];
      return { totals, byCategory, byItem };
    });
  }

  @Get('projects/:id/service')
  @RequireAnyScope('warranty.view')
  projectService(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'warranty.view');
      const warranty = (await c.query("SELECT *, to_char(starts_on, 'YYYY-MM-DD') starts_on, to_char(ends_on, 'YYYY-MM-DD') ends_on, ends_on >= sp.today() AS active FROM sp.warranties WHERE project_id = $1", [projectId])).rows[0] ?? null;
      const requests = (await c.query('SELECT id, number, title, status, priority, under_warranty, rating, created_at FROM sp.maintenance_requests WHERE project_id = $1 ORDER BY created_at DESC', [projectId])).rows;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, projectId])).rows[0].ok as boolean;
      return { warranty, requests, rights: { create: await can('warranty.create'), edit: await can('warranty.edit') } };
    });
  }

  @Post('projects/:id/maintenance')
  @RequireAnyScope('warranty.create')
  @ApiBody({ schema: jsonSchema(MaintenanceBody) })
  create(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(MaintenanceBody, raw);
    return this.db.tx(ctx, async (c) => { await requireProject(c, projectId, 'warranty.create'); return ServiceController.createRequest(c, projectId, b, 'staff'); });
  }

  @Get('maintenance/:id')
  @RequireAnyScope('warranty.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id);
      const project = (await c.query('SELECT p.id, p.code, p.name, p.site_address, ct.id AS client_id, ct.name AS client_name, ct.phone AS client_phone FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1', [r.project_id])).rows[0];
      const warranty = (await c.query("SELECT to_char(starts_on, 'YYYY-MM-DD') starts_on, to_char(ends_on, 'YYYY-MM-DD') ends_on, terms FROM sp.warranties WHERE project_id = $1", [r.project_id])).rows[0] ?? null;
      const files = (await c.query("SELECT id, title, filename, content_type, uploaded_via, created_at FROM sp.files WHERE entity = 'maintenance_request' AND entity_id = $1 ORDER BY created_at", [id])).rows;
      const job = r.job_id ? (await c.query('SELECT j.id, j.number, j.status, j.starts_at, j.ends_at, t.name AS team_name FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id WHERE j.id = $1', [r.job_id])).rows[0] : null;
      const invoice = r.invoice_id ? (await c.query('SELECT id, number, status, total FROM sp.invoices WHERE id = $1', [r.invoice_id])).rows[0] : null;
      const item = r.item_id ? (await c.query('SELECT id, sku, name_ar FROM sp.items WHERE id = $1', [r.item_id])).rows[0] : null;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, r.project_id])).rows[0].ok as boolean;
      return { request: r, project, warranty, files, job, invoice, item,
        rights: { edit: await can('warranty.edit'), schedule: await can('execution.create'), invoice: await can('finance.create') } };
    });
  }

  @Post('maintenance/:id/schedule')
  @HttpCode(200)
  @RequireAnyScope('warranty.edit')
  @ApiOperation({ summary: 'Book a team visit for the request (an installation job with the maintenance checklist).' })
  @ApiBody({ schema: jsonSchema(ScheduleBody) })
  schedule(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(ScheduleBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id, 'warranty.edit');
      await requireProject(c, r.project_id, 'execution.create');
      if (!['open'].includes(r.status)) throw new ConflictException({ error: 'invalid_request_status', status: r.status });
      const number = (await c.query("SELECT sp.next_number('installation_job', 'INS') n")).rows[0].n;
      let job;
      try {
        await c.query('SAVEPOINT j');
        job = (await c.query(`INSERT INTO sp.installation_jobs (number, project_id, team_id, starts_at, ends_at, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, number`,
          [number, r.project_id, b.teamId, b.startsAt, b.endsAt, `زيارة صيانة ${r.number}: ${r.title}`])).rows[0];
      } catch (e: any) {
        const m = /team is already booked at that time \((.+)\)/.exec(e?.message ?? '');
        if (m) { await c.query('ROLLBACK TO SAVEPOINT j'); throw new ConflictException({ error: 'team_already_booked', job: m[1] }); }
        throw e;
      }
      const s = await executionSettings(c);
      let n = 0;
      for (const k of s.maintenanceChecklist) await c.query('INSERT INTO sp.installation_checklist (job_id, sort, label, required) VALUES ($1,$2,$3,$4)', [job.id, n++, k.label, k.required]);
      await c.query("UPDATE sp.maintenance_requests SET status = 'scheduled', job_id = $2 WHERE id = $1", [id, job.id]);
      return job;
    });
  }

  @Post('maintenance/:id/resolve')
  @HttpCode(200)
  @RequireAnyScope('warranty.edit')
  @ApiBody({ schema: jsonSchema(ResolveBody) })
  resolve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(ResolveBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id, 'warranty.edit');
      if (!['open', 'scheduled'].includes(r.status)) throw new ConflictException({ error: 'invalid_request_status', status: r.status });
      await c.query("UPDATE sp.maintenance_requests SET status = 'resolved', resolution = $2, item_id = coalesce($3, item_id) WHERE id = $1", [id, b.resolution, b.itemId ?? null]);
      return { status: 'resolved' };
    });
  }

  private async simpleMove(ctx: RequestContext, id: string, from: string[], to: string, note?: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id, 'warranty.edit');
      if (!from.includes(r.status)) throw new ConflictException({ error: 'invalid_request_status', status: r.status });
      await c.query('UPDATE sp.maintenance_requests SET status = $2, resolution = coalesce($3, resolution) WHERE id = $1', [id, to, note ?? null]);
      return { status: to };
    });
  }
  @Post('maintenance/:id/close') @HttpCode(200) @RequireAnyScope('warranty.edit')
  close(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.simpleMove(ctx, id, ['resolved'], 'closed'); }
  @Post('maintenance/:id/reopen') @HttpCode(200) @RequireAnyScope('warranty.edit') @ApiBody({ schema: jsonSchema(Reason) })
  reopen(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) { return this.simpleMove(ctx, id, ['resolved'], 'open', `أعيد فتحه: ${parse(Reason, raw).note}`); }
  @Post('maintenance/:id/cancel') @HttpCode(200) @RequireAnyScope('warranty.edit') @ApiBody({ schema: jsonSchema(Reason) })
  cancel(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) { return this.simpleMove(ctx, id, ['open', 'scheduled'], 'cancelled', parse(Reason, raw).note); }

  @Post('maintenance/:id/invoice')
  @HttpCode(200)
  @RequireAnyScope('finance.create')
  @ApiOperation({ summary: 'Out of warranty: start a draft invoice for the service, linked to the request.' })
  invoice(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id);
      await requireProject(c, r.project_id, 'finance.create');
      if (r.under_warranty) throw new ConflictException({ error: 'under_warranty' });
      if (r.invoice_id) return { id: r.invoice_id };
      const inv = (await c.query("INSERT INTO sp.invoices (project_id, title, due_date, supply_date) VALUES ($1,$2, sp.today() + 15, sp.today()) RETURNING id",
        [r.project_id, `صيانة — ${r.number}: ${r.title}`])).rows[0];
      await c.query("INSERT INTO sp.invoice_lines (invoice_id, description, quantity, unit, unit_price, vat_rate) VALUES ($1,$2,1,'each',0,15)", [inv.id, `زيارة صيانة ${r.number}`]);
      await c.query('UPDATE sp.maintenance_requests SET invoice_id = $2 WHERE id = $1', [id, inv.id]);
      return { id: inv.id };
    });
  }

  @Post('maintenance/:id/files')
  @RequireAnyScope('warranty.edit')
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
  upload(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Query('filename') filename?: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await this.loadRequest(c, id, 'warranty.edit');
      return storeFile(c, req.body, req.headers['content-type'], { entity: 'maintenance_request', entityId: id, projectId: r.project_id, category: 'photo', filename, visibleToPortal: true });
    });
  }

  // ---------- project documents ----------
  @Get('projects/:id/files')
  @RequireAnyScope('documents.view')
  projectFiles(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'documents.view');
      return (await c.query(
        `SELECT f.id, f.entity, f.entity_id, f.category, f.title, f.filename, f.content_type, f.size_bytes, f.visible_to_portal, f.uploaded_via, f.document_key, f.version,
                f.created_at, u.full_name AS uploaded_by_name,
                f.version = max(f.version) OVER (PARTITION BY f.document_key) AS latest
         FROM sp.files f LEFT JOIN sp.users u ON u.id = f.uploaded_by WHERE f.project_id = $1 ORDER BY f.created_at DESC`, [projectId])).rows;
    });
  }

  @Post('projects/:id/files')
  @RequireAnyScope('documents.create')
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
  @ApiOperation({ summary: 'Upload a project document (raw PDF or image body). Query: title, category, filename, visibleToPortal=true, replaces=<file id> for a new version.' })
  uploadProjectFile(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Req() req: Request, @Query() q: Record<string, string>) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'documents.create');
      let documentKey: string | undefined, version: number | undefined;
      if (q.replaces) {
        const prev = (await c.query('SELECT document_key FROM sp.files WHERE id = $1 AND project_id = $2', [q.replaces, projectId])).rows[0];
        if (!prev) throw new BadRequestException({ error: 'file_not_found' });
        documentKey = prev.document_key;
        version = (await c.query('SELECT max(version) + 1 v FROM sp.files WHERE document_key = $1', [documentKey])).rows[0].v;
      }
      const cat = FilePatch.shape.category.safeParse(q.category).success ? q.category : 'other';
      return storeFile(c, req.body, req.headers['content-type'], { entity: 'project', entityId: projectId, projectId, title: q.title, category: cat,
        filename: q.filename, visibleToPortal: q.visibleToPortal === 'true', documentKey, version });
    });
  }

  @Patch('files/:id')
  @RequireAnyScope('documents.edit')
  @ApiBody({ schema: jsonSchema(FilePatch) })
  patchFile(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(FilePatch, raw);
    return this.db.tx(ctx, async (c) => {
      const f = (await c.query('SELECT project_id FROM sp.files WHERE id = $1', [id])).rows[0];
      if (!f?.project_id) throw new NotFoundException({ error: 'not_found' });
      await requireProject(c, f.project_id, 'documents.edit');
      await c.query('UPDATE sp.files SET title = coalesce($2, title), category = coalesce($3, category), visible_to_portal = coalesce($4, visible_to_portal) WHERE id = $1',
        [id, b.title ?? null, b.category ?? null, b.visibleToPortal ?? null]);
      return { status: 'ok' };
    });
  }

  @Delete('files/:id')
  @HttpCode(200)
  @RequireAnyScope('documents.delete')
  deleteFile(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const f = (await c.query('SELECT project_id FROM sp.files WHERE id = $1', [id])).rows[0];
      if (!f?.project_id) throw new NotFoundException({ error: 'not_found' });
      await requireProject(c, f.project_id, 'documents.delete');
      await c.query('DELETE FROM sp.files WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Get('files/:id')
  @RequireAnyScope('documents.view', 'warranty.view', 'finance.view', 'purchase_orders.view')
  async download(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const row = await this.db.tx(ctx, (c) => sendFile(c, id, res, async (f) => {
      if (f.project_id) return (await c.query("SELECT sp.can_project('documents.view', $1) OR sp.can_project('warranty.view', $1) OR sp.can_project('finance.view', $1) ok", [f.project_id])).rows[0].ok;
      return (await c.query("SELECT sp.has_permission($1, 'finance.view') OR sp.has_permission($1, 'purchase_orders.view') ok", [ctx.userId])).rows[0].ok;
    }));
    writeFile(res, row);
  }

  // ---------- messages ----------
  @Get('messages')
  @RequireAnyScope('contacts.view')
  @ApiOperation({ summary: 'Conversations with clients and suppliers, with the number of unread messages from them.' })
  threads(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT ct.id AS contact_id, ct.name, ct.kind, max(m.created_at) AS last_at,
              count(*) FILTER (WHERE m.direction = 'from_contact' AND m.read_at IS NULL)::int AS unread,
              (array_agg(m.body ORDER BY m.created_at DESC))[1] AS last_body
       FROM sp.portal_messages m JOIN sp.contacts ct ON ct.id = m.contact_id GROUP BY ct.id ORDER BY last_at DESC LIMIT 200`)).rows);
  }

  @Get('contacts/:id/messages')
  @RequireAnyScope('contacts.view')
  thread(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) contactId: string) {
    return this.db.tx(ctx, async (c) => {
      const rows = (await c.query(
        `SELECT m.id, m.direction, m.body, m.created_at, m.read_at, m.project_id, p.name AS project_name, u.full_name AS sent_by_name
         FROM sp.portal_messages m LEFT JOIN sp.projects p ON p.id = m.project_id LEFT JOIN sp.users u ON u.id = m.sent_by
         WHERE m.contact_id = $1 ORDER BY m.created_at`, [contactId])).rows;
      await c.query("UPDATE sp.portal_messages SET read_at = now() WHERE contact_id = $1 AND direction = 'from_contact' AND read_at IS NULL", [contactId]);
      return rows;
    });
  }

  @Post('contacts/:id/messages')
  @RequireAnyScope('contacts.edit')
  @ApiBody({ schema: jsonSchema(MessageBody) })
  reply(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) contactId: string, @Body() raw: unknown) {
    const b = parse(MessageBody, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      "INSERT INTO sp.portal_messages (contact_id, project_id, direction, body) VALUES ($1,$2,'to_contact',$3) RETURNING id, created_at", [contactId, b.projectId ?? null, b.body])).rows[0]);
  }

  // ---------- portal access ----------
  @Get('contacts/:id/portal-access')
  @RequirePermission('users.view')
  portalUsers(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) contactId: string) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT m.id AS membership_id, u.email, u.full_name, m.is_active, m.kind, m.created_at,
              (SELECT max(a.occurred_at) FROM sp.audit_log a WHERE a.action = 'login' AND a.actor_user_id = u.id) AS last_login
       FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE m.contact_id = $1 ORDER BY m.created_at`, [contactId])).rows);
  }

  @Post('contacts/:id/portal-access')
  @RequirePermission('users.create')
  @RequireFeature('portals')
  @ApiOperation({ summary: 'Give a client or supplier a portal login. They see only their own records.' })
  @ApiBody({ schema: jsonSchema(PortalAccessBody) })
  async grantPortal(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) contactId: string, @Body() raw: unknown) {
    const b = parse(PortalAccessBody, raw);
    const password = b.initialPassword ?? `${Math.random().toString(36).slice(2, 8)}-${Math.random().toString(36).slice(2, 8)}-Sp`;
    const hash = await hashPassword(password);
    return this.db.tx(ctx, async (c) => {
      const contact = (await c.query('SELECT kind FROM sp.contacts WHERE id = $1', [contactId])).rows[0];
      if (!contact) throw new NotFoundException({ error: 'contact_not_found' });
      if (!['customer', 'supplier'].includes(contact.kind)) throw new ConflictException({ error: 'portal_only_for_customers_and_suppliers' });
      const r = (await c.query('SELECT * FROM sp.invite_user($1,$2,$3,$4,$5)', [b.email, b.fullName, hash, contact.kind, contactId])).rows[0];
      return { membershipId: r.membership_id, existingAccount: r.existing_account, temporaryPassword: r.existing_account || b.initialPassword ? undefined : password };
    });
  }

  // ---------- requests for quotation ----------
  @Get('rfqs')
  @RequireAnyScope('procurement.view')
  rfqs(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT r.id, r.number, r.title, r.status, to_char(r.due_date, 'YYYY-MM-DD') AS due_date, r.created_at, p.name AS project_name,
              (SELECT count(*) FROM sp.rfq_suppliers s WHERE s.rfq_id = r.id)::int AS invited,
              (SELECT count(*) FROM sp.rfq_suppliers s WHERE s.rfq_id = r.id AND s.status = 'responded')::int AS responded
       FROM sp.rfqs r LEFT JOIN sp.projects p ON p.id = r.project_id ORDER BY r.created_at DESC LIMIT 300`)).rows);
  }

  @Post('rfqs')
  @RequirePermission('procurement.create')
  @ApiOperation({ summary: 'Draft a request for quotation: items, quantities and the suppliers to ask.' })
  @ApiBody({ schema: jsonSchema(RfqBody) })
  createRfq(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(RfqBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (b.projectId) await requireProject(c, b.projectId, 'procurement.view');
      const number = (await c.query("SELECT sp.next_number('rfq', 'RFQ') n")).rows[0].n;
      const r = (await c.query('INSERT INTO sp.rfqs (number, project_id, title, due_date, notes) VALUES ($1,$2,$3,$4,$5) RETURNING id, number',
        [number, b.projectId ?? null, b.title, b.dueDate ?? null, b.notes ?? null])).rows[0];
      let n = 0;
      for (const l of b.lines) {
        const it = (await c.query('SELECT sku, name_ar, unit, kind FROM sp.items WHERE id = $1', [l.itemId])).rows[0];
        if (!it || it.kind === 'service') throw new BadRequestException({ error: 'item_not_found' });
        await c.query('INSERT INTO sp.rfq_lines (rfq_id, sort, item_id, description, quantity, unit) VALUES ($1,$2,$3,$4,$5,$6)', [r.id, n++, l.itemId, `${it.name_ar} (${it.sku})`, l.quantity, it.unit]);
      }
      for (const s of new Set(b.supplierIds)) await c.query('INSERT INTO sp.rfq_suppliers (rfq_id, contact_id) VALUES ($1,$2)', [r.id, s]);
      return r;
    });
  }

  @Get('rfqs/:id')
  @RequireAnyScope('procurement.view')
  @ApiOperation({ summary: 'The request with a comparison of the suppliers\' quotes (total per supplier, best price per line).' })
  getRfq(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query("SELECT *, to_char(due_date, 'YYYY-MM-DD') AS due_date FROM sp.rfqs WHERE id = $1", [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'rfq_not_found' });
      const lines = (await c.query('SELECT l.*, i.sku FROM sp.rfq_lines l JOIN sp.items i ON i.id = l.item_id WHERE l.rfq_id = $1 ORDER BY l.sort', [id])).rows;
      const suppliers = (await c.query(
        `SELECT s.contact_id, s.status, s.responded_at, s.note, ct.name FROM sp.rfq_suppliers s JOIN sp.contacts ct ON ct.id = s.contact_id WHERE s.rfq_id = $1 ORDER BY ct.name`, [id])).rows;
      const quotes = (await c.query('SELECT contact_id, line_id, unit_price, lead_time_days, note FROM sp.rfq_quotes WHERE rfq_id = $1', [id])).rows;
      const totals = suppliers.map((s) => {
        const mine = quotes.filter((q) => q.contact_id === s.contact_id);
        const complete = lines.every((l) => mine.some((q) => q.line_id === l.id));
        const total = lines.reduce((a, l) => { const q = mine.find((x) => x.line_id === l.id); return a + (q ? Math.round(Number(q.unit_price) * Number(l.quantity) * 100) / 100 : 0); }, 0);
        const lead = mine.length ? Math.max(...mine.map((q) => q.lead_time_days ?? 0)) : null;
        return { contact_id: s.contact_id, total: total.toFixed(2), complete, lead_time_days: lead };
      });
      const best = Object.fromEntries(lines.map((l) => {
        const qs = quotes.filter((q) => q.line_id === l.id).sort((a, b) => Number(a.unit_price) - Number(b.unit_price));
        return [l.id, qs[0]?.contact_id ?? null];
      }));
      return { rfq: r, lines, suppliers, quotes, totals, best };
    });
  }

  @Post('rfqs/:id/send')
  @HttpCode(200)
  @RequirePermission('procurement.edit')
  @ApiOperation({ summary: 'Open the request to the invited suppliers (they see it in the supplier portal).' })
  sendRfq(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT status FROM sp.rfqs WHERE id = $1', [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'rfq_not_found' });
      if (r.status !== 'draft') throw new ConflictException({ error: 'invalid_rfq_status', status: r.status });
      await c.query("UPDATE sp.rfqs SET status = 'sent', sent_at = now() WHERE id = $1", [id]);
      return { status: 'sent' };
    });
  }

  @Post('rfqs/:id/award')
  @HttpCode(200)
  @RequirePermission('purchase_orders.create')
  @ApiOperation({ summary: 'Choose a supplier: a DRAFT purchase order is created at their quoted prices (it still needs approval) and the request closes.' })
  @ApiBody({ schema: jsonSchema(AwardBody) })
  award(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(AwardBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT * FROM sp.rfqs WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'rfq_not_found' });
      if (r.status !== 'sent') throw new ConflictException({ error: 'invalid_rfq_status', status: r.status });
      const lines = (await c.query(
        `SELECT l.item_id, l.description, l.quantity, q.unit_price, q.lead_time_days FROM sp.rfq_lines l
         LEFT JOIN sp.rfq_quotes q ON q.line_id = l.id AND q.contact_id = $2 WHERE l.rfq_id = $1 ORDER BY l.sort`, [id, b.contactId])).rows;
      if (!lines.length || lines.some((l) => l.unit_price == null)) throw new ConflictException({ error: 'supplier_quote_incomplete' });
      const lead = Math.max(0, ...lines.map((l) => l.lead_time_days ?? 0));
      const number = (await c.query("SELECT sp.next_number('purchase_order', 'PO') n")).rows[0].n;
      const po = (await c.query(
        `INSERT INTO sp.purchase_orders (number, supplier_contact_id, warehouse_id, project_id, expected_date, notes) VALUES ($1,$2,$3,$4, sp.today() + $5::int, $6) RETURNING id, number`,
        [number, b.contactId, b.warehouseId, r.project_id, lead, `حسب عرض المورد على طلب التسعير ${r.number}`])).rows[0];
      let n = 0;
      for (const l of lines) {
        await c.query(`INSERT INTO sp.purchase_order_lines (po_id, sort, item_id, description, quantity, unit, unit_cost, vat_rate)
                       SELECT $1,$2,$3,$4,$5,i.unit,$6,i.vat_rate FROM sp.items i WHERE i.id = $3`, [po.id, n++, l.item_id, l.description, l.quantity, l.unit_price]);
      }
      await c.query("UPDATE sp.rfqs SET status = 'closed', awarded_contact_id = $2, awarded_po_id = $3 WHERE id = $1", [id, b.contactId, po.id]);
      return po;
    });
  }

  @Post('rfqs/:id/cancel')
  @HttpCode(200)
  @RequirePermission('procurement.edit')
  cancelRfq(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT status FROM sp.rfqs WHERE id = $1', [id])).rows[0];
      if (!r) throw new NotFoundException({ error: 'rfq_not_found' });
      if (!['draft', 'sent'].includes(r.status)) throw new ConflictException({ error: 'invalid_rfq_status', status: r.status });
      await c.query("UPDATE sp.rfqs SET status = 'cancelled' WHERE id = $1", [id]);
      return { status: 'cancelled' };
    });
  }

  @Get('contacts/:id/supplier-performance')
  @RequireAnyScope('procurement.view', 'purchase_orders.view')
  performance(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, (c) => supplierPerformance(c, id));
  }
}
