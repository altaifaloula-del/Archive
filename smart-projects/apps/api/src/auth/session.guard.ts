import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { sha256 } from '../common/crypto';
import { config } from '../config';
import { Db } from '../db/db.service';
import { PERMISSIONS, PERMISSIONS_ANY_SCOPE, PORTAL, PUBLIC, RequestContext } from './context';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard, in order:
 * 1. CSRF: state-changing requests must carry the X-SP-CSRF header. Browsers cannot add a
 *    custom header to a cross-site request without a CORS preflight, which this API never grants.
 * 2. Session: resolves the httpOnly cookie to user + tenant (revoked/expired/idle/deactivated → 401).
 * 3. Portal users only reach endpoints marked @AllowPortal().
 * 4. Permissions declared with @RequirePermission(), checked in the database.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: Db) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    const req = ec.switchToHttp().getRequest<Request & { ctx?: RequestContext }>();
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T>(key, [ec.getHandler(), ec.getClass()]);

    if (!SAFE.has(req.method) && req.get('x-sp-csrf') !== '1') {
      throw new ForbiddenException({ error: 'csrf_header_missing' });
    }
    if (meta<boolean>(PUBLIC)) return true;

    const token = req.cookies?.[config.sessionCookie];
    if (!token || typeof token !== 'string') throw new UnauthorizedException({ error: 'not_authenticated' });
    const { rows } = await this.db.query('SELECT * FROM sp.session_resolve($1)', [sha256(token)]);
    if (!rows.length) throw new UnauthorizedException({ error: 'session_expired' });
    const s = rows[0];
    req.ctx = {
      sessionId: s.session_id, userId: s.user_id, tenantId: s.tenant_id,
      membershipId: s.membership_id, kind: s.kind, contactId: s.contact_id,
    };

    if (req.ctx.kind !== 'staff' && !meta<boolean>(PORTAL)) throw new ForbiddenException({ error: 'staff_only' });

    const required = meta<string[]>(PERMISSIONS);
    if (required?.length) {
      const ok = await this.db.tx(req.ctx, async (c) =>
        (await c.query('SELECT bool_or(sp.has_permission($1, k)) ok FROM unnest($2::text[]) k', [req.ctx!.userId, required])).rows[0].ok);
      if (!ok) throw new ForbiddenException({ error: 'permission_denied', required });
    }
    const anyScope = meta<string[]>(PERMISSIONS_ANY_SCOPE);
    if (anyScope?.length) {
      const ok = await this.db.tx(req.ctx, async (c) => (await c.query(
        `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra
                        JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                        WHERE ra.membership_id = $1 AND rp.permission_key = ANY($2)) ok`,
        [req.ctx!.membershipId, anyScope])).rows[0].ok);
      if (!ok) throw new ForbiddenException({ error: 'permission_denied', required: anyScope });
    }
    return true;
  }
}
