import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Ctx, Public, RequestContext, RequirePermission } from '../auth/context';
import { Db } from '../db/db.service';

@ApiTags('dashboard')
@Controller()
export class DashboardController {
  constructor(private readonly db: Db) {}

  @Get('dashboard/summary')
  @RequirePermission('dashboard.view')
  @ApiOperation({ summary: 'Live counts for the tenant. Sections the user may not see are omitted.' })
  summary(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const can = async (k: string) => (await c.query('SELECT sp.has_permission($1,$2) ok', [ctx.userId, k])).rows[0].ok as boolean;
      const out: Record<string, unknown> = {};
      out.organisation = (await c.query(
        `SELECT (SELECT count(*) FROM sp.companies)::int companies, (SELECT count(*) FROM sp.branches)::int branches,
                (SELECT count(*) FROM sp.memberships WHERE is_active AND kind = 'staff')::int active_staff,
                (SELECT count(*) FROM sp.project_types WHERE is_active)::int project_types`)).rows[0];
      if (await can('projects.view')) {
        out.projectsByStatus = (await c.query('SELECT status, count(*)::int n FROM sp.projects GROUP BY status ORDER BY status')).rows;
      }
      if (await can('audit_log.view')) {
        out.recentActivity = (await c.query(
          `SELECT a.id, a.occurred_at, a.action, a.entity, u.full_name AS actor_name
           FROM sp.audit_log a LEFT JOIN sp.users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 8`)).rows;
      }
      return out;
    });
  }

  @Public()
  @Get('health')
  async health() {
    await this.db.query('SELECT 1');
    return { status: 'ok' };
  }
}
