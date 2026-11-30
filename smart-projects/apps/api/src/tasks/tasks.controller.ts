import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { badRequest, jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';

const STATUS = ['todo', 'in_progress', 'review', 'done', 'blocked'] as const;
const date = z.iso.date();
const TaskBody = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(4000).optional().nullable(),
  status: z.enum(STATUS).default('todo'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  stageKey: z.string().max(60).optional().nullable(),
  assigneeMembershipId: z.uuid().optional().nullable(),
  startDate: date.optional().nullable(),
  dueDate: date.optional().nullable(),
  estimatedHours: z.number().nonnegative().max(10000).optional().nullable(),
  progress: z.number().int().min(0).max(100).default(0),
});
const TaskPatch = TaskBody.partial();
const MoveBody = z.object({ status: z.enum(STATUS), sortOrder: z.number().finite() });
const DepBody = z.object({ dependsOnId: z.uuid() });
const MyQuery = z.object({ includeDone: z.enum(['true', 'false']).default('false') });

const COLS: Record<string, string> = {
  title: 'title', description: 'description', status: 'status', priority: 'priority', stageKey: 'stage_key',
  assigneeMembershipId: 'assignee_membership_id', startDate: 'start_date', dueDate: 'due_date',
  estimatedHours: 'estimated_hours', progress: 'progress',
};
/** What an assignee without tasks.edit may change on their own task. */
const ASSIGNEE_FIELDS = new Set(['status', 'progress']);

const TASK_SELECT = `
  SELECT t.*, u.full_name AS assignee_name,
         coalesce((SELECT array_agg(d.depends_on_id) FROM sp.task_dependencies d WHERE d.task_id = t.id), '{}') AS depends_on,
         (t.status <> 'done' AND t.due_date < sp.today()) AS overdue
  FROM sp.tasks t LEFT JOIN sp.memberships m ON m.id = t.assignee_membership_id LEFT JOIN sp.users u ON u.id = m.user_id`;

@ApiTags('tasks')
@Controller()
export class TasksController {
  constructor(private readonly db: Db) {}

  private async loadTask(c: PoolClient, id: string) {
    const t = (await c.query('SELECT id, project_id, assignee_membership_id FROM sp.tasks WHERE id = $1', [id])).rows[0];
    if (!t) throw new NotFoundException({ error: 'task_not_found' });
    return t as { id: string; project_id: string; assignee_membership_id: string | null };
  }

  /** tasks.edit on the project, or — for status/progress only — being the task's assignee. */
  private async requireTaskEdit(c: PoolClient, ctx: RequestContext, task: { project_id: string; assignee_membership_id: string | null }, fields: string[]) {
    await requireProject(c, task.project_id, 'projects.view', 'tasks.view');
    if ((await c.query("SELECT sp.can_project('tasks.edit', $1) ok", [task.project_id])).rows[0].ok) return;
    const own = task.assignee_membership_id === ctx.membershipId;
    if (own && fields.every((f) => ASSIGNEE_FIELDS.has(f))) return;
    throw new ForbiddenException({ error: 'permission_denied', required: ['tasks.edit'], ...(own ? { allowedFields: [...ASSIGNEE_FIELDS] } : {}) });
  }

  private async checkAssignee(c: PoolClient, id?: string | null) {
    if (id && !(await c.query("SELECT 1 FROM sp.memberships WHERE id = $1 AND kind = 'staff' AND is_active", [id])).rowCount) {
      throw badRequest('assignee_not_found');
    }
  }

