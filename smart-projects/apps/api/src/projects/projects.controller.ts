import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { ObjectSchema, validateCustomFields } from '../common/custom-fields';
import { badRequest, jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { projectRights, requireProject } from './access';

const date = z.iso.date();
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const ProjectBody = z.object({
  name: z.string().trim().min(2).max(200),
  projectTypeId: z.uuid(),
  branchId: z.uuid(),
  clientContactId: z.uuid().optional().nullable(),
  managerMembershipId: z.uuid().optional().nullable(),
  description: optText(4000),
  siteCity: optText(80),
  siteAddress: optText(300),
  startDate: date.optional().nullable(),
  dueDate: date.optional().nullable(),
  budget: z.number().nonnegative().max(1e13).optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).default({}),
});
const ProjectPatch = ProjectBody.omit({ projectTypeId: true, branchId: true }).partial();
const StageBody = z.object({ stageKey: z.string().min(1).max(60), note: z.string().trim().max(1000).optional() });
const StatusBody = z.object({ status: z.enum(['active', 'on_hold', 'closed', 'cancelled']), note: z.string().trim().max(1000).optional() });
const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'on_hold', 'closed', 'cancelled']).optional(),
  stage: z.string().max(60).optional(),
  typeId: z.uuid().optional(),
  late: z.enum(['true', 'false']).optional(),
});

const PATCH_COLS: Record<string, string> = {
  name: 'name', clientContactId: 'client_contact_id', managerMembershipId: 'manager_membership_id', description: 'description',
  siteCity: 'site_city', siteAddress: 'site_address', startDate: 'start_date', dueDate: 'due_date', budget: 'budget', customFields: 'custom_fields',
};

/** Progress = average task progress weighted by estimated hours (1 hour when not estimated). */
const PROGRESS_SQL = `(SELECT coalesce(round(sum(t.progress * coalesce(t.estimated_hours, 1)) / nullif(sum(coalesce(t.estimated_hours, 1)), 0)), 0)::int
                       FROM sp.tasks t WHERE t.project_id = p.id)`;

@ApiTags('projects')
@Controller()
export class ProjectsController {
  constructor(private readonly db: Db) {}

  private async checkRefs(c: PoolClient, b: { managerMembershipId?: string | null; clientContactId?: string | null }) {
    if (b.managerMembershipId && !(await c.query(
      "SELECT 1 FROM sp.memberships WHERE id = $1 AND kind = 'staff' AND is_active", [b.managerMembershipId])).rowCount) {
      throw badRequest('manager_not_found');
    }
    if (b.clientContactId && !(await c.query('SELECT 1 FROM sp.contacts WHERE id = $1', [b.clientContactId])).rowCount) {
      throw badRequest('client_not_found');
    }
  }

  private async checkCustomFields(c: PoolClient, typeId: string, fields: unknown) {
    const schema = (await c.query('SELECT custom_fields_schema FROM sp.project_types WHERE id = $1 AND is_active', [typeId])).rows[0];
    if (!schema) throw badRequest('project_type_not_found');
    const issues = validateCustomFields(schema.custom_fields_schema as ObjectSchema, fields);
    if (issues.length) throw new BadRequestException({ error: 'validation_failed', issues });
  }

