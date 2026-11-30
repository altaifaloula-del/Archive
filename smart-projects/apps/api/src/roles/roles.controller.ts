import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

const Permissions = z.array(z.string().regex(/^[a-z_]+\.(view|create|edit|delete|approve|export)$/)).max(200);
const RoleBody = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/),
  nameAr: z.string().trim().min(2).max(80),
  nameEn: z.string().trim().min(2).max(80),
  permissions: Permissions.default([]),
});
const PermBody = z.object({ permissions: Permissions });

@ApiTags('roles')
@Controller()
export class RolesController {
  constructor(private readonly db: Db) {}

  @Get('permissions')
  @RequirePermission('roles.view')
  catalogue(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query('SELECT key, module, action FROM sp.permissions ORDER BY module, key')).rows);
  }

  @Get('roles')
  @RequirePermission('roles.view', 'users.view')
  list(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT r.id, r.key, r.name_ar, r.name_en, r.is_system,
              coalesce(array_agg(rp.permission_key ORDER BY rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}') AS permissions,
              (SELECT count(*)::int FROM sp.role_assignments ra WHERE ra.role_id = r.id) AS assignments
       FROM sp.roles r LEFT JOIN sp.role_permissions rp ON rp.role_id = r.id
       LEFT JOIN sp.system_roles s ON s.key = r.key
       GROUP BY r.id, s.sort ORDER BY r.is_system DESC, s.sort, r.key`)).rows);
  }

  @Post('roles')
  @RequirePermission('roles.create')
  @ApiBody({ schema: jsonSchema(RoleBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(RoleBody, raw);
    return this.db.tx(ctx, async (c) => {
      const role = (await c.query('INSERT INTO sp.roles (key, name_ar, name_en) VALUES ($1,$2,$3) RETURNING *', [b.key, b.nameAr, b.nameEn])).rows[0];
      await c.query('INSERT INTO sp.role_permissions (role_id, permission_key) SELECT $1, unnest($2::text[])', [role.id, [...new Set(b.permissions)]]);
      return { ...role, permissions: b.permissions };
    });
  }

  @Put('roles/:id/permissions')
  @RequirePermission('roles.edit')
  @ApiBody({ schema: jsonSchema(PermBody) })
  setPermissions(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const { permissions } = parse(PermBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.roles WHERE id = $1', [id])).rowCount) throw new NotFoundException();
      // System roles are rejected by a database trigger (403).
      await c.query('DELETE FROM sp.role_permissions WHERE role_id = $1 AND NOT (permission_key = ANY($2))', [id, permissions]);
      await c.query(`INSERT INTO sp.role_permissions (role_id, permission_key) SELECT $1, unnest($2::text[])
                     ON CONFLICT DO NOTHING`, [id, [...new Set(permissions)]]);
      return { id, permissions: [...new Set(permissions)].sort() };
    });
  }

  @Delete('roles/:id')
  @HttpCode(200)
  @RequirePermission('roles.delete')
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    // Fails with 409 while the role is still assigned, 403 for system roles.
    const n = await this.db.tx(ctx, async (c) => (await c.query('DELETE FROM sp.roles WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException();
    return { status: 'ok' };
  }
}
