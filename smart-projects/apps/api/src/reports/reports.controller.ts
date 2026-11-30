import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Put, Query, Req, Res, Post } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { Request, Response } from 'express';
import { PoolClient, types as pgTypes } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequireFeature, RequirePermission } from '../auth/context';
import { toCsv } from '../common/csv';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { checkImage } from '../execution/execution.util';
import { requireProject } from '../projects/access';
import { Col, Report, REPORTS } from './reports';

const date = z.iso.date();
const Params = z.object({ from: date.optional(), to: date.optional(), projectId: z.uuid().optional(), locale: z.enum(['ar', 'en']).default('ar') });
const PrintBody = Params;
const Settings = z.object({
  paper: z.enum(['A4', 'A5']).optional(), orientation: z.enum(['portrait', 'landscape']).optional(),
  headerNote: z.string().trim().max(300).nullable().optional(), footerNote: z.string().trim().max(500).nullable().optional(), showQr: z.boolean().optional(),
});
type P = z.infer<typeof Params>;

// Dates as 'YYYY-MM-DD' text (not JS Dates shifted by the server's time zone), numerics as exact strings.
const TYPES = { getTypeParser: (oid: number, format?: any) => (oid === 1082 ? (v: string) => v : pgTypes.getTypeParser(oid, format)) };

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
function totals(cols: Col[], rows: any[]) {
  const out: Record<string, string> = {};
  for (const c of cols.filter((x) => x.total)) {
    const s = rows.reduce((a, r) => a + (c.type === 'money' ? cents(r[c.key]) : Number(r[c.key] ?? 0) * 1000), 0);
    out[c.key] = c.type === 'money' ? (s / 100).toFixed(2) : String(Math.round(s) / 1000);
  }
  return out;
}
/** SHA-256 over the report, its filters and its rows: the fingerprint printed in the QR and kept in the export log. */
export const digest = (key: string, p: Omit<P, 'locale'>, rows: any[]) =>
  createHash('sha256').update(JSON.stringify({ key, from: p.from ?? null, to: p.to ?? null, projectId: p.projectId ?? null, rows })).digest('hex');

@ApiTags('reports')
@Controller()
export class ReportsController {
  constructor(private readonly db: Db) {}

  private async allowed(c: PoolClient, ctx: RequestContext, r: Report) {
    if (r.projectScoped) {
      return (await c.query(`SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                                           WHERE ra.membership_id = $1 AND rp.permission_key = $2) ok`, [ctx.membershipId, r.perm])).rows[0].ok as boolean;
    }
    return (await c.query('SELECT sp.has_permission(sp.current_user_id(), $1) ok', [r.perm])).rows[0].ok as boolean;
  }
  private find(key: string) {
    const r = REPORTS.find((x) => x.key === key);
    if (!r) throw new NotFoundException({ error: 'report_not_found' });
    return r;
  }
  /** Runs a report for the current user: the permission is checked, project rows are limited to visible projects. */
  async data(c: PoolClient, ctx: RequestContext, key: string, p: P) {
    const r = this.find(key);
    if (!(await this.allowed(c, ctx, r))) throw new ForbiddenException({ error: 'permission_denied', required: [r.perm] });
    if (p.projectId) await requireProject(c, p.projectId, r.perm);
    if (p.from && p.to && p.from > p.to) throw new BadRequestException({ error: 'invalid_period' });
    const values: unknown[] = [p.from ?? null, p.to ?? null, p.projectId ?? null];
    if (r.costs) values.push((await c.query("SELECT sp.has_permission(sp.current_user_id(), 'finance.view') OR sp.has_permission(sp.current_user_id(), 'catalog.edit') ok")).rows[0].ok);
    const rows = (await c.query({ text: r.sql, values, types: TYPES })).rows;
    const cols = r.costs && !values[3] ? r.cols.filter((x) => !['avg_cost', 'value'].includes(x.key)) : r.cols;
    const company = (await c.query('SELECT name_ar, name_en, vat_number FROM sp.companies ORDER BY created_at LIMIT 1')).rows[0] ?? null;
    const project = p.projectId ? (await c.query('SELECT code, name FROM sp.projects WHERE id = $1', [p.projectId])).rows[0] : null;
    return {
      report: { key: r.key, group: r.group, ar: r.ar, en: r.en, descAr: r.descAr, descEn: r.descEn, dateLabelAr: r.dateLabelAr ?? null, dateLabelEn: r.dateLabelEn ?? null, landscape: !!r.landscape },
      params: { from: p.from ?? null, to: p.to ?? null, projectId: p.projectId ?? null, project }, company,
      cols: cols.map(({ values: _v, ...col }) => col),
      rows: rows.map((x) => Object.fromEntries(cols.map((col) => {
        const v = x[col.key] ?? null;
        return [col.key, col.values && v != null ? col.values[v]?.[p.locale === 'ar' ? 0 : 1] ?? v : v];
      }))),
      totals: totals(cols, rows),
      generatedAt: new Date().toISOString(),
    };
  }
  private async log(c: PoolClient, key: string, p: P, format: 'csv' | 'xlsx' | 'print', rows: any[]) {
    const number = (await c.query("SELECT sp.next_number('report_export', 'RPT') n")).rows[0].n;
    const sha = digest(key, p, rows);
    const e = (await c.query(
      `INSERT INTO sp.report_exports (number, report_key, params, format, locale, row_count, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, number, exported_at`,
      [number, key, { from: p.from ?? null, to: p.to ?? null, projectId: p.projectId ?? null }, format, p.locale, rows.length, sha])).rows[0];
    return { ...e, sha256: sha };
  }