  @Get('projects')
  @RequireAnyScope('projects.view')
  @ApiOperation({ summary: 'Projects visible to the user (tenant-wide, or within their company/branch/project scopes).' })
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT p.id, p.code, p.name, p.status, p.stage_key, p.start_date, p.due_date, p.budget, p.site_city, p.created_at,
              pt.key AS type_key, pt.name_ar AS type_name_ar, pt.name_en AS type_name_en,
              (SELECT s FROM jsonb_array_elements(pt.default_stages) s WHERE s->>'key' = p.stage_key) AS stage,
              ct.name AS client_name, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, mu.full_name AS manager_name,
              ${PROGRESS_SQL} AS progress,
              (p.status = 'active' AND p.due_date < sp.today()) AS late,
              (SELECT count(*)::int FROM sp.tasks t WHERE t.project_id = p.id AND t.status <> 'done') AS open_tasks
       FROM sp.projects p
       JOIN sp.project_types pt ON pt.id = p.project_type_id
       JOIN sp.branches b ON b.id = p.branch_id
       LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id
       LEFT JOIN sp.memberships mm ON mm.id = p.manager_membership_id LEFT JOIN sp.users mu ON mu.id = mm.user_id
       WHERE p.id IN (SELECT sp.visible_projects('projects.view'))
         AND ($1::text IS NULL OR (p.code || ' ' || p.name || ' ' || coalesce(ct.name, '')) ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR p.status = $2) AND ($3::text IS NULL OR p.stage_key = $3)
         AND ($4::uuid IS NULL OR p.project_type_id = $4)
         AND ($5::boolean IS NULL OR (p.status = 'active' AND p.due_date < sp.today()) = $5)
       ORDER BY p.created_at DESC LIMIT 500`,
      [q.q || null, q.status ?? null, q.stage ?? null, q.typeId ?? null, q.late ? q.late === 'true' : null])).rows);
  }

  @Post('projects')
  @RequireAnyScope('projects.create')
  @ApiOperation({ summary: 'Create a project. The code (P-YYYY-NNNN) and first sector stage are assigned automatically.' })
  @ApiBody({ schema: jsonSchema(ProjectBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(ProjectBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query("SELECT sp.can_branch('projects.create', $1) ok", [b.branchId])).rows[0].ok) {
        throw new ForbiddenException({ error: 'permission_denied', required: ['projects.create'] });
      }
      await this.checkRefs(c, b);
      await this.checkCustomFields(c, b.projectTypeId, b.customFields);
      return (await c.query(
        `INSERT INTO sp.projects (name, project_type_id, branch_id, client_contact_id, manager_membership_id, description,
                                  site_city, site_address, start_date, due_date, budget, custom_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [b.name, b.projectTypeId, b.branchId, b.clientContactId ?? null, b.managerMembershipId ?? null, b.description,
          b.siteCity, b.siteAddress, b.startDate ?? null, b.dueDate ?? null, b.budget ?? null, b.customFields])).rows[0];
    });
  }

  @Get('projects/:id')
  @RequireAnyScope('projects.view', 'tasks.view')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, id, 'projects.view', 'tasks.view');
      const project = (await c.query(
        `SELECT p.*, ${PROGRESS_SQL} AS progress, (p.status = 'active' AND p.due_date < sp.today()) AS late,
                json_build_object('id', pt.id, 'key', pt.key, 'name_ar', pt.name_ar, 'name_en', pt.name_en,
                                  'stages', pt.default_stages, 'schema', pt.custom_fields_schema) AS type,
                json_build_object('id', b.id, 'code', b.code, 'name_ar', b.name_ar, 'name_en', b.name_en) AS branch,
                CASE WHEN ct.id IS NOT NULL THEN json_build_object('id', ct.id, 'name', ct.name, 'phone', ct.phone, 'email', ct.email) END AS client,
                CASE WHEN mm.id IS NOT NULL THEN json_build_object('membership_id', mm.id, 'full_name', mu.full_name) END AS manager
         FROM sp.projects p JOIN sp.project_types pt ON pt.id = p.project_type_id JOIN sp.branches b ON b.id = p.branch_id
         LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id
         LEFT JOIN sp.memberships mm ON mm.id = p.manager_membership_id LEFT JOIN sp.users mu ON mu.id = mm.user_id
         WHERE p.id = $1`, [id])).rows[0];
      const history = (await c.query(
        `SELECT h.id, h.from_stage, h.to_stage, h.from_status, h.to_status, h.note, h.changed_at, u.full_name AS changed_by_name
         FROM sp.project_stage_history h LEFT JOIN sp.users u ON u.id = h.changed_by WHERE h.project_id = $1 ORDER BY h.id DESC`, [id])).rows;
      const taskStats = (await c.query(
        `SELECT count(*)::int total, count(*) FILTER (WHERE status = 'done')::int done,
                count(*) FILTER (WHERE status <> 'done' AND due_date < sp.today())::int overdue,
                count(*) FILTER (WHERE status = 'blocked')::int blocked
         FROM sp.tasks WHERE project_id = $1`, [id])).rows[0];
      return { ...project, history, taskStats, rights: await projectRights(c, id) };
    });
  }

  @Patch('projects/:id')
  @RequireAnyScope('projects.edit')
  @ApiBody({ schema: jsonSchema(ProjectPatch) })
  async update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(ProjectPatch, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, id, 'projects.edit');
      await this.checkRefs(c, b);
      if ('customFields' in body) {
        const typeId = (await c.query('SELECT project_type_id FROM sp.projects WHERE id = $1', [id])).rows[0].project_type_id;
        await this.checkCustomFields(c, typeId, b.customFields);
      }
      const sets: string[] = []; const vals: unknown[] = [id];
      for (const [k, col] of Object.entries(PATCH_COLS)) {
        if (k in body) { vals.push((b as any)[k] ?? (k === 'customFields' ? {} : null)); sets.push(`${col} = $${vals.length}`); }
      }
      if (sets.length) await c.query(`UPDATE sp.projects SET ${sets.join(', ')} WHERE id = $1`, vals);
      return (await c.query('SELECT * FROM sp.projects WHERE id = $1', [id])).rows[0];
    });
  }

  @Post('projects/:id/stage')
  @HttpCode(200)
  @RequireAnyScope('projects.edit')
  @ApiOperation({ summary: 'Move the project to another stage of its sector (recorded in the stage history).' })
  @ApiBody({ schema: jsonSchema(StageBody) })
  stage(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(StageBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, id, 'projects.edit');
      const p = (await c.query('SELECT status FROM sp.projects WHERE id = $1', [id])).rows[0];
      if (p.status !== 'active') throw badRequest('project_not_active');
      await c.query("SELECT set_config('app.change_note', $1, true)", [b.note ?? '']);
      return (await c.query('UPDATE sp.projects SET stage_key = $2 WHERE id = $1 RETURNING id, stage_key', [id, b.stageKey])).rows[0];
    });
  }

  @Post('projects/:id/status')
  @HttpCode(200)
  @RequireAnyScope('projects.edit', 'projects.approve')
  @ApiOperation({ summary: 'Put on hold / resume (projects.edit). Close, cancel or reopen a closed project: projects.approve only.' })
  @ApiBody({ schema: jsonSchema(StatusBody) })
  status(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(StatusBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, id, 'projects.edit', 'projects.approve');
      const current = (await c.query('SELECT status FROM sp.projects WHERE id = $1', [id])).rows[0].status as string;
      const final = (s: string) => s === 'closed' || s === 'cancelled';
      const needsApproval = final(b.status) || final(current);
      await requireProject(c, id, needsApproval ? 'projects.approve' : 'projects.edit');
      await c.query("SELECT set_config('app.change_note', $1, true)", [b.note ?? '']);
      return (await c.query('UPDATE sp.projects SET status = $2 WHERE id = $1 RETURNING id, status, closed_at', [id, b.status])).rows[0];
    });
  }

  @Get('lookup/members')
  @RequireAnyScope('projects.view', 'tasks.view')
  @ApiOperation({ summary: 'Active staff, for choosing a project manager or task assignee.' })
  members(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT m.id AS membership_id, u.full_name FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id
       WHERE m.kind = 'staff' AND m.is_active AND u.is_active ORDER BY u.full_name`)).rows);
  }

  @Get('lookup/project-setup')
  @RequireAnyScope('projects.create')
  @ApiOperation({ summary: 'Branches where the user may create projects, and active project types.' })
  setup(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => ({
      branches: (await c.query(
        `SELECT b.id, b.code, b.name_ar, b.name_en FROM sp.branches b WHERE sp.can_branch('projects.create', b.id) ORDER BY b.code`)).rows,
      types: (await c.query(
        `SELECT id, key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.project_types WHERE is_active
         ORDER BY key = 'general', name_en`)).rows,
    }));
  }
}

