import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Ctx, RequestContext, RequireFeature, RequirePermission } from '../auth/context';
import { encryptSecret, sha256 } from '../common/crypto';
import { jsonSchema, parse } from '../common/http';
import { config } from '../config';
import { Db } from '../db/db.service';
import { checkWebhookUrl, deliver } from './webhooks';

/** Modules an API key may be given. Never: users, roles, settings, integrations, audit log, approvals, payments, the council. */
export const KEY_MODULES = ['projects', 'tasks', 'contacts', 'measurements', 'catalog', 'quotations', 'procurement', 'purchase_orders', 'inventory', 'execution',
  'finance', 'warranty', 'documents', 'reports'];
export const EVENTS = ['invoice.issued', 'payment.received', 'quotation.accepted', 'quotation.rejected', 'purchase_order.approved', 'project.stage_changed',
  'project.status_changed', 'maintenance.created', 'handover.signed'] as const;

const KeyBody = z.object({ name: z.string().trim().min(2).max(100), scopes: z.array(z.string()).min(1).max(60), expiresInDays: z.number().int().min(1).max(730).nullable().optional() });
const HookBody = z.object({ name: z.string().trim().min(2).max(100), url: z.string().trim().max(500), events: z.array(z.enum(EVENTS)).min(1) });
const HookPatch = z.object({ name: z.string().trim().min(2).max(100).optional(), url: z.string().trim().max(500).optional(), events: z.array(z.enum(EVENTS)).min(1).optional(), isActive: z.boolean().optional() });

@ApiTags('integrations')
@Controller('integrations')
@RequireFeature('integrations')
export class IntegrationsController {
  constructor(private readonly db: Db) {}

