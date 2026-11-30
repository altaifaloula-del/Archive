import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param,
  ParseUUIDPipe, Patch, Post, Put, Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { hasAnyScope } from '../auth/perm';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';
import { PricingSettings } from './pricing-settings';

const dec = (places: number, max = 1e9) => z.union([z.number(), z.string()]).transform((v) => String(v).trim()).refine(
  (s) => new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(s) && Number(s) <= max, `non-negative number, at most ${places} decimals`);
const LineBody = z.object({
  kind: z.enum(['material', 'service', 'installation', 'transport', 'other']),
  itemId: z.uuid().optional().nullable(),
  groupLabel: z.string().trim().max(200).optional().nullable(),
  description: z.string().trim().min(1).max(500),
  quantity: dec(3),
  unit: z.string().trim().min(1).max(20),
  unitPrice: dec(2),
  discountPct: dec(2, 100).default('0'),
  vatRate: dec(2, 100).default('15'),
  unitCost: dec(2).optional().nullable(),
  sort: z.number().int().min(0).max(100000).optional(),
});
const LINE_COLS: Record<string, string> = {
  kind: 'kind', itemId: 'item_id', groupLabel: 'group_label', description: 'description', quantity: 'quantity', unit: 'unit',
  unitPrice: 'unit_price', discountPct: 'discount_pct', vatRate: 'vat_rate', unitCost: 'unit_cost', sort: 'sort',
};
const VersionPatch = z.object({ discountPct: dec(2, 100).optional(), notes: z.string().max(4000).optional().nullable(), terms: z.string().max(4000).optional().nullable() });
const QuotationPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(), validUntil: z.iso.date().optional().nullable(), clientContactId: z.uuid().optional().nullable(),
});
const NoteBody = z.object({ note: z.string().trim().max(1000).optional() });
const TitleBody = z.object({ title: z.string().trim().min(1).max(200).optional() });

const r3 = (n: number) => Math.round(n * 1000) / 1000;

@ApiTags('quotations')
@Controller()
export class QuotationsController {
  constructor(private readonly db: Db) {}

  // ---- settings ----
  private async settings(c: PoolClient): Promise<PricingSettings> {
    const row = (await c.query('SELECT settings FROM sp.pricing_settings')).rows[0];
    return PricingSettings.parse(row?.settings ?? {});
  }

