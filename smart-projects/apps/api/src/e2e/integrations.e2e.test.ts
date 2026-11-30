// Phase 13 end-to-end tests over HTTP: API keys (scoped, act as their creator, logged, rate limited, revocable),
// webhooks (outbox in the same transaction, HMAC-signed delivery, retries, SSRF guard), sessions and sign-in history,
// plans with limits and features enforced, and isolation between organisations.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../app';
import { hashPassword } from '../common/crypto';
import { config } from '../config';
import { WebhookWorker } from '../integrations/webhooks';

const PW = 'Strong-Pass-2026';
let app: Awaited<ReturnType<typeof createApp>>;
let server: any;
const owner = new Client({ connectionString: process.env.OWNER_URL });
function client() {
  const agent = request.agent(server);
  const w = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => (agent as any)[m](url).set('x-sp-csrf', '1');
  return { get: w('get'), post: w('post'), patch: w('patch'), put: w('put'), delete: w('delete') };
}
/** A plain HTTP client with only an API key: no cookie, no CSRF header. */
const keyed = (key: string) => ({
  get: (u: string) => request(server).get(u).set('authorization', `Bearer ${key}`),
  post: (u: string) => request(server).post(u).set('authorization', `Bearer ${key}`),
});
async function login(email: string) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password: PW });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
type C = ReturnType<typeof client>;
let admin: C, pm: C, other: C;
const S: Record<string, any> = {};
const hits: { headers: Record<string, any>; body: string }[] = [];
let receiver: Server, receiverUrl = '', receiverStatus = 200;
const plan = (p: string) => execFileSync('node', [resolve(__dirname, '../cli/plan.js'), '--tenant', S.tenant, '--plan', p], { env: process.env });

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [t, e] of [['INT', 'admin@int.p13.test'], ['INT2', 'admin@other.p13.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [t, e, 'مدير']);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [e, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@int.p13.test');
  other = await login('admin@other.p13.test');
  S.tenant = (await owner.query("SELECT tenant_id FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE u.email = 'admin@int.p13.test'")).rows[0].tenant_id;
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [S.tenant]);
  S.type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  S.branch = ok(await admin.get('/branches'))[0].id;
  S.project = ok(await admin.post('/projects').send({ name: 'مشروع التكامل', projectTypeId: S.type, branchId: S.branch }), 201).id;
  const roles = ok(await admin.get('/roles'));
  S.roles = Object.fromEntries(roles.map((r: any) => [r.key, r.id]));
  ok(await admin.post('/users').send({ email: 'pm@int.p13.test', fullName: 'مدير مشروع', initialPassword: PW, role: { roleId: S.roles.project_manager, scopeType: 'tenant' } }), 201);
  pm = await login('pm@int.p13.test');
  receiver = createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => { hits.push({ headers: req.headers, body }); res.statusCode = receiverStatus; res.end('ok'); });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});
after(async () => { receiver.close(); await app.close(); await owner.end(); });

