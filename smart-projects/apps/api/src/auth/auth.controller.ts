import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { z } from 'zod';
import { decryptSecret, encryptSecret, hashPassword, randomToken, sha256, verifyPassword } from '../common/crypto';
import { badRequest, jsonSchema, parse } from '../common/http';
import { PasswordPolicy } from '../common/policy';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../common/totp';
import { config } from '../config';
import { Db } from '../db/db.service';
import { AllowPortal, Ctx, Public, RequestContext } from './context';


const LoginBody = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
  tenantId: z.uuid().optional(),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});
const SwitchBody = z.object({ tenantId: z.uuid() });
const ProfileBody = z.object({ fullName: z.string().trim().min(2).max(120).optional(), locale: z.enum(['ar', 'en']).optional() });
const PasswordBody = z.object({ currentPassword: z.string().min(1), newPassword: PasswordPolicy });
const CodeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const DisableMfaBody = z.object({ code: z.string().regex(/^\d{6}$/), password: z.string().min(1) });

const loginLimit = { default: { limit: () => config.loginRateLimit, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly db: Db) {}

  private setCookie(res: Response, token: string) {
    res.cookie(config.sessionCookie, token, {
      httpOnly: true, sameSite: 'lax', secure: config.production, path: '/',
      maxAge: config.sessionTtlHours * 3600_000,
    });
  }

  private async openSession(req: Request, res: Response, userId: string, tenantId: string) {
    const token = randomToken();
    await this.db.query('SELECT sp.session_create($1,$2,$3,$4,$5,$6::interval)',
      [userId, tenantId, sha256(token), req.ip ?? null, req.get('user-agent') ?? null, `${config.sessionTtlHours} hours`]);
    await this.db.tx({ tenantId, userId }, (c) =>
      c.query("INSERT INTO sp.audit_log (action, entity, entity_id, after) VALUES ('login','users',$1,$2)",
        [userId, { ip: req.ip ?? null }]));
    this.setCookie(res, token);
  }

  @Public()
  @Throttle(loginLimit)
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Log in. May answer mfa_required or select_tenant before a session is opened.' })
  @ApiBody({ schema: jsonSchema(LoginBody) })
  async login(@Body() raw: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const b = parse(LoginBody, raw);
    const ip = req.ip ?? null;
    const record = (user: string | null, tenant: string | null, outcome: string) =>
      this.db.query('SELECT sp.auth_record($1,$2,$3,$4,$5)', [b.email, user, tenant, outcome, ip]);
    const fail = () => new UnauthorizedException({ error: 'invalid_credentials' });

    const { rows } = await this.db.query('SELECT * FROM sp.auth_lookup($1)', [b.email]);
    if (!rows.length) {
      await verifyPassword(b.password, null); // equalise timing
      await record(null, null, 'unknown_user');
      throw fail();
    }
    const u = rows[0];
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await record(u.user_id, null, 'locked');
      throw new UnauthorizedException({ error: 'account_locked', retryAfter: u.locked_until });
    }
    if (!(await verifyPassword(b.password, u.password_hash))) {
      await record(u.user_id, null, 'bad_password');
      throw fail();
    }
    if (u.mfa_enabled) {
      if (!b.totpCode) {
        await record(u.user_id, null, 'mfa_required');
        return { status: 'mfa_required' };
      }
      if (!verifyTotp(decryptSecret(u.mfa_secret_enc, config.secretKey), b.totpCode)) {
        await record(u.user_id, null, 'bad_mfa');
        throw new UnauthorizedException({ error: 'invalid_mfa_code' });
      }
    }
    const tenants = rows.map((r) => ({ id: r.tenant_id as string, name: r.tenant_name as string }));
    let tenantId = b.tenantId;
    if (tenantId && !tenants.some((t) => t.id === tenantId)) {
      await record(u.user_id, tenantId, 'no_tenant');
      throw fail();
    }
    if (!tenantId) {
      if (tenants.length > 1) return { status: 'select_tenant', tenants };
      tenantId = tenants[0].id;
    }
    await this.openSession(req, res, u.user_id, tenantId);
    await record(u.user_id, tenantId, 'success');
    return { status: 'ok' };
  }

  @Post('logout')
  @HttpCode(200)
  @AllowPortal()
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.db.query('SELECT sp.session_revoke($1)', [sha256(req.cookies[config.sessionCookie])]);
    res.clearCookie(config.sessionCookie, { path: '/' });
    return { status: 'ok' };
  }

  @Post('switch-tenant')
  @HttpCode(200)
  @ApiBody({ schema: jsonSchema(SwitchBody) })
  async switchTenant(@Ctx() ctx: RequestContext, @Body() raw: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { tenantId } = parse(SwitchBody, raw);
    await this.openSession(req, res, ctx.userId, tenantId); // fails with 403 if not a member
    await this.db.query('SELECT sp.session_revoke($1)', [sha256(req.cookies[config.sessionCookie])]);
    return { status: 'ok' };
  }

  @Get('me')
  @AllowPortal()
  @ApiOperation({ summary: 'Current user, tenant, effective permissions and the tenants the user can switch to.' })
  async me(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const user = (await c.query('SELECT id, email, full_name, locale, mfa_enabled FROM sp.users WHERE id = $1', [ctx.userId])).rows[0];
      const tenant = (await c.query('SELECT id, name, plan FROM sp.tenants')).rows[0];
      const grants = (await c.query(
        `SELECT rp.permission_key AS key, ra.scope_type, ra.scope_id, r.key AS role
         FROM sp.role_assignments ra
         JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
         JOIN sp.roles r ON r.id = ra.role_id
         WHERE ra.membership_id = $1 ORDER BY 1`, [ctx.membershipId])).rows;
      const tenants = (await this.db.query('SELECT tenant_id id, tenant_name name FROM sp.auth_lookup($1)', [user.email])).rows;
      return {
        user, tenant, kind: ctx.kind, tenants, membershipId: ctx.membershipId,
        roles: [...new Set(grants.map((g) => g.role))],
        permissions: [...new Set(grants.filter((g) => g.scope_type === 'tenant').map((g) => g.key))],
        scopedPermissions: grants.filter((g) => g.scope_type !== 'tenant')
          .map((g) => ({ key: g.key, scopeType: g.scope_type, scopeId: g.scope_id })),
      };
    });
  }

  @Patch('me')
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(ProfileBody) })
  async updateProfile(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(ProfileBody, raw);
    await this.db.tx(ctx, (c) => c.query(
      'UPDATE sp.users SET full_name = coalesce($2, full_name), locale = coalesce($3, locale) WHERE id = $1',
      [ctx.userId, b.fullName ?? null, b.locale ?? null]));
    return { status: 'ok' };
  }

  @Post('password')
  @HttpCode(200)
  @AllowPortal()
  @ApiOperation({ summary: 'Change own password. All other sessions of the user are revoked.' })
  @ApiBody({ schema: jsonSchema(PasswordBody) })
  async changePassword(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(PasswordBody, raw);
    return this.db.tx(ctx, async (c) => {
      const current = (await c.query('SELECT sp.my_password_hash() h')).rows[0].h;
      if (!(await verifyPassword(b.currentPassword, current))) throw badRequest('wrong_password');
      await c.query('UPDATE sp.users SET password_hash = $2, password_changed_at = now() WHERE id = $1',
        [ctx.userId, await hashPassword(b.newPassword)]);
      const revoked = (await c.query('SELECT sp.session_revoke_others($1) n', [ctx.sessionId])).rows[0].n;
      await c.query("INSERT INTO sp.audit_log (action, entity, entity_id) VALUES ('password_change','users',$1)", [ctx.userId]);
      return { status: 'ok', otherSessionsRevoked: revoked };
    });
  }

  @Post('mfa/setup')
  @HttpCode(200)
  @AllowPortal()
  @ApiOperation({ summary: 'Generate a new TOTP secret (not active until confirmed with mfa/enable).' })
  async mfaSetup(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const u = (await c.query('SELECT email, mfa_enabled FROM sp.users WHERE id = $1', [ctx.userId])).rows[0];
      if (u.mfa_enabled) throw badRequest('mfa_already_enabled');
      const secret = newTotpSecret();
      await c.query('UPDATE sp.users SET mfa_secret_enc = $2 WHERE id = $1', [ctx.userId, encryptSecret(secret, config.secretKey)]);
      return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
    });
  }

  @Post('mfa/enable')
  @HttpCode(200)
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(CodeBody) })
  async mfaEnable(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const { code } = parse(CodeBody, raw);
    return this.db.tx(ctx, async (c) => {
      const enc = (await c.query('SELECT sp.my_mfa_secret() s')).rows[0].s;
      if (!enc) throw badRequest('mfa_not_set_up');
      if (!verifyTotp(decryptSecret(enc, config.secretKey), code)) throw badRequest('invalid_mfa_code');
      await c.query('UPDATE sp.users SET mfa_enabled = true WHERE id = $1', [ctx.userId]);
      await c.query("INSERT INTO sp.audit_log (action, entity, entity_id) VALUES ('mfa_enable','users',$1)", [ctx.userId]);
      return { status: 'ok' };
    });
  }

  @Post('mfa/disable')
  @HttpCode(200)
  @AllowPortal()
  @ApiBody({ schema: jsonSchema(DisableMfaBody) })
  async mfaDisable(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(DisableMfaBody, raw);
    return this.db.tx(ctx, async (c) => {
      const enc = (await c.query('SELECT sp.my_mfa_secret() s')).rows[0].s;
      const hash = (await c.query('SELECT sp.my_password_hash() h')).rows[0].h;
      if (!(await verifyPassword(b.password, hash))) throw badRequest('wrong_password');
      if (!enc || !verifyTotp(decryptSecret(enc, config.secretKey), b.code)) throw badRequest('invalid_mfa_code');
      await c.query('UPDATE sp.users SET mfa_enabled = false, mfa_secret_enc = NULL WHERE id = $1', [ctx.userId]);
      await c.query("INSERT INTO sp.audit_log (action, entity, entity_id) VALUES ('mfa_disable','users',$1)", [ctx.userId]);
      return { status: 'ok' };
    });
  }
}
