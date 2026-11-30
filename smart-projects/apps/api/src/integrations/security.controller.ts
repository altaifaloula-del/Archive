import { Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { Db } from '../db/db.service';

/** Sessions, sign-in history and the subscription. Session tables stay hidden from the app role; these go through narrow functions. */
@ApiTags('security')
@Controller()
export class SecurityController {
  constructor(private readonly db: Db) {}

  private noKey(ctx: RequestContext) { if (ctx.apiKey) throw new ForbiddenException({ error: 'not_available_to_api_keys' }); }

  @Get('auth/sessions')
  @ApiOperation({ summary: 'My active sessions in this organisation (device, address, last activity).' })
  mySessions(@Ctx() ctx: RequestContext) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => (await c.query('SELECT * FROM sp.my_sessions()')).rows.map((s) => ({ ...s, current: s.id === ctx.sessionId })));
  }

  @Delete('auth/sessions/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out one of my sessions (e.g. a lost phone).' })
  revokeMine(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT sp.revoke_my_session($1) ok', [id])).rows[0].ok) throw new NotFoundException({ error: 'session_not_found' });
      return { status: 'revoked' };
    });
  }

  @Get('auth/login-history')
  myHistory(@Ctx() ctx: RequestContext) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => (await c.query('SELECT * FROM sp.my_login_history()')).rows);
  }

  @Get('security/sessions')
  @RequirePermission('users.view')
  @ApiOperation({ summary: 'Active sessions of everyone in the organisation.' })
  sessions(@Ctx() ctx: RequestContext) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => (await c.query('SELECT * FROM sp.tenant_sessions()')).rows);
  }

  @Post('security/users/:id/revoke-sessions')
  @HttpCode(200)
  @RequirePermission('users.edit')
  @ApiOperation({ summary: 'Sign a user out everywhere in this organisation (audited).' })
  revokeUser(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => ({ revoked: (await c.query('SELECT sp.revoke_user_sessions($1) n', [id])).rows[0].n }));
  }

  @Get('security/login-history')
  @RequirePermission('users.view', 'audit_log.view')
  @ApiOperation({ summary: 'Sign-in attempts of the organisation\'s members: successes and failures, with address.' })
  loginHistory(@Ctx() ctx: RequestContext) {
    this.noKey(ctx);
    return this.db.tx(ctx, async (c) => (await c.query('SELECT * FROM sp.tenant_login_history(300)')).rows);
  }

  @Get('subscription')
  @RequireAnyScope('settings.view', 'users.view')
  @ApiOperation({ summary: 'The organisation\'s plan, its limits and current usage, and the plans available.' })
  subscription(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => ({
      usage: (await c.query('SELECT * FROM sp.tenant_usage()')).rows[0],
      plans: (await c.query('SELECT * FROM sp.plans ORDER BY sort')).rows,
    }));
  }
}