describe('API keys', () => {
  test('created once, scoped to permissions the creator holds; never users, roles, settings or approvals', async () => {
    const scopes = ok(await admin.get('/integrations/api-keys/scopes'));
    assert.ok(scopes.includes('projects.view') && scopes.includes('projects.create'));
    for (const s of ['users.view', 'roles.edit', 'settings.edit', 'integrations.create', 'payments.approve', 'purchase_orders.approve']) assert.ok(!scopes.includes(s), s);
    assert.equal((await admin.post('/integrations/api-keys').send({ name: 'x', scopes: ['users.view'] })).status, 400);
    assert.equal((await pm.post('/integrations/api-keys').send({ name: 'pm key', scopes: ['projects.view'] })).status, 403);
    const k = ok(await admin.post('/integrations/api-keys').send({ name: 'نظام المحاسبة', scopes: ['projects.view', 'projects.create'] }), 201);
    assert.match(k.key, /^sp_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    S.key = k.key; S.keyId = k.id;
    const list = ok(await admin.get('/integrations/api-keys'));
    assert.equal(list[0].prefix, k.prefix);
    assert.ok(!('key' in list[0]) && !('key_hash' in list[0]), 'the key is never shown again');
    const stored = (await owner.query('SELECT key_hash FROM sp.api_keys WHERE id = $1', [k.id])).rows[0].key_hash;
    assert.ok(!stored.toString('utf8').includes(k.key.slice(12)), 'only the hash is stored');
  });

  test('a key reaches only endpoints within its scopes, without CSRF, and acts as its creator (audited as an integration)', async () => {
    const k = keyed(S.key);
    assert.ok(Array.isArray(ok(await k.get('/projects'))));
    const p = ok(await k.post('/projects').send({ name: 'مشروع من التكامل', projectTypeId: S.type, branchId: S.branch }), 201);
    const audit = (await owner.query("SELECT actor_kind, actor_user_id FROM sp.audit_log WHERE entity = 'projects' AND entity_id = $1 AND action = 'insert'", [p.id])).rows[0];
    const adminId = (await owner.query("SELECT id FROM sp.users WHERE email = 'admin@int.p13.test'")).rows[0].id;
    assert.deepEqual([audit.actor_kind, audit.actor_user_id], ['integration', adminId]);
    assert.equal((await k.get('/contacts')).status, 403, 'contacts.view is not in its scopes');
    assert.equal((await k.get('/auth/me')).status, 403, 'endpoints without a declared permission are closed to keys');
    assert.equal((await k.get('/users')).status, 403);
    assert.equal((await k.post('/integrations/api-keys').send({ name: 'escalate', scopes: ['projects.view'] })).status, 403);
    assert.equal((await keyed('sp_aaaaaaaa_' + 'x'.repeat(43)).get('/projects')).status, 401);
    // the log is written when each response finishes: allow it a moment
    let log: any[] = [];
    for (let i = 0; i < 20 && !log.some((l: any) => l.path === '/contacts'); i++) { await new Promise((r) => setTimeout(r, 50)); log = ok(await admin.get(`/integrations/log?keyId=${S.keyId}`)); }
    assert.ok(log.some((l: any) => l.method === 'POST' && l.path === '/projects' && l.status === 201));
    assert.ok(log.some((l: any) => l.path === '/contacts' && l.status === 403));
  });

  test('rate limited per key', async () => {
    const before = config.apiKeyRateLimit;
    config.apiKeyRateLimit = 3;
    try {
      const k2 = ok(await admin.post('/integrations/api-keys').send({ name: 'second', scopes: ['projects.view'] }), 201).key;
      const codes = [];
      for (let i = 0; i < 4; i++) codes.push((await keyed(k2).get('/projects')).status);
      assert.deepEqual(codes, [200, 200, 200, 429]);
      assert.equal((await admin.get('/projects')).status, 200, 'people are not affected by a key\'s limit');
    } finally { config.apiKeyRateLimit = before; }
  });

  test('revoked keys stop working at once', async () => {
    ok(await admin.post(`/integrations/api-keys/${S.keyId}/revoke`).send({}));
    assert.equal((await keyed(S.key).get('/projects')).status, 401);
    assert.equal((await admin.post(`/integrations/api-keys/${S.keyId}/revoke`).send({})).status, 404);
  });
});

describe('webhooks', () => {
  test('URLs on private networks or without HTTPS are refused', async () => {
    config.webhooksAllowPrivate = false;
    for (const url of ['http://example.com/hook', 'https://127.0.0.1/hook', 'https://localhost/hook', 'https://10.1.2.3/x', 'https://user:pw@example.com/x', 'ftp://example.com']) {
      const r = await admin.post('/integrations/webhooks').send({ name: 'bad', url, events: ['invoice.issued'] });
      assert.equal(r.status, 400, url);
    }
    config.webhooksAllowPrivate = true;   // the test receiver listens on 127.0.0.1
  });

  test('a business change emits an event in the same transaction; the delivery is HMAC-signed', async () => {
    const h = ok(await admin.post('/integrations/webhooks').send({ name: 'ERP', url: receiverUrl, events: ['project.stage_changed', 'project.status_changed'] }), 201);
    assert.match(h.secret, /^whsec_/);
    S.secret = h.secret;
    assert.ok(!JSON.stringify(ok(await admin.get('/integrations/webhooks'))).includes(h.secret), 'the secret is shown once');
    const stages = ok(await admin.get(`/projects/${S.project}`)).type.stages;
    ok(await admin.post(`/projects/${S.project}/stage`).send({ stageKey: stages[1].key }));
    const ev = ok(await admin.get('/integrations/events'))[0];
    assert.deepEqual([ev.event, ev.entity_id, ev.payload.to], ['project.stage_changed', S.project, stages[1].key]);
    const r = await app.get(WebhookWorker).processOnce();
    assert.deepEqual(r, { sent: 1, failed: 0 });
    const hit = hits.at(-1)!;
    assert.equal(hit.headers['x-sp-event'], 'project.stage_changed');
    const [t, v1] = String(hit.headers['x-sp-signature']).split(',').map((x) => x.split('=')[1]);
    assert.equal(v1, createHmac('sha256', S.secret).update(`${t}.${hit.body}`).digest('hex'), 'valid signature');
    assert.equal(JSON.parse(hit.body).data.to, stages[1].key);
    assert.equal(ok(await admin.get('/integrations/deliveries?status=sent')).length, 1);
  });

  test('a failed delivery is retried later; it can also be retried at once', async () => {
    receiverStatus = 500;
    ok(await admin.post(`/projects/${S.project}/status`).send({ status: 'on_hold', note: 'بانتظار العميل' }));
    assert.deepEqual(await app.get(WebhookWorker).processOnce(), { sent: 0, failed: 1 });
    let d = ok(await admin.get('/integrations/deliveries?status=pending'))[0];
    assert.deepEqual([d.attempts, d.last_status_code], [1, 500]);
    assert.ok(new Date(d.next_attempt_at).getTime() > Date.now() + 30_000, 'next attempt is scheduled later');
    assert.deepEqual(await app.get(WebhookWorker).processOnce(), { sent: 0, failed: 0 }, 'not due yet');
    receiverStatus = 200;
    ok(await admin.post(`/integrations/deliveries/${d.id}/retry`).send({}));
    assert.deepEqual(await app.get(WebhookWorker).processOnce(), { sent: 1, failed: 0 });
    d = ok(await admin.get('/integrations/deliveries')).find((x: any) => x.id === d.id);
    assert.equal(d.status, 'sent');
  });

  test('a rolled-back change emits nothing; other organisations see nothing', async () => {
    const n = ok(await admin.get('/integrations/events')).length;
    assert.equal((await admin.post(`/projects/${S.project}/stage`).send({ stageKey: 'no-such-stage' })).status >= 400, true);
    assert.equal(ok(await admin.get('/integrations/events')).length, n);
    assert.equal(ok(await other.get('/integrations/webhooks')).subscriptions.length, 0);
    assert.equal(ok(await other.get('/integrations/events')).length, 0);
    assert.equal((await other.post(`/integrations/deliveries/${(await admin.get('/integrations/deliveries')).body[0].id}/retry`).send({})).status, 409);
  });
});

describe('sessions and sign-in history', () => {
  test('my sessions; sign out one of them', async () => {
    const second = await login('pm@int.p13.test');
    const mine = ok(await pm.get('/auth/sessions'));
    assert.equal(mine.length, 2);
    assert.equal(mine.filter((s: any) => s.current).length, 1);
    const otherSession = mine.find((s: any) => !s.current);
    ok(await pm.delete(`/auth/sessions/${otherSession.id}`));
    assert.equal((await second.get('/auth/me')).status, 401);
    assert.equal((await pm.get('/auth/me')).status, 200);
  });

  test('administrators see sign-ins (including failures) and can sign a user out everywhere', async () => {
    await client().post('/auth/login').send({ email: 'pm@int.p13.test', password: 'wrong-password-x' });
    const h = ok(await admin.get('/security/login-history'));
    assert.ok(h.some((e: any) => e.email === 'pm@int.p13.test' && e.outcome === 'bad_password'));
    assert.equal((await other.get('/security/login-history')).body.some((e: any) => e.email === 'pm@int.p13.test'), false);
    assert.ok(ok(await admin.get('/security/sessions')).some((s: any) => s.email === 'pm@int.p13.test'));
    const pmId = (await owner.query("SELECT id FROM sp.users WHERE email = 'pm@int.p13.test'")).rows[0].id;
    assert.equal((await pm.post(`/security/users/${pmId}/revoke-sessions`).send({})).status, 403);
    assert.ok(ok(await admin.post(`/security/users/${pmId}/revoke-sessions`).send({})).revoked >= 1);
    assert.equal((await pm.get('/auth/me')).status, 401);
    const a = (await owner.query("SELECT count(*)::int n FROM sp.audit_log WHERE action = 'revoke_sessions' AND entity_id = $1", [pmId])).rows[0].n;
    assert.equal(a, 1);
  });
});

describe('plans', () => {
  test('usage and limits; a smaller plan blocks new users and switches features off', async () => {
    const s = ok(await admin.get('/subscription'));
    assert.equal(s.usage.plan, 'trial');
    assert.equal(s.plans.length, 4);
    plan('standard');
    const u = ok(await admin.get('/subscription')).usage;
    assert.deepEqual([u.plan, u.max_users], ['standard', 5]);
    for (let i = u.users; i < 5; i++) {
      ok(await admin.post('/users').send({ email: `u${i}@int.p13.test`, fullName: `User ${i}`, initialPassword: PW, role: { roleId: S.roles.designer, scopeType: 'tenant' } }), 201);
    }
    const r = await admin.post('/users').send({ email: 'over@int.p13.test', fullName: 'Over', initialPassword: PW, role: { roleId: S.roles.designer, scopeType: 'tenant' } });
    assert.equal(r.status, 402);
    assert.deepEqual([r.body.error, r.body.limit, r.body.max], ['plan_limit_reached', 'users', 5]);
    assert.deepEqual((await admin.post('/ai/runs').send({})).body, { error: 'feature_not_in_plan', feature: 'ai_council' });
    assert.equal((await admin.get('/integrations/webhooks')).status, 403);
    plan('enterprise');
    assert.equal(ok(await admin.get('/subscription')).usage.max_users, null);
    ok(await admin.post('/users').send({ email: 'over@int.p13.test', fullName: 'Over', initialPassword: PW, role: { roleId: S.roles.designer, scopeType: 'tenant' } }), 201);
    const audit = (await owner.query("SELECT count(*)::int n FROM sp.audit_log WHERE action = 'plan_change' AND tenant_id = $1", [S.tenant])).rows[0].n;
    assert.equal(audit, 2);
  });
});
