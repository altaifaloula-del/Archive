import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequireFeature, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';
import { agentConfigs, agentPublic, ENGINE, RULE_PERM, runCouncil, visible } from './council';
import { AGENTS, AGENT_KEYS, FORBIDDEN_FOR_AGENTS, ORCHESTRATOR, PROPOSABLE } from './registry';

const RunBody = z.object({ projectId: z.uuid().optional().nullable(), agents: z.array(z.string()).max(20).optional() });
const SettingsBody = z.object({ enabled: z.boolean().optional(), config: z.record(z.string(), z.number().min(0).max(100000)).optional() });
const DecideBody = z.object({ note: z.string().trim().max(2000).optional().nullable(), remember: z.boolean().optional() });
const RejectBody = z.object({ note: z.string().trim().min(3).max(2000) });
const MemoryBody = z.object({ projectId: z.uuid().optional().nullable(), agentKey: z.string().optional().nullable(), content: z.string().trim().min(2).max(4000) });

// Payloads of the proposable actions, re-validated at execution: what the agent proposed is checked again, as if a person had typed it.
const TaskPayload = z.object({ projectId: z.uuid(), title: z.string().trim().min(1).max(300), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'), dueInDays: z.number().int().min(0).max(60).default(2) });
const ReorderPayload = z.object({ supplierId: z.uuid(), warehouseId: z.uuid(), lines: z.array(z.object({ itemId: z.uuid(), quantity: z.string().regex(/^\d+(\.\d{1,3})?$/) })).min(1).max(50) });
const ReminderPayload = z.object({ contactId: z.uuid(), projectId: z.uuid().nullable().optional(), body: z.string().trim().min(3).max(4000) });

const FINDING_SELECT = `SELECT f.id, f.run_id, f.agent_key, f.rule, f.severity, f.project_id, p.code AS project_code, p.name AS project_name, f.entity, f.entity_id,
  f.title_ar, f.title_en, f.detail_ar, f.detail_en, f.evidence, f.status, f.decided_at, f.decision_note, u.full_name AS decided_by_name, f.created_at,
  (SELECT row_to_json(a) FROM (SELECT ar.id, ar.number, ar.action, ar.status FROM sp.approval_requests ar WHERE ar.finding_id = f.id ORDER BY ar.requested_at DESC LIMIT 1) a) AS approval
  FROM sp.ai_findings f LEFT JOIN sp.projects p ON p.id = f.project_id LEFT JOIN sp.users u ON u.id = f.decided_by`;

@ApiTags('ai-council')
@Controller()
export class AiController {
  constructor(private readonly db: Db) {}

  /** Findings the current user may see (the rule's permission, on the finding's project or tenant-wide). */
  private async seeable<T extends { rule: string; project_id: string | null }>(c: PoolClient, rows: T[]) {
    const ok = await visible(c, rows.map((r) => ({ perm: RULE_PERM[r.rule] ?? 'ai_council.view', projectId: r.project_id })));
    return rows.filter((_, i) => ok[i]);
  }
  private async finding(c: PoolClient, id: string) {
    const f = (await c.query(`${FINDING_SELECT} WHERE f.id = $1`, [id])).rows[0];
    if (!f || !(await this.seeable(c, [f])).length) throw new NotFoundException({ error: 'finding_not_found' });
    return f;
  }

  @Get('ai/agents')
  @RequireAnyScope('ai_council.view')
  @ApiOperation({ summary: 'The council registry: 15 agents with their role, skills, read tools, proposable actions, rules and this tenant\'s settings.' })
  agents(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const settings = await agentConfigs(c);
      const held = new Set((await c.query(
        `SELECT DISTINCT rp.permission_key k FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id WHERE ra.membership_id = $1`, [ctx.membershipId])).rows.map((r) => r.k));
      return {
        engine: ENGINE, provider: 'none',
        proposable: Object.entries(PROPOSABLE).map(([key, v]) => ({ key, ...v })),
        forbidden: FORBIDDEN_FOR_AGENTS,
        agents: [ORCHESTRATOR, ...AGENTS].map((a) => {
          const s = settings.get(a.key);
          return { ...agentPublic(a), enabled: s?.enabled ?? true, config: { ...(('defaults' in a ? a.defaults : {}) as Record<string, number>), ...(s?.config ?? {}) },
            available: a.tools.some((t) => held.has(t)) };
        }),
      };
    });
  }

  @Patch('ai/agents/:key')
  @RequirePermission('settings.edit')
  @ApiBody({ schema: jsonSchema(SettingsBody) })
  @ApiOperation({ summary: 'Turn an agent on or off for the tenant, or change its thresholds (only the keys it defines).' })
  settings(@Ctx() ctx: RequestContext, @Param('key') key: string, @Body() raw: unknown) {
    const b = parse(SettingsBody, raw);
    const agent = AGENTS.find((a) => a.key === key);
    if (!agent) throw new NotFoundException({ error: 'agent_not_found' });
    const unknown = Object.keys(b.config ?? {}).filter((k) => !(k in agent.defaults));
    if (unknown.length) throw new BadRequestException({ error: 'unknown_setting', keys: unknown });
    return this.db.tx(ctx, async (c) => (await c.query(
      `INSERT INTO sp.ai_agent_settings (agent_key, enabled, config) VALUES ($1, coalesce($2, true), coalesce($3, '{}'::jsonb))
       ON CONFLICT (tenant_id, agent_key) DO UPDATE SET enabled = coalesce($2, sp.ai_agent_settings.enabled),
         config = sp.ai_agent_settings.config || coalesce($3, '{}'::jsonb), updated_by = sp.current_user_id(), updated_at = now()
       RETURNING agent_key, enabled, config`, [key, b.enabled ?? null, b.config ?? null])).rows[0]);
  }

  @Post('ai/runs')
  @RequireAnyScope('ai_council.create')
  @RequireFeature('ai_council')
  @ApiBody({ schema: jsonSchema(RunBody) })
  @ApiOperation({ summary: 'Consult the council (whole tenant, or one project). Agents read only what the requester may see; they record findings and proposals, and execute nothing.' })
  run(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(RunBody, raw);
    if (b.agents?.some((k) => !AGENT_KEYS.includes(k))) throw new BadRequestException({ error: 'agent_not_found' });
    return this.db.tx(ctx, async (c) => {
      if (b.projectId) await requireProject(c, b.projectId, 'projects.view');
      return runCouncil(c, ctx.membershipId!, { projectId: b.projectId ?? undefined, agents: b.agents });
    });
  }

  @Get('ai/runs')
  @RequireAnyScope('ai_council.view')
  @ApiOperation({ summary: 'Recent consultations: one\'s own, or all of them for those who may read the audit log.' })
  runs(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT r.id, r.scope, r.project_id, p.code AS project_code, r.engine, r.agents, r.skipped, r.status, r.findings, r.summary, r.started_at, r.finished_at,
              u.full_name AS requested_by_name
       FROM sp.ai_runs r LEFT JOIN sp.projects p ON p.id = r.project_id JOIN sp.users u ON u.id = r.requested_by
       WHERE r.requested_by = sp.current_user_id() OR sp.has_permission(sp.current_user_id(), 'audit_log.view')
       ORDER BY r.finished_at DESC LIMIT 50`)).rows);
  }

  @Get('ai/findings')
  @RequireAnyScope('ai_council.view')
  @ApiOperation({ summary: 'Findings with their evidence; only those on records the user may see.' })
  findings(@Ctx() ctx: RequestContext, @Query('status') status = 'open', @Query('projectId') projectId?: string, @Query('agent') agent?: string, @Query('severity') severity?: string) {
    return this.db.tx(ctx, async (c) => {
      if (projectId) await requireProject(c, projectId, 'projects.view');
      const rows = (await c.query(
        `${FINDING_SELECT} WHERE ($1 = 'all' OR f.status = $1) AND ($2::uuid IS NULL OR f.project_id = $2) AND ($3::text IS NULL OR f.agent_key = $3)
           AND ($4::text IS NULL OR f.severity = $4)
         ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, f.created_at DESC LIMIT 500`,
        [status, projectId ?? null, agent ?? null, severity ?? null])).rows;
      return this.seeable(c, rows);
    });
  }

  @Get('ai/overview')
  @RequireAnyScope('ai_council.view')
  @ApiOperation({ summary: 'Counts for the dashboard: open findings by severity and approval requests the user can decide.' })
  overview(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const open = await this.seeable(c, (await c.query("SELECT rule, project_id, severity FROM sp.ai_findings WHERE status = 'open'")).rows);
      const pending = (await this.pendingRequests(c)).filter((r) => r.can_decide).length;
      const last = (await c.query('SELECT finished_at, summary FROM sp.ai_runs WHERE requested_by = sp.current_user_id() ORDER BY finished_at DESC LIMIT 1')).rows[0] ?? null;
      return { critical: open.filter((f) => f.severity === 'critical').length, warning: open.filter((f) => f.severity === 'warning').length,
        info: open.filter((f) => f.severity === 'info').length, pendingApprovals: pending, lastRun: last };
    });
  }

  @Post('ai/findings/:id/accept')
  @HttpCode(200)
  @RequireAnyScope('ai_council.create')
  @ApiBody({ schema: jsonSchema(DecideBody) })
  accept(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(DecideBody, raw);
    return this.db.tx(ctx, async (c) => {
      const f = await this.finding(c, id);
      if (f.status !== 'open') throw new ConflictException({ error: 'finding_already_decided', status: f.status });
      await c.query("UPDATE sp.ai_findings SET status = 'accepted', decision_note = $2 WHERE id = $1", [id, b.note ?? null]);
      return { status: 'accepted' };
    });
  }

  @Post('ai/findings/:id/dismiss')
  @HttpCode(200)
  @RequireAnyScope('ai_council.create')
  @ApiBody({ schema: jsonSchema(DecideBody) })
  @ApiOperation({ summary: 'Dismiss a finding. With remember=true the council will not raise it again while its facts stay the same (memory).' })
  dismiss(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(DecideBody, raw);
    return this.db.tx(ctx, async (c) => {
      const f = await this.finding(c, id);
      if (f.status !== 'open') throw new ConflictException({ error: 'finding_already_decided', status: f.status });
      await c.query("UPDATE sp.ai_findings SET status = 'dismissed', decision_note = $2 WHERE id = $1", [id, b.note ?? null]);
      await c.query("UPDATE sp.approval_requests SET status = 'cancelled', decision_note = 'رُفضت الملاحظة / finding dismissed' WHERE finding_id = $1 AND status = 'pending'", [id]);
      if (b.remember) {
        const fp = (await c.query('SELECT fingerprint FROM sp.ai_findings WHERE id = $1', [id])).rows[0].fingerprint;
        await c.query(`INSERT INTO sp.ai_memory (project_id, agent_key, kind, key, content) VALUES ($1,$2,'dismissal',$3,$4) ON CONFLICT DO NOTHING`,
          [f.project_id, f.agent_key, fp, (b.note || f.title_ar).slice(0, 4000)]);
      }
      return { status: 'dismissed' };
    });
  }

  // ---------- memory ----------
  @Get('ai/memory')
  @RequireAnyScope('ai_council.view')
  memory(@Ctx() ctx: RequestContext, @Query('projectId') projectId?: string) {
    return this.db.tx(ctx, async (c) => {
      if (projectId) await requireProject(c, projectId, 'projects.view');
      const rows = (await c.query(
        `SELECT m.id, m.project_id, p.code AS project_code, m.agent_key, m.kind, m.content, m.created_at, m.created_by, u.full_name AS created_by_name
         FROM sp.ai_memory m LEFT JOIN sp.projects p ON p.id = m.project_id JOIN sp.users u ON u.id = m.created_by
         WHERE ($1::uuid IS NULL OR m.project_id = $1) ORDER BY m.created_at DESC LIMIT 300`, [projectId ?? null])).rows;
      const ok = await visible(c, rows.map((r) => ({ perm: r.project_id ? 'projects.view' : 'ai_council.view', projectId: r.project_id })));
      return rows.filter((_, i) => ok[i]);
    });
  }

  @Post('ai/memory')
  @RequireAnyScope('ai_council.create')
  @ApiBody({ schema: jsonSchema(MemoryBody) })
  @ApiOperation({ summary: 'Leave a note for the council, for the tenant or one project (shown with its findings).' })
  remember(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(MemoryBody, raw);
    if (b.agentKey && !AGENT_KEYS.includes(b.agentKey)) throw new BadRequestException({ error: 'agent_not_found' });
    return this.db.tx(ctx, async (c) => {
      if (b.projectId) await requireProject(c, b.projectId, 'projects.view');
      return (await c.query(`INSERT INTO sp.ai_memory (project_id, agent_key, kind, key, content) VALUES ($1,$2,'note',left(md5(random()::text), 16),$3) RETURNING id`,
        [b.projectId ?? null, b.agentKey ?? null, b.content])).rows[0];
    });
  }

  @Delete('ai/memory/:id')
  @HttpCode(200)
  @RequireAnyScope('ai_council.create')
  forget(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const m = (await c.query('SELECT created_by FROM sp.ai_memory WHERE id = $1', [id])).rows[0];
      if (!m) throw new NotFoundException({ error: 'not_found' });
      const admin = (await c.query("SELECT sp.has_permission(sp.current_user_id(), 'settings.edit') ok")).rows[0].ok;
      if (m.created_by !== ctx.userId && !admin) throw new ForbiddenException({ error: 'permission_denied' });
      await c.query('DELETE FROM sp.ai_memory WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---------- human approval workflow ----------
  private async pendingRequests(c: PoolClient, status = 'pending') {
    const rows = (await c.query(
      `SELECT r.id, r.number, r.agent_key, r.action, r.required_permission, r.project_id, p.code AS project_code, p.name AS project_name, r.payload, r.status,
              r.requested_at, r.decided_at, r.decision_note, r.result, u.full_name AS decided_by_name,
              f.id AS finding_id, f.rule, f.severity, f.title_ar, f.title_en, f.detail_ar, f.detail_en, f.evidence
       FROM sp.approval_requests r LEFT JOIN sp.ai_findings f ON f.id = r.finding_id LEFT JOIN sp.projects p ON p.id = r.project_id
       LEFT JOIN sp.users u ON u.id = r.decided_by
       WHERE ($1 = 'all' OR r.status = $1) ORDER BY r.requested_at DESC LIMIT 300`, [status])).rows;
    const seen = await this.seeable(c, rows.map((r) => ({ ...r, rule: r.rule ?? '' })));
    const ok = await visible(c, seen.map((r) => ({ perm: r.required_permission, projectId: r.action === 'draft_reorder_po' ? null : r.project_id })));
    const approver = (await c.query(
      `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id JOIN sp.memberships m ON m.id = ra.membership_id
                      WHERE m.user_id = sp.current_user_id() AND rp.permission_key = 'approvals.approve') ok`)).rows[0].ok;
    return seen.map((r, i) => ({ ...r, can_decide: r.status === 'pending' && approver && ok[i] }));
  }

  @Get('approvals')
  @RequireAnyScope('approvals.view')
  @ApiOperation({ summary: 'Actions proposed by the council, waiting for (or decided by) a person.' })
  approvals(@Ctx() ctx: RequestContext, @Query('status') status = 'pending') {
    return this.db.tx(ctx, (c) => this.pendingRequests(c, status));
  }

  @Post('approvals/:id/approve')
  @HttpCode(200)
  @RequireAnyScope('approvals.approve')
  @ApiBody({ schema: jsonSchema(DecideBody) })
  @ApiOperation({ summary: 'Approve a proposed action: it is executed now, in the approver\'s name and with the approver\'s permissions, and the result is recorded.' })
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(DecideBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT r.*, f.title_ar, f.rule FROM sp.approval_requests r LEFT JOIN sp.ai_findings f ON f.id = r.finding_id WHERE r.id = $1 FOR UPDATE OF r', [id])).rows[0];
      if (!r || !(await this.seeable(c, [{ rule: r.rule ?? '', project_id: r.project_id }])).length) throw new NotFoundException({ error: 'approval_request_not_found' });
      if (r.status !== 'pending') throw new ConflictException({ error: 'approval_already_decided', status: r.status });
      const result = await this.execute(c, r);
      await c.query("UPDATE sp.approval_requests SET status = 'executed', decision_note = $2, result = $3 WHERE id = $1", [id, b.note ?? null, result]);
      if (r.finding_id) await c.query("UPDATE sp.ai_findings SET status = 'accepted', decision_note = $2 WHERE id = $1 AND status = 'open'", [r.finding_id, `اعتُمد الإجراء ${r.number}`]);
      return { status: 'executed', result };
    });
  }

  @Post('approvals/:id/reject')
  @HttpCode(200)
  @RequireAnyScope('approvals.approve')
  @ApiBody({ schema: jsonSchema(RejectBody) })
  reject(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(RejectBody, raw);
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT r.status, r.project_id, f.rule FROM sp.approval_requests r LEFT JOIN sp.ai_findings f ON f.id = r.finding_id WHERE r.id = $1 FOR UPDATE OF r', [id])).rows[0];
      if (!r || !(await this.seeable(c, [{ rule: r.rule ?? '', project_id: r.project_id }])).length) throw new NotFoundException({ error: 'approval_request_not_found' });
      if (r.status !== 'pending') throw new ConflictException({ error: 'approval_already_decided', status: r.status });
      await c.query("UPDATE sp.approval_requests SET status = 'rejected', decision_note = $2 WHERE id = $1", [id, b.note]);
      return { status: 'rejected' };
    });
  }

  /** Performs one proposable action as the approving user. Every check a person would face applies. */
  private async execute(c: PoolClient, r: any): Promise<Record<string, unknown>> {
    const need = async (perm: string, projectId: string | null) => {
      const ok = projectId ? (await c.query('SELECT sp.can_project($1, $2) ok', [perm, projectId])).rows[0].ok
        : (await c.query('SELECT sp.has_permission(sp.current_user_id(), $1) ok', [perm])).rows[0].ok;
      if (!ok) throw new ForbiddenException({ error: 'permission_denied', required: [perm] });
    };
    if (r.action === 'create_task') {
      const p = parse(TaskPayload, r.payload);
      await need('tasks.create', p.projectId);
      const proj = (await c.query("SELECT stage_key, status FROM sp.projects WHERE id = $1", [p.projectId])).rows[0];
      if (!proj || proj.status !== 'active') throw new ConflictException({ error: 'project_not_active' });
      const t = (await c.query(
        `INSERT INTO sp.tasks (project_id, stage_key, title, description, priority, due_date) VALUES ($1,$2,$3,$4,$5, sp.today() + $6::int) RETURNING id`,
        [p.projectId, proj.stage_key, p.title, `مقترحة من المجلس الاستشاري (${r.number})${r.title_ar ? `: ${r.title_ar}` : ''}`, p.priority, p.dueInDays])).rows[0];
      return { entity: 'tasks', id: t.id, projectId: p.projectId };
    }
    if (r.action === 'draft_reorder_po') {
      const p = parse(ReorderPayload, r.payload);
      await need('purchase_orders.create', null);
      const sup = (await c.query("SELECT 1 FROM sp.contacts WHERE id = $1 AND kind = 'supplier' AND is_active", [p.supplierId])).rows[0];
      if (!sup) throw new ConflictException({ error: 'supplier_not_found' });
      const number = (await c.query("SELECT sp.next_number('purchase_order', 'PO') n")).rows[0].n;
      const po = (await c.query(`INSERT INTO sp.purchase_orders (number, supplier_contact_id, warehouse_id, notes) VALUES ($1,$2,$3,$4) RETURNING id, number`,
        [number, p.supplierId, p.warehouseId, `إعادة طلب مقترحة من المجلس الاستشاري (${r.number}) — مسودة تحتاج اعتماداً`])).rows[0];
      let n = 0;
      for (const l of p.lines) {
        const ins = await c.query(
          `INSERT INTO sp.purchase_order_lines (po_id, sort, item_id, description, quantity, unit, unit_cost, vat_rate)
           SELECT $1, $2, i.id, i.name_ar || ' (' || i.sku || ')', $3, i.unit, coalesce(i.cost_price, 0), i.vat_rate FROM sp.items i WHERE i.id = $4 AND i.is_active`,
          [po.id, n++, l.quantity, l.itemId]);
        if (!ins.rowCount) throw new ConflictException({ error: 'item_not_found' });
      }
      return { entity: 'purchase_orders', id: po.id, number: po.number, status: 'draft' };
    }
    if (r.action === 'send_client_reminder') {
      const p = parse(ReminderPayload, r.payload);
      await need('contacts.edit', null);
      const m = (await c.query("INSERT INTO sp.portal_messages (contact_id, project_id, direction, body) VALUES ($1,$2,'to_contact',$3) RETURNING id",
        [p.contactId, p.projectId ?? null, p.body])).rows[0];
      return { entity: 'portal_messages', id: m.id, contactId: p.contactId };
    }
    throw new BadRequestException({ error: 'action_not_allowed' });
  }
}