  @Get('api-keys')
  @RequirePermission('integrations.view')
  keys(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT k.id, k.name, k.prefix, k.scopes, k.created_at, k.expires_at, k.last_used_at, k.revoked_at, u.full_name AS created_by_name,
              (SELECT count(*) FROM sp.integration_log l WHERE l.api_key_id = k.id AND l.occurred_at > now() - interval '30 days')::int AS calls_30d
       FROM sp.api_keys k JOIN sp.users u ON u.id = k.created_by ORDER BY k.created_at DESC`)).rows);
  }

  @Get('api-keys/scopes')
  @RequirePermission('integrations.view')
  @ApiOperation({ summary: 'Permission keys that may be given to an API key (only those the current user holds tenant-wide).' })
  scopes(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT p.key FROM sp.permissions p WHERE split_part(p.key, '.', 1) = ANY($1) AND split_part(p.key, '.', 2) <> 'approve'
         AND sp.has_permission(sp.current_user_id(), p.key) ORDER BY p.key`, [KEY_MODULES])).rows.map((r) => r.key));
  }

  @Post('api-keys')
  @RequirePermission('integrations.create')
  @ApiBody({ schema: jsonSchema(KeyBody) })
  @ApiOperation({ summary: 'Create an API key. The key is shown ONCE; only its SHA-256 is stored. It acts as you, limited to the scopes chosen.' })
  createKey(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    if (ctx.apiKey) throw new ForbiddenException({ error: 'api_keys_cannot_create_keys' });
    const b = parse(KeyBody, raw);
    return this.db.tx(ctx, async (c) => {
      const allowed = new Set((await c.query(
        `SELECT p.key FROM sp.permissions p WHERE split_part(p.key, '.', 1) = ANY($1) AND split_part(p.key, '.', 2) <> 'approve'
           AND sp.has_permission(sp.current_user_id(), p.key)`, [KEY_MODULES])).rows.map((r) => r.key));
      const bad = [...new Set(b.scopes)].filter((s) => !allowed.has(s));
      if (bad.length) throw new BadRequestException({ error: 'scope_not_allowed', scopes: bad });
      const prefix = `sp_${randomBytes(6).toString('hex').slice(0, 8)}`;
      const token = `${prefix}_${randomBytes(32).toString('base64url')}`;
      const k = (await c.query(
        `INSERT INTO sp.api_keys (name, prefix, key_hash, scopes, membership_id, expires_at) VALUES ($1,$2,$3,$4,$5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)
         RETURNING id, name, prefix, scopes, expires_at`, [b.name, prefix, sha256(token), [...new Set(b.scopes)], ctx.membershipId, b.expiresInDays ?? null])).rows[0];
      return { ...k, key: token };
    });
  }

  @Post('api-keys/:id/revoke')
  @HttpCode(200)
  @RequirePermission('integrations.edit')
  revokeKey(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await c.query('UPDATE sp.api_keys SET revoked_at = now(), revoked_by = sp.current_user_id() WHERE id = $1 AND revoked_at IS NULL RETURNING id', [id]);
      if (!r.rowCount) throw new NotFoundException({ error: 'api_key_not_found' });
      return { status: 'revoked' };
    });
  }

  @Get('log')
  @RequirePermission('integrations.view')
  @ApiOperation({ summary: 'Requests made with API keys (method, path without query, status, duration).' })
  log(@Ctx() ctx: RequestContext, @Query('keyId') keyId?: string) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT l.id, l.occurred_at, l.method, l.path, l.status, l.duration_ms, l.ip, k.name AS key_name, k.prefix FROM sp.integration_log l JOIN sp.api_keys k ON k.id = l.api_key_id
       WHERE ($1::uuid IS NULL OR l.api_key_id = $1) ORDER BY l.occurred_at DESC LIMIT 300`, [keyId || null])).rows);
  }

  // ---------- webhooks ----------
  @Get('webhooks')
  @RequirePermission('integrations.view')
  hooks(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => ({
      enabled: config.webhooksEnabled, events: EVENTS,
      subscriptions: (await c.query(
        `SELECT s.id, s.name, s.url, s.events, s.is_active, s.created_at,
                (SELECT count(*) FROM sp.webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'sent')::int AS sent,
                (SELECT count(*) FROM sp.webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'pending')::int AS pending,
                (SELECT count(*) FROM sp.webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'dead')::int AS dead
         FROM sp.webhook_subscriptions s ORDER BY s.created_at`)).rows,
    }));
  }

  @Post('webhooks')
  @RequirePermission('integrations.create')
  @ApiBody({ schema: jsonSchema(HookBody) })
  @ApiOperation({ summary: 'Subscribe a URL to business events. The signing secret is shown ONCE (stored encrypted).' })
  async createHook(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    if (ctx.apiKey) throw new ForbiddenException({ error: 'api_keys_cannot_manage_webhooks' });
    const b = parse(HookBody, raw);
    const bad = await checkWebhookUrl(b.url);
    if (bad) throw new BadRequestException({ error: 'invalid_webhook_url', reason: bad });
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    return this.db.tx(ctx, async (c) => ({ ...(await c.query(
      'INSERT INTO sp.webhook_subscriptions (name, url, events, secret_enc) VALUES ($1,$2,$3,$4) RETURNING id, name, url, events, is_active',
      [b.name, b.url, [...new Set(b.events)], encryptSecret(secret, config.secretKey)])).rows[0], secret }));
  }

  @Patch('webhooks/:id')
  @RequirePermission('integrations.edit')
  @ApiBody({ schema: jsonSchema(HookPatch) })
  async patchHook(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(HookPatch, raw);
    if (b.url) { const bad = await checkWebhookUrl(b.url); if (bad) throw new BadRequestException({ error: 'invalid_webhook_url', reason: bad }); }
    return this.db.tx(ctx, async (c) => {
      const r = (await c.query(
        `UPDATE sp.webhook_subscriptions SET name = coalesce($2, name), url = coalesce($3, url), events = coalesce($4, events), is_active = coalesce($5, is_active), updated_at = now()
         WHERE id = $1 RETURNING id, name, url, events, is_active`, [id, b.name ?? null, b.url ?? null, b.events ?? null, b.isActive ?? null])).rows[0];
      if (!r) throw new NotFoundException({ error: 'webhook_not_found' });
      return r;
    });
  }

  @Post('webhooks/:id/test')
  @HttpCode(200)
  @RequirePermission('integrations.edit')
  @ApiOperation({ summary: 'Send a signed "ping" to the URL now and report the response (not stored as an event).' })
  async testHook(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.db.tx(ctx, async (c) => (await c.query('SELECT url, secret_enc FROM sp.webhook_subscriptions WHERE id = $1', [id])).rows[0]);
    if (!s) throw new NotFoundException({ error: 'webhook_not_found' });
    const { decryptSecret } = await import('../common/crypto');
    const body = JSON.stringify({ id: 'ping', event: 'ping', occurred_at: new Date().toISOString(), tenant_id: ctx.tenantId, data: {} });
    return deliver(s.url, decryptSecret(s.secret_enc, config.secretKey), 'ping', 'ping', body);
  }

  @Get('deliveries')
  @RequirePermission('integrations.view')
  deliveries(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT d.id, d.status, d.attempts, d.next_attempt_at, d.last_status_code, d.last_error, d.delivered_at, d.created_at, s.name AS subscription, e.event, e.entity_id
       FROM sp.webhook_deliveries d JOIN sp.webhook_subscriptions s ON s.id = d.subscription_id JOIN sp.integration_events e ON e.id = d.event_id
       WHERE ($1::text IS NULL OR d.status = $1) ORDER BY d.created_at DESC LIMIT 300`, [status || null])).rows);
  }

  @Post('deliveries/:id/retry')
  @HttpCode(200)
  @RequirePermission('integrations.edit')
  retry(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const r = await c.query("UPDATE sp.webhook_deliveries SET status = 'pending', next_attempt_at = now() WHERE id = $1 AND status <> 'sent' RETURNING id", [id]);
      if (!r.rowCount) throw new ConflictException({ error: 'delivery_not_retryable' });
      return { status: 'pending' };
    });
  }

  @Get('events')
  @RequirePermission('integrations.view')
  events(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query('SELECT id, event, entity, entity_id, payload, occurred_at FROM sp.integration_events ORDER BY id DESC LIMIT 200')).rows);
  }
}