  @Get('projects/:id/tasks')
  @RequireAnyScope('projects.view', 'tasks.view')
  @ApiOperation({ summary: 'All tasks of a project with dependencies (Kanban and Gantt data).' })
  list(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'projects.view', 'tasks.view');
      return (await c.query(`${TASK_SELECT} WHERE t.project_id = $1 ORDER BY t.sort_order, t.created_at`, [projectId])).rows;
    });
  }

  @Post('projects/:id/tasks')
  @RequireAnyScope('tasks.create')
  @ApiBody({ schema: jsonSchema(TaskBody) })
  create(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(TaskBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'tasks.create');
      await this.checkAssignee(c, b.assigneeMembershipId);
      const keys = Object.keys(COLS) as (keyof typeof b)[];
      const id = (await c.query(
        `INSERT INTO sp.tasks (project_id, ${keys.map((k) => COLS[k]).join(', ')})
         VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
        [projectId, ...keys.map((k) => b[k] ?? null)])).rows[0].id;
      return (await c.query(`${TASK_SELECT} WHERE t.id = $1`, [id])).rows[0];
    });
  }

  @Patch('tasks/:id')
  @RequireAnyScope('tasks.edit', 'tasks.view', 'projects.view')
  @ApiOperation({ summary: 'Update a task. Assignees without tasks.edit may change only status and progress of their own tasks.' })
  @ApiBody({ schema: jsonSchema(TaskPatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(TaskPatch, raw);
    const fields = Object.keys(COLS).filter((k) => k in body);
    return this.db.tx(ctx, async (c) => {
      const task = await this.loadTask(c, id);
      await this.requireTaskEdit(c, ctx, task, fields);
      if ('assigneeMembershipId' in body) await this.checkAssignee(c, b.assigneeMembershipId);
      const sets = fields.map((k, i) => `${COLS[k]} = $${i + 2}`);
      if (sets.length) await c.query(`UPDATE sp.tasks SET ${sets.join(', ')} WHERE id = $1`, [id, ...fields.map((k) => (b as any)[k] ?? null)]);
      return (await c.query(`${TASK_SELECT} WHERE t.id = $1`, [id])).rows[0];
    });
  }

  @Post('tasks/:id/move')
  @HttpCode(200)
  @RequireAnyScope('tasks.edit', 'tasks.view', 'projects.view')
  @ApiOperation({ summary: 'Kanban move: new column (status) and position (sortOrder between its neighbours).' })
  @ApiBody({ schema: jsonSchema(MoveBody) })
  move(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(MoveBody, raw);
    return this.db.tx(ctx, async (c) => {
      const task = await this.loadTask(c, id);
      await this.requireTaskEdit(c, ctx, task, ['status']);
      await c.query('UPDATE sp.tasks SET status = $2, sort_order = $3 WHERE id = $1', [id, b.status, b.sortOrder]);
      return (await c.query(`${TASK_SELECT} WHERE t.id = $1`, [id])).rows[0];
    });
  }

  @Delete('tasks/:id')
  @HttpCode(200)
  @RequireAnyScope('tasks.delete')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const task = await this.loadTask(c, id);
      await requireProject(c, task.project_id, 'tasks.delete');
      await c.query('DELETE FROM sp.tasks WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  @Post('tasks/:id/dependencies')
  @RequireAnyScope('tasks.edit')
  @ApiOperation({ summary: 'This task starts after another finishes. Cycles and cross-project links are rejected (422).' })
  @ApiBody({ schema: jsonSchema(DepBody) })
  addDependency(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(DepBody, raw);
    return this.db.tx(ctx, async (c) => {
      const task = await this.loadTask(c, id);
      await requireProject(c, task.project_id, 'tasks.edit');
      await this.loadTask(c, b.dependsOnId);
      await c.query('INSERT INTO sp.task_dependencies (task_id, depends_on_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, b.dependsOnId]);
      return { taskId: id, dependsOnId: b.dependsOnId };
    });
  }

  @Delete('tasks/:id/dependencies/:dependsOnId')
  @HttpCode(200)
  @RequireAnyScope('tasks.edit')
  removeDependency(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('dependsOnId', ParseUUIDPipe) dep: string) {
    return this.db.tx(ctx, async (c) => {
      const task = await this.loadTask(c, id);
      await requireProject(c, task.project_id, 'tasks.edit');
      await c.query('DELETE FROM sp.task_dependencies WHERE task_id = $1 AND depends_on_id = $2', [id, dep]);
      return { status: 'ok' };
    });
  }

  @Get('my-tasks')
  @ApiOperation({ summary: 'Tasks assigned to the current user, across projects they can see.' })
  mine(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(MyQuery, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT x.*, p.code AS project_code, p.name AS project_name FROM (${TASK_SELECT}) x
       JOIN sp.projects p ON p.id = x.project_id
       WHERE x.assignee_membership_id = $1 AND ($2 OR x.status <> 'done')
         AND (p.id IN (SELECT sp.visible_projects('projects.view')) OR p.id IN (SELECT sp.visible_projects('tasks.view')))
       ORDER BY x.due_date NULLS LAST, x.priority = 'urgent' DESC, x.created_at`, [ctx.membershipId, q.includeDone === 'true'])).rows);
  }
}
