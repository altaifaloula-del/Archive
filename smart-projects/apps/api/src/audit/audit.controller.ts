import { Controller, Get, Query } from '@nestjs/common';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequirePermission } from '../auth/context';
import { parse } from '../common/http';
import { Db } from '../db/db.service';

const Q = z.object({
  entity: z.string().regex(/^[a-z_]+$/).optional(),
  entityId: z.uuid().optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@ApiTags('audit')
@Controller('audit-log')
export class AuditController {
  constructor(private readonly db: Db) {}

  @Get()
  @RequirePermission('audit_log.view')
  @ApiQuery({ name: 'entity', required: false }) @ApiQuery({ name: 'entityId', required: false })
  @ApiQuery({ name: 'before', required: false, description: 'id cursor for the next page' })
  @ApiQuery({ name: 'limit', required: false })
  async list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(Q, raw);
    const rows = await this.db.tx(ctx, async (c) => (await c.query(
      `SELECT a.id, a.occurred_at, a.actor_kind, a.actor_user_id, u.full_name AS actor_name, a.action, a.entity, a.entity_id, a.before, a.after
       FROM sp.audit_log a LEFT JOIN sp.users u ON u.id = a.actor_user_id
       WHERE ($1::text IS NULL OR a.entity = $1) AND ($2::uuid IS NULL OR a.entity_id = $2) AND ($3::bigint IS NULL OR a.id < $3)
       ORDER BY a.id DESC LIMIT $4`, [q.entity ?? null, q.entityId ?? null, q.before ?? null, q.limit])).rows);
    return { items: rows, next: rows.length === q.limit ? rows[rows.length - 1].id : null };
  }
}
