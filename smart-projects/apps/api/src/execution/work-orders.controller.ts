import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { postStock, requireStockItems, requireWarehouse } from '../inventory/stock';
import { requireProject } from '../projects/access';
import { advanceStage, executionSettings, ExecutionSettings } from './execution.util';

const TeamBody = z.object({
  name: z.string().trim().min(1).max(120), kind: z.enum(['installation', 'workshop']).default('installation'),
  leaderMembershipId: z.uuid().optional().nullable(), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(), isActive: z.boolean().optional(),
  memberIds: z.array(z.uuid()).max(50).optional(),
});
const WoBody = z.object({
  teamId: z.uuid().optional().nullable(), dueDate: z.iso.date().optional().nullable(), notes: z.string().max(4000).optional().nullable(),
  openingIds: z.array(z.uuid()).max(500).optional(),
});
const WoPatch = WoBody.omit({ openingIds: true });
const LineStatus = z.object({ status: z.enum(['pending', 'in_progress', 'done']) });
const Reason = z.object({ note: z.string().trim().min(3).max(1000) });
const qty = z.union([z.number(), z.string()]).transform((v) => String(v).trim())
  .refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) > 0, 'positive number, at most 3 decimals');
const IssueBody = z.object({ warehouseId: z.uuid(), note: z.string().trim().max(1000).optional(), lines: z.array(z.object({ itemId: z.uuid(), quantity: qty })).min(1).max(100) });

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Material quantities implied by the frozen specification of work order lines (same rules as the quotation). */
export function materialsOf(lines: { product: string; quantity: number; spec: any }[]) {
  const out = new Map<string, { itemId: string; sku: string; name_ar: string; name_en: string | null; unit: string; quantity: number }>();
  const add = (it: any, q: number) => {
    if (!it?.id || !(q > 0)) return;
    const cur = out.get(it.id) ?? { itemId: it.id, sku: it.sku, name_ar: it.name_ar, name_en: it.name_en ?? null, unit: it.unit, quantity: 0 };
    cur.quantity = r3(cur.quantity + q); out.set(it.id, cur);
  };
  for (const l of lines) {
    const res = l.spec?.result, items = l.spec?.items ?? {};
    if (!res) continue;
    const q = res.quantity ?? l.quantity ?? 1;
    if (l.product === 'curtain') {
      add(items.fabric, items.fabric?.unit === 'm2' ? (res.flatWidthMm * res.cutLengthMm * q) / 1e6 : res.fabricOrderMm / 1000);
      if (res.liningOrderMm > 0) add(items.lining, res.liningOrderMm / 1000);
      add(items.track, (res.trackOrderMm * q) / 1000);
    } else {
      add(items.fabric, items.fabric?.unit === 'm2' ? (res.areaMm2 * q) / 1e6 : res.fabricOrderMm / 1000);
    }
  }
  return [...out.values()];
}

@ApiTags('execution')
@Controller()
export class WorkOrdersController {
  constructor(private readonly db: Db) {}

  // ---------- settings ----------
  @Get('execution-settings')
  @RequireAnyScope('execution.view', 'settings.view')
  getSettings(@Ctx() ctx: RequestContext) { return this.db.tx(ctx, (c) => executionSettings(c)); }

  @Put('execution-settings')
  @RequirePermission('settings.edit')
  @ApiOperation({ summary: 'The installation checklist template copied into every new installation job.' })
  @ApiBody({ schema: jsonSchema(ExecutionSettings) })
  putSettings(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const s = parse(ExecutionSettings, raw);
    return this.db.tx(ctx, async (c) => {
      await c.query(`INSERT INTO sp.execution_settings (settings) VALUES ($1)
                     ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = sp.current_user_id(), updated_at = now()`, [s]);
      return s;
    });
  }