  @Get('reports')
  @RequireAnyScope('reports.view')
  @ApiOperation({ summary: 'Reports the user may run (each needs its own data permission).' })
  list(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const exp = (await c.query(`SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                                                WHERE ra.membership_id = $1 AND rp.permission_key = 'reports.export') ok`, [ctx.membershipId])).rows[0].ok;
      const out = [];
      for (const r of REPORTS) if (await this.allowed(c, ctx, r)) out.push({ key: r.key, group: r.group, ar: r.ar, en: r.en, descAr: r.descAr, descEn: r.descEn, hasPeriod: !!r.dateLabelAr });
      return { reports: out, canExport: exp };
    });
  }

  @Get('reports/exports')
  @RequireAnyScope('reports.view')
  @ApiOperation({ summary: 'Export and print log: one\'s own, or everyone\'s for those who may read the audit log.' })
  exports(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT e.id, e.number, e.report_key, e.params, e.format, e.locale, e.row_count, e.sha256, e.exported_at, u.full_name AS exported_by_name
       FROM sp.report_exports e JOIN sp.users u ON u.id = e.exported_by
       WHERE e.exported_by = sp.current_user_id() OR sp.has_permission(sp.current_user_id(), 'audit_log.view') ORDER BY e.exported_at DESC LIMIT 200`)).rows);
  }

  @Get('reports/exports/:id/verify')
  @RequireAnyScope('reports.view')
  @ApiOperation({ summary: 'Check a printed or exported report (from its QR): its record, and whether the same report run now gives the same data.' })
  verify(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const e = (await c.query(`SELECT e.*, u.full_name AS exported_by_name FROM sp.report_exports e JOIN sp.users u ON u.id = e.exported_by WHERE e.id = $1`, [id])).rows[0];
      if (!e) throw new NotFoundException({ error: 'export_not_found' });
      const p = { from: e.params.from ?? undefined, to: e.params.to ?? undefined, projectId: e.params.projectId ?? undefined, locale: e.locale };
      const now = await this.data(c, ctx, e.report_key, p);
      const sha = digest(e.report_key, p, now.rows);
      return { export: { id: e.id, number: e.number, report_key: e.report_key, params: e.params, format: e.format, row_count: e.row_count, sha256: e.sha256,
        exported_at: e.exported_at, exported_by_name: e.exported_by_name }, report: now.report, current: { sha256: sha, row_count: now.rows.length }, unchanged: sha === e.sha256 };
    });
  }

  @Get('reports/:key')
  @RequireAnyScope('reports.view')
  @ApiOperation({ summary: 'Run a report: columns, rows, totals. Query: from, to (YYYY-MM-DD), projectId.' })
  run(@Ctx() ctx: RequestContext, @Param('key') key: string, @Query() q: unknown) {
    const p = parse(Params, q);
    return this.db.tx(ctx, (c) => this.data(c, ctx, key, p));
  }

  @Post('reports/:key/print')
  @HttpCode(200)
  @RequireAnyScope('reports.export')
  @RequireFeature('reports_export')
  @ApiBody({ schema: jsonSchema(PrintBody) })
  @ApiOperation({ summary: 'Prepare a printable (PDF) report: the data, the print settings, and an export record whose id goes in the QR.' })
  print(@Ctx() ctx: RequestContext, @Param('key') key: string, @Body() raw: unknown) {
    const p = parse(PrintBody, raw);
    return this.db.tx(ctx, async (c) => {
      const d = await this.data(c, ctx, key, p);
      const exp = await this.log(c, key, p, 'print', d.rows);
      return { ...d, export: exp, settings: await this.printSettings(c) };
    });
  }

  @Get('reports/:key/export')
  @RequireAnyScope('reports.export')
  @RequireFeature('reports_export')
  @ApiOperation({ summary: 'Download a report as CSV (UTF-8 with BOM) or a formatted Excel workbook. Query: format=csv|xlsx, locale, from, to, projectId.' })
  async export(@Ctx() ctx: RequestContext, @Param('key') key: string, @Query() q: Record<string, string>, @Res() res: Response) {
    const format = q.format === 'xlsx' ? 'xlsx' : q.format === 'csv' ? 'csv' : null;
    if (!format) throw new BadRequestException({ error: 'invalid_format' });
    const { format: _f, ...rest } = q;
    const p = parse(Params, rest);
    const { d, exp, settings } = await this.db.tx(ctx, async (c) => {
      const d = await this.data(c, ctx, key, p);
      return { d, exp: await this.log(c, key, p, format, d.rows), settings: await this.printSettings(c) };
    });
    const L = (o: { ar: string; en: string }) => (p.locale === 'ar' ? o.ar : o.en);
    const name = `${key}-${(p.from ?? '').replace(/-/g, '')}${p.to ? `-${p.to.replace(/-/g, '')}` : ''}-${exp.number}`.replace(/-+$/, '');
    res.setHeader('X-Report-Export', exp.number);
    res.setHeader('Cache-Control', 'no-store');
    if (format === 'csv') {
      const body = toCsv([d.cols.map(L), ...d.rows.map((r) => d.cols.map((col) => r[col.key])),
        ...(Object.keys(d.totals).length ? [d.cols.map((col, i) => (i === 0 ? (p.locale === 'ar' ? 'الإجمالي' : 'Total') : d.totals[col.key] ?? ''))] : [])]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      res.end(body);                     // toCsv already starts with the UTF-8 BOM (Excel needs it for Arabic)
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.end(await workbook(d, p, exp, settings));
  }

  // ---------- print settings (one engine for reports and documents) ----------
  private async printSettings(c: PoolClient) {
    const s = (await c.query('SELECT paper, orientation, header_note, footer_note, show_qr, logo IS NOT NULL AS has_logo, updated_at FROM sp.print_settings')).rows[0];
    return s ?? { paper: 'A4', orientation: 'portrait', header_note: null, footer_note: null, show_qr: true, has_logo: false, updated_at: null };
  }

  @Get('print-settings')
  @ApiOperation({ summary: 'Paper size, orientation, notes, QR and whether a company logo is set (every staff member: used by the print pages).' })
  getSettings(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, (c) => this.printSettings(c));
  }

  @Put('print-settings')
  @RequirePermission('settings.edit')
  @ApiBody({ schema: jsonSchema(Settings) })
  putSettings(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(Settings, raw);
    return this.db.tx(ctx, async (c) => {
      await c.query(
        `INSERT INTO sp.print_settings (paper, orientation, header_note, footer_note, show_qr) VALUES (coalesce($1,'A4'), coalesce($2,'portrait'), $3, $4, coalesce($5, true))
         ON CONFLICT (tenant_id) DO UPDATE SET paper = coalesce($1, sp.print_settings.paper), orientation = coalesce($2, sp.print_settings.orientation),
           header_note = CASE WHEN $6 THEN $3 ELSE sp.print_settings.header_note END, footer_note = CASE WHEN $7 THEN $4 ELSE sp.print_settings.footer_note END,
           show_qr = coalesce($5, sp.print_settings.show_qr), updated_by = sp.current_user_id(), updated_at = now()`,
        [b.paper ?? null, b.orientation ?? null, b.headerNote ?? null, b.footerNote ?? null, b.showQr ?? null, 'headerNote' in b, 'footerNote' in b]);
      return this.printSettings(c);
    });
  }

  @Put('print-settings/logo')
  @RequirePermission('settings.edit')
  @ApiConsumes('image/png', 'image/jpeg')
  @ApiOperation({ summary: 'Upload the company logo (PNG or JPEG, up to 300 KB) shown on printed documents next to the SMART PROJECTS mark.' })
  putLogo(@Ctx() ctx: RequestContext, @Req() req: Request) {
    const img = checkImage(req.body, req.headers['content-type'], 300 * 1024);
    if (img.type === 'image/webp') throw new BadRequestException({ error: 'unsupported_image', allowed: ['image/png', 'image/jpeg'] });
    return this.db.tx(ctx, async (c) => {
      await c.query(`INSERT INTO sp.print_settings (logo, logo_type) VALUES ($1,$2)
                     ON CONFLICT (tenant_id) DO UPDATE SET logo = $1, logo_type = $2, updated_by = sp.current_user_id(), updated_at = now()`, [img.data, img.type]);
      return this.printSettings(c);
    });
  }

  @Delete('print-settings/logo')
  @HttpCode(200)
  @RequirePermission('settings.edit')
  deleteLogo(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      await c.query('UPDATE sp.print_settings SET logo = NULL, logo_type = NULL, updated_by = sp.current_user_id(), updated_at = now()');
      return this.printSettings(c);
    });
  }

  @Get('print-settings/logo')
  @ApiOperation({ summary: 'The company logo image.' })
  async logo(@Ctx() ctx: RequestContext, @Res() res: Response) {
    const row = await this.db.tx(ctx, async (c) => (await c.query('SELECT logo, logo_type, updated_at FROM sp.print_settings WHERE logo IS NOT NULL')).rows[0]);
    if (!row) throw new NotFoundException({ error: 'no_logo' });
    res.setHeader('Content-Type', row.logo_type);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.end(row.logo);
  }

  // ---------- document center ----------
  @Get('documents')
  @RequireAnyScope('documents.view', 'finance.view', 'purchase_orders.view')
  @ApiOperation({ summary: 'All documents the user may see across projects, supplier invoices and orders. Query: category, projectId, q, all=true for every version.' })
  documents(@Ctx() ctx: RequestContext, @Query() q: Record<string, string>) {
    return this.db.tx(ctx, async (c) => {
      if (q.projectId) await requireProject(c, q.projectId, 'documents.view');
      return (await c.query(
        `SELECT f.id, f.entity, f.entity_id, f.project_id, p.code AS project_code, p.name AS project_name, f.category, f.title, f.filename, f.content_type, f.size_bytes,
                f.visible_to_portal, f.uploaded_via, f.document_key, f.version, f.created_at, u.full_name AS uploaded_by_name,
                (SELECT count(*) FROM sp.files x WHERE x.document_key = f.document_key)::int AS versions,
                f.version = (SELECT max(x.version) FROM sp.files x WHERE x.document_key = f.document_key) AS latest
         FROM sp.files f LEFT JOIN sp.projects p ON p.id = f.project_id LEFT JOIN sp.users u ON u.id = f.uploaded_by
         WHERE ($1::text IS NULL OR f.category = $1) AND ($2::uuid IS NULL OR f.project_id = $2)
           AND ($3::text IS NULL OR f.title ILIKE '%' || $3 || '%' OR f.filename ILIKE '%' || $3 || '%' OR p.name ILIKE '%' || $3 || '%' OR p.code ILIKE '%' || $3 || '%')
           AND ($4 OR f.version = (SELECT max(x.version) FROM sp.files x WHERE x.document_key = f.document_key))
           AND CASE f.entity
                 WHEN 'supplier_invoice' THEN CASE WHEN f.project_id IS NULL THEN sp.has_permission(sp.current_user_id(), 'finance.view') ELSE f.project_id IN (SELECT sp.visible_projects('finance.view')) END
                 WHEN 'purchase_order' THEN sp.has_permission(sp.current_user_id(), 'purchase_orders.view')
                 WHEN 'rfq_quote' THEN sp.has_permission(sp.current_user_id(), 'procurement.view')
                 WHEN 'contact' THEN sp.has_permission(sp.current_user_id(), 'contacts.view')
                 ELSE f.project_id IS NOT NULL AND f.project_id IN (SELECT sp.visible_projects('documents.view')) END
         ORDER BY f.created_at DESC LIMIT 500`,
        [q.category || null, q.projectId || null, q.q?.trim() || null, q.all === 'true'])).rows;
    });
  }

  @Get('files/:id/history')
  @RequireAnyScope('documents.view', 'finance.view', 'purchase_orders.view')
  @ApiOperation({ summary: 'Versions of a document and its change history (uploads, renames, sharing, deletions) from the audit log.' })
  history(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const f = (await c.query('SELECT document_key, project_id FROM sp.files WHERE id = $1', [id])).rows[0];
      if (!f) throw new NotFoundException({ error: 'not_found' });
      if (f.project_id) await requireProject(c, f.project_id, 'documents.view');
      else if (!(await c.query("SELECT sp.has_permission(sp.current_user_id(), 'documents.view') OR sp.has_permission(sp.current_user_id(), 'finance.view') ok")).rows[0].ok)
        throw new NotFoundException({ error: 'not_found' });
      const versions = (await c.query(
        `SELECT f.id, f.version, f.title, f.filename, f.size_bytes, f.sha256, f.created_at, u.full_name AS uploaded_by_name, f.uploaded_via
         FROM sp.files f LEFT JOIN sp.users u ON u.id = f.uploaded_by WHERE f.document_key = $1 ORDER BY f.version DESC`, [f.document_key])).rows;
      const events = (await c.query(
        `SELECT a.occurred_at, a.action, a.entity_id, u.full_name AS actor,
                a.before->>'title' AS title_before, a.after->>'title' AS title_after,
                (a.before->>'visible_to_portal')::boolean AS shared_before, (a.after->>'visible_to_portal')::boolean AS shared_after,
                a.before->>'category' AS category_before, a.after->>'category' AS category_after, coalesce(a.after->>'version', a.before->>'version') AS version
         FROM sp.audit_log a LEFT JOIN sp.users u ON u.id = a.actor_user_id
         WHERE a.entity = 'files' AND coalesce(a.after->>'document_key', a.before->>'document_key') = $1 ORDER BY a.occurred_at DESC`, [f.document_key])).rows;
      return { versions, events };
    });
  }
}

/** A formatted workbook: title block, filters, generated-by, header row in the brand colours, number formats, totals, frozen header, filter. */
async function workbook(d: Awaited<ReturnType<ReportsController['data']>>, p: P, exp: { number: string; sha256: string; exported_at: string }, settings: any) {
  const ar = p.locale === 'ar';
  const L = (o: { ar: string; en: string }) => (ar ? o.ar : o.en);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SMART PROJECTS';
  wb.created = new Date();
  const sheetName = L(d.report).replace(/[*?:\\/[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31);
  const ws = wb.addWorksheet(sheetName, {
    views: [{ rightToLeft: ar, state: 'frozen', ySplit: 6 }],
    pageSetup: { paperSize: settings.paper === 'A5' ? 11 : 9, orientation: d.report.landscape ? 'landscape' : settings.orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    headerFooter: { oddFooter: `SMART PROJECTS · ${exp.number} · &P / &N` },
  });
  const n = d.cols.length;
  const navy = 'FF0B1F3A', gold = 'FFC9A227';
  ws.mergeCells(1, 1, 1, n);
  ws.getCell(1, 1).value = `${ar ? d.company?.name_ar ?? '' : d.company?.name_en ?? d.company?.name_ar ?? ''} — ${L(d.report)}`;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: navy } };
  ws.mergeCells(2, 1, 2, n);
  const period = [p.from && `${ar ? 'من' : 'From'} ${p.from}`, p.to && `${ar ? 'إلى' : 'to'} ${p.to}`, d.params.project && `${d.params.project.code} ${d.params.project.name}`].filter(Boolean).join(' · ');
  ws.getCell(2, 1).value = period || (ar ? 'كل الفترات' : 'All periods');
  ws.mergeCells(3, 1, 3, n);
  ws.getCell(3, 1).value = `${ar ? 'أُعد في' : 'Generated'} ${d.generatedAt.slice(0, 16).replace('T', ' ')} UTC · ${exp.number} · SHA-256 ${exp.sha256.slice(0, 16)}…`;
  ws.getCell(3, 1).font = { size: 9, color: { argb: 'FF5A6B85' } };
  ws.mergeCells(4, 1, 4, n);
  ws.getCell(4, 1).value = L({ ar: d.report.descAr, en: d.report.descEn });
  ws.getCell(4, 1).font = { size: 9, italic: true, color: { argb: 'FF5A6B85' } };
  const header = ws.getRow(6);
  d.cols.forEach((col, i) => {
    const cell = header.getCell(i + 1);
    cell.value = L(col);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } };
    cell.border = { bottom: { style: 'medium', color: { argb: gold } } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  header.height = 30;
  const fmt: Record<string, string> = { money: '#,##0.00', number: '#,##0.###', int: '0', pct: '0.0"%"' };
  d.rows.forEach((r, ri) => {
    const row = ws.getRow(7 + ri);
    d.cols.forEach((col, i) => {
      const v = r[col.key];
      const cell = row.getCell(i + 1);
      cell.value = v == null ? null : ['money', 'number', 'int', 'pct'].includes(col.type) ? Number(v) : col.type === 'date' ? new Date(`${v}T00:00:00Z`) : String(v);
      if (fmt[col.type]) cell.numFmt = fmt[col.type];
      if (col.type === 'date') cell.numFmt = 'yyyy-mm-dd';
      if (ri % 2) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F6F9' } };
    });
  });
  if (Object.keys(d.totals).length) {
    const tr = ws.getRow(7 + d.rows.length);
    d.cols.forEach((col, i) => {
      const cell = tr.getCell(i + 1);
      if (i === 0) cell.value = ar ? 'الإجمالي' : 'Total';
      else if (d.totals[col.key] != null) { cell.value = Number(d.totals[col.key]); cell.numFmt = fmt[col.type] ?? 'General'; }
      cell.font = { bold: true };
      cell.border = { top: { style: 'medium', color: { argb: navy } } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7EFD3' } };
    });
  }
  ws.autoFilter = { from: { row: 6, column: 1 }, to: { row: 6 + Math.max(d.rows.length, 1), column: n } };
  d.cols.forEach((col, i) => {
    const longest = Math.max(L(col).length, ...d.rows.slice(0, 200).map((r) => String(r[col.key] ?? '').length));
    ws.getColumn(i + 1).width = Math.min(48, Math.max(10, longest + 2));
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