  @Get('pricing-settings')
  @RequireAnyScope('quotations.view', 'settings.view')
  getSettings(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, (c) => this.settings(c));
  }

  @Put('pricing-settings')
  @RequirePermission('settings.edit')
  @ApiOperation({ summary: 'Service rates, transport, validity, margin warning and terms used when building quotations.' })
  @ApiBody({ schema: jsonSchema(PricingSettings) })
  putSettings(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const s = parse(PricingSettings, raw);
    return this.db.tx(ctx, async (c) => {
      await c.query(`INSERT INTO sp.pricing_settings (settings) VALUES ($1)
                     ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = sp.current_user_id(), updated_at = now()`, [s]);
      return s;
    });
  }

  // ---- helpers ----
  private async loadQuotation(c: PoolClient, id: string) {
    const q = (await c.query("SELECT *, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, valid_until < sp.today() AS past_validity FROM sp.quotations WHERE id = $1", [id])).rows[0];
    if (!q) throw new NotFoundException({ error: 'quotation_not_found' });
    return q;
  }
  private async loadVersion(c: PoolClient, versionId: string) {
    const v = (await c.query(
      `SELECT v.*, q.project_id, q.number FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id WHERE v.id = $1`, [versionId])).rows[0];
    if (!v) throw new NotFoundException({ error: 'quotation_not_found' });
    return v;
  }
  private async versionOfLine(c: PoolClient, lineId: string) {
    const r = (await c.query('SELECT version_id FROM sp.quotation_lines WHERE id = $1', [lineId])).rows[0];
    if (!r) throw new NotFoundException({ error: 'line_not_found' });
    return this.loadVersion(c, r.version_id);
  }
  private requireDraft(v: { status: string }) {
    if (v.status !== 'draft') throw new ConflictException({ error: 'quotation_locked', status: v.status });
  }
  private seeCost(c: PoolClient, ctx: RequestContext) { return hasAnyScope(c, ctx.membershipId, ['catalog.edit', 'finance.view']); }
  private stripVersion(v: any, cost: boolean) { if (cost) return v; const { cost: _c, margin_pct: _m, cost_complete: _cc, ...rest } = v; return rest; }
  private stripLine(l: any, cost: boolean) { if (cost) return l; const { unit_cost: _u, ...rest } = l; return rest; }

  // ---- read ----
  @Get('quotations')
  @RequireAnyScope('quotations.view')
  @ApiOperation({ summary: 'Latest version of every quotation on projects the user can see; filter by status (expired = sent and past validity).' })
  listAll(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const f = parse(z.object({ status: z.enum(['draft', 'pending_approval', 'approved', 'sent', 'expired', 'accepted', 'rejected']).optional() }), raw ?? {});
    return this.db.tx(ctx, async (c) => {
      const cost = await this.seeCost(c, ctx);
      const rows = (await c.query(
        `SELECT q.id, q.number, q.title, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until, q.created_at, p.id AS project_id, p.code AS project_code,
                p.name AS project_name, ct.name AS client_name, v.version, v.status, v.total, v.margin_pct, v.cost,
                (v.status = 'sent' AND q.valid_until < sp.today()) AS expired
         FROM sp.quotations q JOIN sp.projects p ON p.id = q.project_id LEFT JOIN sp.contacts ct ON ct.id = coalesce(q.client_contact_id, p.client_contact_id)
         JOIN LATERAL (SELECT * FROM sp.quotation_versions x WHERE x.quotation_id = q.id ORDER BY x.version DESC LIMIT 1) v ON true
         WHERE q.project_id IN (SELECT sp.visible_projects('quotations.view'))
           AND ($1::text IS NULL OR ($1 = 'expired' AND v.status = 'sent' AND q.valid_until < sp.today())
                OR ($1 = 'sent' AND v.status = 'sent' AND q.valid_until >= sp.today()) OR ($1 NOT IN ('sent','expired') AND v.status = $1))
         ORDER BY q.created_at DESC LIMIT 500`, [f.status ?? null])).rows;
      return rows.map((r) => this.stripVersion(r, cost));
    });
  }

  @Get('projects/:id/quotations')
  @RequireAnyScope('quotations.view')
  list(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'quotations.view');
      const cost = await this.seeCost(c, ctx);
      const rows = (await c.query(
        `SELECT q.id, q.number, q.title, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until, q.created_at, q.measurement_version,
                v.id AS version_id, v.version, v.status, v.total, v.margin_pct, v.cost,
                (v.status = 'sent' AND q.valid_until < sp.today()) AS expired
         FROM sp.quotations q
         JOIN LATERAL (SELECT * FROM sp.quotation_versions x WHERE x.quotation_id = q.id ORDER BY x.version DESC LIMIT 1) v ON true
         WHERE q.project_id = $1 ORDER BY q.created_at DESC`, [projectId])).rows;
      return rows.map((r) => this.stripVersion(r, cost));
    });
  }

  @Get('quotations/:id')
  @RequireAnyScope('quotations.view')
  @ApiOperation({ summary: 'A quotation with all versions and the lines of one version (latest by default).' })
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query('version') versionNo?: string) {
    return this.db.tx(ctx, async (c) => {
      const q = await this.loadQuotation(c, id);
      await requireProject(c, q.project_id, 'quotations.view');
      const cost = await this.seeCost(c, ctx);
      const versions = (await c.query(
        `SELECT v.*, su.full_name AS submitted_by_name, au.full_name AS approved_by_name, cu.full_name AS created_by_name
         FROM sp.quotation_versions v LEFT JOIN sp.users su ON su.id = v.submitted_by LEFT JOIN sp.users au ON au.id = v.approved_by
         LEFT JOIN sp.users cu ON cu.id = v.created_by WHERE v.quotation_id = $1 ORDER BY v.version DESC`, [id])).rows;
      const current = versionNo ? versions.find((v) => v.version === Number(versionNo)) : versions[0];
      if (!current) throw new NotFoundException({ error: 'version_not_found' });
      const lines = (await c.query(
        `SELECT l.*, i.sku FROM sp.quotation_lines l LEFT JOIN sp.items i ON i.id = l.item_id WHERE l.version_id = $1 ORDER BY l.sort, l.description`, [current.id])).rows;
      const project = (await c.query(
        `SELECT p.id, p.code, p.name, p.site_city, p.site_address, ct.name AS client_name, ct.phone AS client_phone, ct.email AS client_email, ct.vat_number AS client_vat
         FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = coalesce($2, p.client_contact_id) WHERE p.id = $1`, [q.project_id, q.client_contact_id])).rows[0];
      const company = (await c.query('SELECT co.name_ar, co.name_en, co.vat_number, co.currency FROM sp.companies co JOIN sp.branches b ON b.company_id = co.id JOIN sp.projects p ON p.branch_id = b.id WHERE p.id = $1', [q.project_id])).rows[0];
      const settings = await this.settings(c);
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, q.project_id])).rows[0].ok as boolean;
      const warnings: string[] = [];
      if (lines.some((l) => l.kind === 'material' && Number(l.unit_price) === 0)) warnings.push('unpriced_material');
      if (cost && current.margin_pct != null && Number(current.margin_pct) < settings.minMarginPct) warnings.push('low_margin');
      if (cost && !current.cost_complete) warnings.push('cost_incomplete');
      return {
        quotation: { ...q, expired: current.status === 'sent' && q.past_validity === true },
        project, company, costVisible: cost, minMarginPct: settings.minMarginPct, warnings,
        versions: versions.map((v) => this.stripVersion({ id: v.id, version: v.version, status: v.status, total: v.total, margin_pct: v.margin_pct, cost: v.cost, created_at: v.created_at }, cost)),
        version: this.stripVersion(current, cost),
        lines: lines.map((l) => this.stripLine(l, cost)),
        rights: { edit: await can('quotations.edit'), approve: await can('quotations.approve'), delete: await can('quotations.delete'), create: await can('quotations.create') },
      };
    });
  }

  // ---- create ----
  private async newQuotation(c: PoolClient, projectId: string, title: string, measurementVersion: number | null, s: PricingSettings) {
    const p = (await c.query('SELECT client_contact_id FROM sp.projects WHERE id = $1', [projectId])).rows[0];
    const number = (await c.query("SELECT sp.next_number('quotation', 'Q') n")).rows[0].n;
    const q = (await c.query(
      `INSERT INTO sp.quotations (project_id, number, title, client_contact_id, valid_until, measurement_version)
       VALUES ($1,$2,$3,$4, sp.today() + $5::int, $6) RETURNING *`, [projectId, number, title, p.client_contact_id, s.validityDays, measurementVersion])).rows[0];
    const v = (await c.query('INSERT INTO sp.quotation_versions (quotation_id, version, terms) VALUES ($1, 1, $2) RETURNING id', [q.id, s.termsAr])).rows[0];
    return { quotationId: q.id as string, versionId: v.id as string };
  }

  @Post('projects/:id/quotations')
  @RequireAnyScope('quotations.create')
  @ApiBody({ schema: jsonSchema(TitleBody) })
  createEmpty(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(TitleBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'quotations.create');
      const r = await this.newQuotation(c, projectId, b.title ?? 'عرض سعر', null, await this.settings(c));
      return { id: r.quotationId };
    });
  }

  @Post('projects/:id/quotations/from-measurements')
  @RequireAnyScope('quotations.create')
  @ApiOperation({ summary: 'Build a draft quotation from the latest APPROVED measurement snapshot and current catalogue prices.' })
  @ApiBody({ schema: jsonSchema(TitleBody) })
  fromMeasurements(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(TitleBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'quotations.create');
      const approval = (await c.query('SELECT version, snapshot FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [projectId])).rows[0];
      if (!approval) throw new ConflictException({ error: 'measurements_not_approved' });
      const s = await this.settings(c);
      const r = await this.newQuotation(c, projectId, b.title ?? `عرض سعر — قياسات الإصدار ${approval.version}`, approval.version, s);

      const openings: any[] = approval.snapshot.openings ?? [];
      const itemIds = [...new Set(openings.flatMap((o) => [o.items?.fabric?.id, o.items?.lining?.id, o.items?.track?.id]).filter(Boolean))];
      const items = new Map((itemIds.length ? (await c.query('SELECT id, sku, name_ar, unit, sale_price, cost_price, vat_rate FROM sp.items WHERE id = ANY($1)', [itemIds])).rows : []).map((i) => [i.id, i]));
      const lines: Record<string, unknown>[] = [];
      let sort = 0;
      const add = (l: Record<string, unknown>) => lines.push({ discount_pct: 0, vat_rate: s.vatRate, ...l, sort: sort++ });
      const material = (group: string, o: any, ref: any, label: string, qtyM: number, qtyM2: number | null) => {
        const it = ref ? items.get(ref.id) : null;
        const unit = it?.unit ?? 'm';
        const qty = unit === 'm2' && qtyM2 != null ? qtyM2 : unit === 'm' ? qtyM : o.input.quantity ?? 1;
        add({ group_label: group, kind: 'material', item_id: it?.id ?? null, opening_ref: o.id, unit,
          description: `${o.label} — ${it ? `${it.name_ar} (${it.sku})` : label}`, quantity: r3(qty),
          unit_price: it?.sale_price ?? ref?.sale_price ?? 0, unit_cost: it?.cost_price ?? null, vat_rate: it?.vat_rate ?? s.vatRate });
      };
      for (const o of openings) {
        const res = o.result;
        if (!res) continue;
        const q = res.quantity ?? 1;
        const group = `${o.floor} — ${o.room}`;
        if (res.product === 'curtain') {
          material(group, o, o.items?.fabric, 'قماش الستارة', res.fabricOrderMm / 1000, (res.flatWidthMm * res.cutLengthMm * q) / 1e6);
          if (res.liningOrderMm > 0) material(group, o, o.items?.lining, 'بطانة', res.liningOrderMm / 1000, null);
          material(group, o, o.items?.track, 'سكة', (res.trackOrderMm * q) / 1000, null);
          add({ group_label: group, kind: 'service', opening_ref: o.id, unit: 'm', description: `${o.label} — تفصيل وخياطة`,
            quantity: r3((res.trackOrderMm * q) / 1000), unit_price: s.tailoringPricePerMetre, unit_cost: s.tailoringCostPerMetre });
        } else {
          material(group, o, o.items?.fabric, 'قماش الرول', res.fabricOrderMm / 1000, (res.areaMm2 * q) / 1e6);
          add({ group_label: group, kind: 'service', opening_ref: o.id, unit: 'm2', description: `${o.label} — تصنيع رول`,
            quantity: r3((res.areaMm2 * q) / 1e6), unit_price: s.blindMakingPricePerM2, unit_cost: s.blindMakingCostPerM2 });
        }
        add({ group_label: group, kind: 'installation', opening_ref: o.id, unit: 'each', description: `${o.label} — تركيب`,
          quantity: q, unit_price: s.installationPricePerOpening, unit_cost: s.installationCostPerOpening });
      }
      if (s.transportPrice > 0) add({ group_label: 'عام', kind: 'transport', unit: 'each', description: 'نقل وتوصيل', quantity: 1, unit_price: s.transportPrice, unit_cost: s.transportCost });

      for (const l of lines) {
        await c.query(
          `INSERT INTO sp.quotation_lines (version_id, sort, group_label, kind, item_id, opening_ref, description, quantity, unit, unit_price, discount_pct, vat_rate, unit_cost)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [r.versionId, l.sort, l.group_label, l.kind, l.item_id ?? null, l.opening_ref ?? null, l.description, l.quantity, l.unit, l.unit_price, l.discount_pct, l.vat_rate, l.unit_cost ?? null]);
      }
      return { id: r.quotationId, lines: lines.length };
    });
  }

  @Patch('quotations/:id')
  @RequireAnyScope('quotations.edit')
  @ApiBody({ schema: jsonSchema(QuotationPatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(QuotationPatch, raw);
    return this.db.tx(ctx, async (c) => {
      const q = await this.loadQuotation(c, id);
      await requireProject(c, q.project_id, 'quotations.edit');
      const latest = (await c.query('SELECT status FROM sp.quotation_versions WHERE quotation_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
      if (latest.status !== 'draft') throw new ConflictException({ error: 'quotation_locked', status: latest.status });
      const map: Record<string, string> = { title: 'title', validUntil: 'valid_until', clientContactId: 'client_contact_id' };
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.quotations SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return (await c.query('SELECT * FROM sp.quotations WHERE id = $1', [id])).rows[0];
    });
  }

  @Delete('quotations/:id')
  @HttpCode(200)
  @RequireAnyScope('quotations.delete')
  @ApiOperation({ summary: 'Delete a quotation that has only a draft version. Anything submitted is history.' })
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const q = await this.loadQuotation(c, id);
      await requireProject(c, q.project_id, 'quotations.delete');
      const other = (await c.query("SELECT 1 FROM sp.quotation_versions WHERE quotation_id = $1 AND status <> 'draft'", [id])).rowCount;
      if (other) throw new ConflictException({ error: 'quotation_has_history' });
      await c.query('DELETE FROM sp.quotations WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---- version content ----
  @Patch('quotation-versions/:id')
  @RequireAnyScope('quotations.edit')
  @ApiBody({ schema: jsonSchema(VersionPatch) })
  updateVersion(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(VersionPatch, raw);
    return this.db.tx(ctx, async (c) => {
      const v = await this.loadVersion(c, id);
      await requireProject(c, v.project_id, 'quotations.edit');
      this.requireDraft(v);
      const map: Record<string, string> = { discountPct: 'discount_pct', notes: 'notes', terms: 'terms' };
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.quotation_versions SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return this.stripVersion((await c.query('SELECT * FROM sp.quotation_versions WHERE id = $1', [id])).rows[0], await this.seeCost(c, ctx));
    });
  }

  private async lineItem(c: PoolClient, b: { itemId?: string | null; unitCost?: string | null }) {
    if (!b.itemId) return null;
    const it = (await c.query('SELECT id, cost_price, is_active FROM sp.items WHERE id = $1', [b.itemId])).rows[0];
    if (!it) throw new BadRequestException({ error: 'item_not_found' });
    return it;
  }

  @Post('quotation-versions/:id/lines')
  @RequireAnyScope('quotations.edit')
  @ApiOperation({ summary: 'Add a line (draft only). With an itemId and no unitCost, the catalogue cost is recorded for the margin.' })
  @ApiBody({ schema: jsonSchema(LineBody) })
  addLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(LineBody, raw);
    return this.db.tx(ctx, async (c) => {
      const v = await this.loadVersion(c, id);
      await requireProject(c, v.project_id, 'quotations.edit');
      this.requireDraft(v);
      const it = await this.lineItem(c, b);
      const cost = await this.seeCost(c, ctx);
      // People who cannot see costs cannot set them either; the catalogue cost is used.
      const unitCost = cost && b.unitCost != null ? b.unitCost : it?.cost_price ?? null;
      const sort = b.sort ?? (await c.query('SELECT coalesce(max(sort), 0) + 1 n FROM sp.quotation_lines WHERE version_id = $1', [id])).rows[0].n;
      const row = (await c.query(
        `INSERT INTO sp.quotation_lines (version_id, sort, group_label, kind, item_id, description, quantity, unit, unit_price, discount_pct, vat_rate, unit_cost)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [id, sort, b.groupLabel ?? null, b.kind, b.itemId ?? null, b.description, b.quantity, b.unit, b.unitPrice, b.discountPct, b.vatRate, unitCost])).rows[0];
      return this.stripLine(row, cost);
    });
  }

  @Patch('quotation-lines/:id')
  @RequireAnyScope('quotations.edit')
  @ApiBody({ schema: jsonSchema(LineBody.partial()) })
  updateLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(LineBody.partial(), raw);
    return this.db.tx(ctx, async (c) => {
      const v = await this.versionOfLine(c, id);
      await requireProject(c, v.project_id, 'quotations.edit');
      this.requireDraft(v);
      const cost = await this.seeCost(c, ctx);
      const keys = Object.keys(LINE_COLS).filter((k) => k in body && (k !== 'unitCost' || cost));
      if (keys.length) await c.query(`UPDATE sp.quotation_lines SET ${keys.map((k, i) => `${LINE_COLS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return this.stripLine((await c.query('SELECT * FROM sp.quotation_lines WHERE id = $1', [id])).rows[0], cost);
    });
  }

  @Delete('quotation-lines/:id')
  @HttpCode(200)
  @RequireAnyScope('quotations.edit')
  removeLine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const v = await this.versionOfLine(c, id);
      await requireProject(c, v.project_id, 'quotations.edit');
      this.requireDraft(v);
      await c.query('DELETE FROM sp.quotation_lines WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---- workflow ----
  private async move(ctx: RequestContext, id: string, perm: string, from: string[], to: string, note?: string, extra?: (c: PoolClient, v: any) => Promise<void>) {
    return this.db.tx(ctx, async (c) => {
      const v = await this.loadVersion(c, id);
      await requireProject(c, v.project_id, perm);
      if (!from.includes(v.status)) throw new ConflictException({ error: 'invalid_quotation_status', status: v.status, expected: from });
      if (extra) await extra(c, v);
      await c.query('UPDATE sp.quotation_versions SET status = $2, decision_note = coalesce($3, decision_note) WHERE id = $1', [id, to, note ?? null]);
      return (await c.query('SELECT id, version, status, total, submitted_at, approved_at, sent_at, decided_at FROM sp.quotation_versions WHERE id = $1', [id])).rows[0];
    });
  }

  @Post('quotation-versions/:id/submit') @HttpCode(200) @RequireAnyScope('quotations.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  submit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'quotations.edit', ['draft'], 'pending_approval', parse(NoteBody, raw ?? {}).note);
  }

  @Post('quotation-versions/:id/approve') @HttpCode(200) @RequireAnyScope('quotations.approve') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'Internal approval (quotations.approve). With requireSeparateApprover, the submitter cannot approve.' })
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'quotations.approve', ['pending_approval'], 'approved', parse(NoteBody, raw ?? {}).note, async (c, v) => {
      const s = await this.settings(c);
      if (s.requireSeparateApprover && v.submitted_by === ctx.userId) throw new ForbiddenException({ error: 'same_user_cannot_approve' });
    });
  }

  @Post('quotation-versions/:id/return') @HttpCode(200) @RequireAnyScope('quotations.approve') @ApiBody({ schema: jsonSchema(NoteBody) })
  giveBack(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'quotations.approve', ['pending_approval'], 'draft', parse(NoteBody, raw ?? {}).note);
  }

  @Post('quotation-versions/:id/send') @HttpCode(200) @RequireAnyScope('quotations.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'Mark an approved version as sent to the client.' })
  send(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'quotations.edit', ['approved'], 'sent', parse(NoteBody, raw ?? {}).note);
  }

  @Post('quotation-versions/:id/accept') @HttpCode(200) @RequireAnyScope('quotations.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'Record the client accepting a sent version: sets the project budget to its total and moves the project to client approval.' })
  accept(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, 'quotations.edit', ['sent'], 'accepted', parse(NoteBody, raw ?? {}).note, async (c, v) => {
      await c.query('UPDATE sp.projects SET budget = $2 WHERE id = $1', [v.project_id, v.total]);
      // Move to the "client approval" stage when the sector has it and the project is earlier in its flow.
      const p = (await c.query(
        `SELECT p.stage_key, p.status, (SELECT array_agg(s->>'key') FROM jsonb_array_elements(t.default_stages) s) AS stages
         FROM sp.projects p JOIN sp.project_types t ON t.id = p.project_type_id WHERE p.id = $1`, [v.project_id])).rows[0];
      const target = p.stages?.indexOf('client_approval') ?? -1, now = p.stages?.indexOf(p.stage_key) ?? -1;
      if (p.status === 'active' && target >= 0 && now < target) {
        await c.query("SELECT set_config('app.change_note', $1, true)", [`قبول عرض السعر ${v.number} (الإصدار ${v.version})`]);
        await c.query("UPDATE sp.projects SET stage_key = 'client_approval' WHERE id = $1", [v.project_id]);
      }
    });
  }

  @Post('quotation-versions/:id/reject') @HttpCode(200) @RequireAnyScope('quotations.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  reject(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(NoteBody, raw ?? {});
    if (!b.note) throw new BadRequestException({ error: 'reason_required' });
    return this.move(ctx, id, 'quotations.edit', ['sent'], 'rejected', b.note);
  }

  @Post('quotations/:id/revise')
  @HttpCode(200)
  @RequireAnyScope('quotations.edit')
  @ApiOperation({ summary: 'Start a new draft version copied from the latest one; earlier open versions become superseded.' })
  revise(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const q = await this.loadQuotation(c, id);
      await requireProject(c, q.project_id, 'quotations.edit');
      const latest = (await c.query('SELECT * FROM sp.quotation_versions WHERE quotation_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
      if (latest.status === 'draft') throw new ConflictException({ error: 'draft_exists' });
      if (latest.status === 'accepted') throw new ConflictException({ error: 'quotation_accepted' });
      await c.query("UPDATE sp.quotation_versions SET status = 'superseded' WHERE quotation_id = $1 AND status NOT IN ('accepted','superseded')", [id]);
      const nv = (await c.query(
        `INSERT INTO sp.quotation_versions (quotation_id, version, discount_pct, notes, terms) VALUES ($1,$2,$3,$4,$5) RETURNING id, version`,
        [id, latest.version + 1, latest.discount_pct, latest.notes, latest.terms])).rows[0];
      await c.query(
        `INSERT INTO sp.quotation_lines (version_id, sort, group_label, kind, item_id, opening_ref, description, quantity, unit, unit_price, discount_pct, vat_rate, unit_cost)
         SELECT $2, sort, group_label, kind, item_id, opening_ref, description, quantity, unit, unit_price, discount_pct, vat_rate, unit_cost
         FROM sp.quotation_lines WHERE version_id = $1`, [latest.id, nv.id]);
      await c.query('UPDATE sp.quotations SET valid_until = sp.today() + $2::int WHERE id = $1', [id, (await this.settings(c)).validityDays]);
      return nv;
    });
  }
}