  // ---------- teams ----------
  @Get('teams')
  @RequireAnyScope('execution.view')
  teams(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT t.*, lu.full_name AS leader_name,
              coalesce((SELECT json_agg(json_build_object('membership_id', m.id, 'full_name', u.full_name) ORDER BY u.full_name)
                        FROM sp.team_members tm JOIN sp.memberships m ON m.id = tm.membership_id JOIN sp.users u ON u.id = m.user_id
                        WHERE tm.team_id = t.id), '[]') AS members
       FROM sp.teams t LEFT JOIN sp.memberships lm ON lm.id = t.leader_membership_id LEFT JOIN sp.users lu ON lu.id = lm.user_id
       ORDER BY t.is_active DESC, t.kind, t.name`)).rows);
  }

  private async saveMembers(c: PoolClient, teamId: string, ids: string[] | undefined) {
    if (!ids) return;
    const ok = (await c.query("SELECT count(*)::int n FROM sp.memberships WHERE id = ANY($1) AND is_active AND kind = 'staff'", [ids])).rows[0].n;
    if (ok !== new Set(ids).size) throw new BadRequestException({ error: 'member_not_found' });
    await c.query('DELETE FROM sp.team_members WHERE team_id = $1', [teamId]);
    for (const m of new Set(ids)) await c.query('INSERT INTO sp.team_members (team_id, membership_id) VALUES ($1,$2)', [teamId, m]);
  }

  @Post('teams')
  @RequirePermission('execution.create')
  @ApiBody({ schema: jsonSchema(TeamBody) })
  createTeam(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(TeamBody, raw);
    return this.db.tx(ctx, async (c) => {
      const t = (await c.query('INSERT INTO sp.teams (name, kind, leader_membership_id, color) VALUES ($1,$2,$3,coalesce($4, \'#1C3560\')) RETURNING id',
        [b.name, b.kind, b.leaderMembershipId ?? null, b.color ?? null])).rows[0];
      await this.saveMembers(c, t.id, b.memberIds);
      return t;
    });
  }

  @Patch('teams/:id')
  @RequirePermission('execution.edit')
  @ApiBody({ schema: jsonSchema(TeamBody.partial()) })
  updateTeam(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(TeamBody.partial(), raw);
    const map: Record<string, string> = { name: 'name', kind: 'kind', leaderMembershipId: 'leader_membership_id', color: 'color', isActive: 'is_active' };
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.teams WHERE id = $1', [id])).rowCount) throw new NotFoundException({ error: 'team_not_found' });
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.teams SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      await this.saveMembers(c, id, b.memberIds);
      return { status: 'ok' };
    });
  }

  // ---------- project overview ----------
  @Get('projects/:id/execution')
  @RequireAnyScope('execution.view')
  @ApiOperation({ summary: 'Work orders, installation jobs and handovers of a project, with the openings of the latest approved measurements.' })
  overview(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'execution.view');
      const approval = (await c.query('SELECT version, approved_at, snapshot FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [projectId])).rows[0];
      const inOrders = new Set((await c.query(
        `SELECT l.opening_ref FROM sp.work_order_lines l JOIN sp.work_orders w ON w.id = l.work_order_id
         WHERE w.project_id = $1 AND w.status <> 'cancelled' AND w.measurement_version = $2`, [projectId, approval?.version ?? -1])).rows.map((r) => r.opening_ref));
      const openings = (approval?.snapshot.openings ?? []).filter((o: any) => o.result).map((o: any) => ({
        id: o.id, label: o.label, location: `${o.floor} — ${o.room}`, product: o.product, quantity: o.input.quantity ?? 1, ordered: inOrders.has(o.id),
      }));
      const workOrders = (await c.query(
        `SELECT w.id, w.number, w.status, to_char(w.due_date, 'YYYY-MM-DD') AS due_date, w.measurement_version, t.name AS team_name,
                count(l.*)::int AS lines, count(l.*) FILTER (WHERE l.status = 'done')::int AS done,
                (w.status IN ('released','in_progress') AND w.due_date < sp.today()) AS overdue
         FROM sp.work_orders w LEFT JOIN sp.teams t ON t.id = w.team_id LEFT JOIN sp.work_order_lines l ON l.work_order_id = w.id
         WHERE w.project_id = $1 GROUP BY w.id, t.name ORDER BY w.created_at`, [projectId])).rows;
      const jobs = (await c.query(
        `SELECT j.id, j.number, j.status, j.starts_at, j.ends_at, t.name AS team_name, t.color AS team_color,
                (SELECT count(*) FROM sp.installation_checklist k WHERE k.job_id = j.id AND k.done)::int AS checks_done,
                (SELECT count(*) FROM sp.installation_checklist k WHERE k.job_id = j.id)::int AS checks
         FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id WHERE j.project_id = $1 ORDER BY j.starts_at`, [projectId])).rows;
      const handovers = (await c.query(
        'SELECT id, number, status, client_name, signed_at, created_at FROM sp.handovers WHERE project_id = $1 ORDER BY created_at', [projectId])).rows;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, projectId])).rows[0].ok as boolean;
      return {
        approval: approval ? { version: approval.version, approved_at: approval.approved_at } : null, openings, workOrders, jobs, handovers,
        rights: { create: await can('execution.create'), edit: await can('execution.edit'), delete: await can('execution.delete') },
      };
    });
  }

  // ---------- work orders ----------
  private async loadWo(c: PoolClient, id: string, perm = 'execution.view') {
    const w = (await c.query("SELECT *, to_char(due_date, 'YYYY-MM-DD') AS due_date FROM sp.work_orders WHERE id = $1", [id])).rows[0];
    if (!w) throw new NotFoundException({ error: 'work_order_not_found' });
    await requireProject(c, w.project_id, perm);
    return w;
  }

  @Post('projects/:id/work-orders')
  @RequireAnyScope('execution.create')
  @ApiOperation({ summary: 'Create a draft tailoring work order from the latest approved measurements (all openings not yet in an open order, or the chosen ones).' })
  @ApiBody({ schema: jsonSchema(WoBody) })
  create(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(WoBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'execution.create');
      const approval = (await c.query('SELECT version, snapshot FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [projectId])).rows[0];
      if (!approval) throw new ConflictException({ error: 'measurements_not_approved' });
      const taken = new Set((await c.query(
        `SELECT l.opening_ref FROM sp.work_order_lines l JOIN sp.work_orders w ON w.id = l.work_order_id
         WHERE w.project_id = $1 AND w.status <> 'cancelled' AND w.measurement_version = $2`, [projectId, approval.version])).rows.map((r) => r.opening_ref));
      let openings = (approval.snapshot.openings ?? []).filter((o: any) => o.result && !taken.has(o.id));
      if (b.openingIds) {
        const want = new Set(b.openingIds);
        const unknown = b.openingIds.filter((id) => !openings.some((o: any) => o.id === id));
        if (unknown.length) throw new ConflictException({ error: 'opening_not_available', openingIds: unknown });
        openings = openings.filter((o: any) => want.has(o.id));
      }
      if (!openings.length) throw new ConflictException({ error: 'nothing_to_produce' });
      if (b.teamId && !(await c.query("SELECT 1 FROM sp.teams WHERE id = $1 AND is_active", [b.teamId])).rowCount) throw new BadRequestException({ error: 'team_not_found' });
      const number = (await c.query("SELECT sp.next_number('work_order', 'WO') n")).rows[0].n;
      const w = (await c.query(
        'INSERT INTO sp.work_orders (number, project_id, measurement_version, team_id, due_date, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, number',
        [number, projectId, approval.version, b.teamId ?? null, b.dueDate ?? null, b.notes ?? null])).rows[0];
      let sort = 0;
      for (const o of openings) {
        await c.query(
          `INSERT INTO sp.work_order_lines (work_order_id, sort, opening_ref, location, label, product, quantity, spec) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [w.id, sort++, o.id, `${o.floor} — ${o.room}`, o.label, o.product, o.input.quantity ?? 1,
            JSON.stringify({ input: o.input, result: o.result, items: o.items, notes: o.notes ?? null, settings: approval.snapshot.settings ?? null })]);
      }
      return { ...w, lines: openings.length };
    });
  }

  @Get('work-orders/:id')
  @RequireAnyScope('execution.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const w = await this.loadWo(c, id);
      const lines = (await c.query(
        'SELECT l.*, u.full_name AS done_by_name FROM sp.work_order_lines l LEFT JOIN sp.users u ON u.id = l.done_by WHERE l.work_order_id = $1 ORDER BY l.sort', [id])).rows;
      const project = (await c.query(
        `SELECT p.id, p.code, p.name, p.site_city, p.site_address, ct.name AS client_name FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1`,
        [w.project_id])).rows[0];
      const team = w.team_id ? (await c.query('SELECT id, name, color FROM sp.teams WHERE id = $1', [w.team_id])).rows[0] : null;
      const issued = (await c.query(
        `SELECT d.id, d.number, d.created_at, w.name AS warehouse_name,
                json_agg(json_build_object('sku', i.sku, 'name_ar', i.name_ar, 'unit', i.unit, 'quantity', -m.quantity) ORDER BY m.id) AS lines
         FROM sp.work_order_materials x JOIN sp.stock_documents d ON d.id = x.stock_document_id JOIN sp.warehouses w ON w.id = d.warehouse_id
         JOIN sp.stock_movements m ON m.document_id = d.id JOIN sp.items i ON i.id = m.item_id
         WHERE x.work_order_id = $1 GROUP BY d.id, w.name ORDER BY d.created_at`, [id])).rows;
      const needed = materialsOf(lines);
      const issuedByItem = new Map<string, number>();
      for (const d of issued) for (const l of d.lines) issuedByItem.set(l.sku, r3((issuedByItem.get(l.sku) ?? 0) + Number(l.quantity)));
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, w.project_id])).rows[0].ok as boolean;
      return {
        workOrder: w, lines, project, team, issued,
        materials: needed.map((m) => ({ ...m, issued: issuedByItem.get(m.sku) ?? 0 })),
        rights: { edit: await can('execution.edit'), delete: await can('execution.delete'),
          issue: (await c.query("SELECT sp.has_permission($1, 'inventory.create') ok", [ctx.userId])).rows[0].ok },
      };
    });
  }

  @Patch('work-orders/:id')
  @RequireAnyScope('execution.edit')
  @ApiBody({ schema: jsonSchema(WoPatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(WoPatch, raw);
    const map: Record<string, string> = { teamId: 'team_id', dueDate: 'due_date', notes: 'notes' };
    return this.db.tx(ctx, async (c) => {
      await this.loadWo(c, id, 'execution.edit');
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.work_orders SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return { status: 'ok' };
    });
  }

  @Delete('work-orders/:id')
  @HttpCode(200)
  @RequireAnyScope('execution.delete')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const w = await this.loadWo(c, id, 'execution.delete');
      if (w.status !== 'draft') throw new ConflictException({ error: 'work_order_not_draft' });
      await c.query("DELETE FROM sp.attachments WHERE entity = 'work_order' AND entity_id = $1", [id]);
      await c.query('DELETE FROM sp.work_orders WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Post('work-orders/:id/release')
  @HttpCode(200)
  @RequireAnyScope('execution.edit')
  @ApiOperation({ summary: 'Release a draft to the workshop. The project moves to the tailoring stage if it is earlier.' })
  release(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const w = await this.loadWo(c, id, 'execution.edit');
      if (w.status !== 'draft') throw new ConflictException({ error: 'invalid_work_order_status', status: w.status });
      await c.query("UPDATE sp.work_orders SET status = 'released' WHERE id = $1", [id]);
      await advanceStage(c, w.project_id, 'tailoring', `إصدار أمر العمل ${w.number} للورشة`);
      return { status: 'released' };
    });
  }

  @Post('work-orders/:id/cancel')
  @HttpCode(200)
  @RequireAnyScope('execution.edit')
  @ApiBody({ schema: jsonSchema(Reason) })
  cancel(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(Reason, raw);
    return this.db.tx(ctx, async (c) => {
      const w = await this.loadWo(c, id, 'execution.edit');
      if (!['draft', 'released', 'in_progress'].includes(w.status)) throw new ConflictException({ error: 'invalid_work_order_status', status: w.status });
      await c.query("UPDATE sp.work_orders SET status = 'cancelled', status_note = $2 WHERE id = $1", [id, b.note]);
      return { status: 'cancelled' };
    });
  }

  @Patch('work-order-lines/:id')
  @RequireAnyScope('execution.edit')
  @ApiOperation({ summary: 'Record progress of one opening (pending, in progress, done). The order follows its lines.' })
  @ApiBody({ schema: jsonSchema(LineStatus) })
  progress(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(LineStatus, raw);
    return this.db.tx(ctx, async (c) => {
      const l = (await c.query('SELECT work_order_id FROM sp.work_order_lines WHERE id = $1', [id])).rows[0];
      if (!l) throw new NotFoundException({ error: 'line_not_found' });
      const w = await this.loadWo(c, l.work_order_id, 'execution.edit');
      if (!['released', 'in_progress', 'completed'].includes(w.status)) throw new ConflictException({ error: 'work_order_not_released', status: w.status });
      await c.query('UPDATE sp.work_order_lines SET status = $2 WHERE id = $1', [id, b.status]);
      return (await c.query(
        'SELECT l.id, l.status, l.done_at, w.status AS work_order_status FROM sp.work_order_lines l JOIN sp.work_orders w ON w.id = l.work_order_id WHERE l.id = $1', [id])).rows[0];
    });
  }

  @Post('work-orders/:id/issue')
  @HttpCode(200)
  @RequirePermission('inventory.create')
  @ApiOperation({ summary: 'Issue materials from stock to the project for this work order (an inventory issue document linked to the order).' })
  @ApiBody({ schema: jsonSchema(IssueBody) })
  issue(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(IssueBody, raw);
    return this.db.tx(ctx, async (c) => {
      const w = await this.loadWo(c, id);
      if (!['released', 'in_progress'].includes(w.status)) throw new ConflictException({ error: 'work_order_not_released', status: w.status });
      await requireWarehouse(c, b.warehouseId);
      await requireStockItems(c, b.lines.map((l) => l.itemId));
      const d = await postStock(c, { kind: 'issue', warehouseId: b.warehouseId, projectId: w.project_id, note: b.note ?? `لأمر العمل ${w.number}` },
        b.lines.map((l) => ({ itemId: l.itemId, warehouseId: b.warehouseId, quantity: `-${l.quantity}` })));
      await c.query('INSERT INTO sp.work_order_materials (work_order_id, stock_document_id) VALUES ($1,$2)', [id, d.id]);
      return { id: d.id, number: d.number };
    });
  }

  @Get('my-work')
  @RequireAnyScope('execution.view')
  @ApiOperation({ summary: 'Installation jobs of the teams the user belongs to (today onwards) and open work orders of their workshop teams.' })
  myWork(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const jobs = (await c.query(
        `SELECT j.id, j.number, j.status, j.starts_at, j.ends_at, j.address, t.name AS team_name, t.color AS team_color,
                p.id AS project_id, p.code AS project_code, p.name AS project_name, coalesce(j.address, p.site_address) AS site
         FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id JOIN sp.projects p ON p.id = j.project_id
         WHERE j.team_id IN (SELECT team_id FROM sp.team_members WHERE membership_id = $1)
           AND j.status IN ('scheduled','in_progress') AND j.ends_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh'
           AND j.project_id IN (SELECT sp.visible_projects('execution.view'))
         ORDER BY j.starts_at LIMIT 100`, [ctx.membershipId])).rows;
      const workOrders = (await c.query(
        `SELECT w.id, w.number, w.status, to_char(w.due_date, 'YYYY-MM-DD') AS due_date, p.name AS project_name,
                (SELECT count(*) FROM sp.work_order_lines l WHERE l.work_order_id = w.id)::int AS lines,
                (SELECT count(*) FROM sp.work_order_lines l WHERE l.work_order_id = w.id AND l.status = 'done')::int AS done
         FROM sp.work_orders w JOIN sp.projects p ON p.id = w.project_id
         WHERE w.team_id IN (SELECT team_id FROM sp.team_members WHERE membership_id = $1) AND w.status IN ('released','in_progress')
           AND w.project_id IN (SELECT sp.visible_projects('execution.view')) ORDER BY w.due_date NULLS LAST`, [ctx.membershipId])).rows;
      return { jobs, workOrders };
    });
  }
}
