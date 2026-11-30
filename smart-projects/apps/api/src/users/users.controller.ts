import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { PasswordPolicy } from '../common/policy';
import { Ctx, RequestContext, RequirePermission } from '../auth/context';
import { hashPassword, temporaryPassword } from '../common/crypto';
import { badRequest, jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

const Scope = z.object({
  roleId: z.uuid(),
  scopeType: z.enum(['tenant', 'company', 'branch', 'project']),
  scopeId: z.uuid().nullable().optional(),
}).refine((s) => (s.scopeType === 'tenant') === !s.scopeId, { message: 'scopeId is required unless scopeType is tenant' });

const InviteBody = z.object({
  email: z.email().max(254),
  fullName: z.string().trim().min(2).max(120),
  initialPassword: PasswordPolicy.optional(),
  role: Scope.optional(),
});
const MemberPatch = z.object({ isActive: z.boolean() });

const SCOPE_TABLE = { company: 'companies', branch: 'branches', project: 'projects' } as const;

@ApiTags('users')
@Controller()
export class UsersController {
  constructor(private readonly db: Db) {}

  /** Inserts an assignment after checking the scope target exists in this tenant (RLS hides other tenants). */
  private async assign(c: PoolClient, ctx: RequestContext, membershipId: string, s: z.infer<typeof Scope>) {
    if (s.scopeType !== 'tenant') {
      const found = (await c.query(`SELECT 1 FROM sp.${SCOPE_TABLE[s.scopeType]} WHERE id = $1`, [s.scopeId])).rowCount;
      if (!found) throw badRequest('scope_not_found');
    }
    return (await c.query(
      `INSERT INTO sp.role_assignments (membership_id, role_id, scope_type, scope_id, granted_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`, [membershipId, s.roleId, s.scopeType, s.scopeId ?? null, ctx.userId])).rows[0];
  }

  @Get('users')
  @RequirePermission('users.view')
  list(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT m.id AS membership_id, u.id AS user_id, u.email, u.full_name, u.mfa_enabled, m.kind, m.is_active, m.created_at,
              coalesce(json_agg(json_build_object('id', ra.id, 'roleId', r.id, 'roleKey', r.key, 'nameAr', r.name_ar,
                       'nameEn', r.name_en, 'scopeType', ra.scope_type, 'scopeId', ra.scope_id)
                       ORDER BY r.key) FILTER (WHERE ra.id IS NOT NULL), '[]') AS roles
       FROM sp.memberships m
       JOIN sp.users u ON u.id = m.user_id
       LEFT JOIN sp.role_assignments ra ON ra.membership_id = m.id
       LEFT JOIN sp.roles r ON r.id = ra.role_id
       GROUP BY m.id, u.id ORDER BY m.created_at`)).rows);
  }

  @Post('users')
  @RequirePermission('users.create')
  @ApiOperation({
    summary: 'Invite a user. A new account gets a one-time password (returned once). '
      + 'An e-mail that already has an account elsewhere is linked unchanged and keeps its own password.',
  })
  @ApiBody({ schema: jsonSchema(InviteBody) })
  async invite(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(InviteBody, raw);
    const password = b.initialPassword ?? temporaryPassword();
    const hash = await hashPassword(password);
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query('SELECT * FROM sp.invite_user($1,$2,$3)', [b.email, b.fullName, hash])).rows[0];
      if (b.role) await this.assign(c, ctx, r.membership_id, b.role);
      return {
        membershipId: r.membership_id, userId: r.user_id, existingAccount: r.existing_account,
        // Shown once so the administrator can hand it over; never stored in plain text.
        temporaryPassword: r.existing_account || b.initialPassword ? undefined : password,
      };
    });
  }

  @Patch('users/:membershipId')
  @RequirePermission('users.edit')
  @ApiBody({ schema: jsonSchema(MemberPatch) })
  async update(@Ctx() ctx: RequestContext, @Param('membershipId', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(MemberPatch, raw);
    if (id === ctx.membershipId && !b.isActive) throw badRequest('cannot_deactivate_self');
    const row = await this.db.tx(ctx, async (c) =>
      (await c.query('UPDATE sp.memberships SET is_active = $2 WHERE id = $1 RETURNING id, is_active', [id, b.isActive])).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Post('users/:membershipId/roles')
  @RequirePermission('users.edit')
  @ApiBody({ schema: jsonSchema(Scope) })
  async addRole(@Ctx() ctx: RequestContext, @Param('membershipId', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const s = parse(Scope, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.memberships WHERE id = $1', [id])).rowCount) throw new NotFoundException();
      return this.assign(c, ctx, id, s);
    });
  }

  @Delete('role-assignments/:id')
  @HttpCode(200)
  @RequirePermission('users.edit')
  async removeRole(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const n = await this.db.tx(ctx, async (c) => (await c.query('DELETE FROM sp.role_assignments WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException();
    return { status: 'ok' };
  }
}
