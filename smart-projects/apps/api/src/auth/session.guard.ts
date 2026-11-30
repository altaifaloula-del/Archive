import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { sha256 } from '../common/crypto';
import { config } from '../config';
import { Db } from '../db/db.service';
import { FEATURE, PERMISSIONS, PERMISSIONS_ANY_SCOPE, PORTAL, PUBLIC, RequestContext } from './context';

export const API_KEY_FORMAT = /^sp_[a-z0-9]{8}_[A-Za-z0-9_-]{40,64}$/;
export const bearerKey = (req: Request) => { const a = req.get('authorization'); return a && /^Bearer\s+/i.test(a) ? a.replace(/^Bearer\s+/i, '').trim() : null; };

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

    const bearer = bearerKey(req);
    // CSRF protects cookie sessions; a request with an API key carries no cookie authority.
    if (!bearer && !SAFE.has(req.method) && req.get('x-sp-csrf') !== '1') {
      throw new ForbiddenException({ error: 'csrf_header_missing' });
    }
    if (meta<boolean>(PUBLIC)) return true;

    if (bearer) {
      if (!API_KEY_FORMAT.test(bearer)) throw new UnauthorizedException({ error: 'invalid_api_key' });
      const { rows } = await this.db.query('SELECT * FROM sp.api_key_resolve($1)', [sha256(bearer)]);
      if (!rows.length) throw new UnauthorizedException({ error: 'invalid_api_key' });
      const k = rows[0];
      req.ctx = { sessionId: '', userId: k.user_id, tenantId: k.tenant_id, membershipId: k.membership_id, kind: 'staff', contactId: null,
        apiKey: { id: k.key_id, scopes: k.scopes } };
      // Every request with a key is logged, refused ones included.
      const ctx = req.ctx, started = Date.now();
      req.res?.on('finish', () => {
        void this.db.tx(ctx, (c) => c.query('INSERT INTO sp.integration_log (api_key_id, method, path, status, duration_ms, ip) VALUES ($1,$2,$3,$4,$5,$6)',
          [k.key_id, req.method, req.originalUrl.split('?')[0].slice(0, 500), req.res!.statusCode, Date.now() - started, req.ip ?? null])).catch(() => undefined);
      });
      // A key reaches only endpoints that declare a permission, and only when that permission is in its scopes.
      // Its creator's own permissions still apply below (the key never exceeds the person who made it).
      const declared = [...(meta<string[]>(PERMISSIONS) ?? []), ...(meta<string[]>(PERMISSIONS_ANY_SCOPE) ?? [])];
      if (!declared.some((p) => k.scopes.includes(p))) throw new ForbiddenException({ error: 'outside_api_key_scope', required: declared });
    } else {
      const token = req.cookies?.[config.sessionCookie];
      if (!token || typeof token !== 'string') throw new UnauthorizedException({ error: 'not_authenticated' });
      const { rows } = await this.db.query('SELECT * FROM sp.session_resolve($1)', [sha256(token)]);
      if (!rows.length) throw new UnauthorizedException({ error: 'session_expired' });
      const s = rows[0];
      req.ctx = {
        sessionId: s.session_id, userId: s.user_id, tenantId: s.tenant_id,
        membershipId: s.membership_id, kind: s.kind, contactId: s.contact_id, apiKey: null,
      };
    }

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
    const feature = meta<string>(FEATURE);
    if (feature) {
      const ok = await this.db.tx(req.ctx, async (c) => (await c.query('SELECT sp.plan_has($1) ok', [feature])).rows[0].ok);
      if (!ok) throw new ForbiddenException({ error: 'feature_not_in_plan', feature });
    }
    return true;
  }
}
