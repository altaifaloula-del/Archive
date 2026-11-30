// End-to-end API tests over HTTP against a real PostgreSQL (run via db/scripts/test-db.sh).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import request from 'supertest';
import TestAgent from 'supertest/lib/agent';
import { createApp } from '../app';
import { hashPassword } from '../common/crypto';
import { base32Decode, totp } from '../common/totp';
import { config } from '../config';

const PW = 'Strong-Pass-2026';
let app: Awaited<ReturnType<typeof createApp>>;
let server: any;
const owner = new Client({ connectionString: process.env.OWNER_URL });
const T: Record<string, { id: string; email: string }> = {};

async function provision(key: string) {
  const email = `admin@${key}.example.test`;
  const id = (await owner.query('SELECT sp.provision_tenant($1,$2,$3,$4) id', [`Tenant ${key}`, `شركة ${key}`, email, `Admin ${key}`])).rows[0].id;
  await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  T[key] = { id, email };
}

/** A cookie-keeping client that always sends the CSRF header. */
function client() {
  const agent = request.agent(server);
  const wrap = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => (agent[m](url) as TestAgent<any> & any).set('x-sp-csrf', '1');
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete'), raw: agent };
}

async function login(email: string, password = PW, extra: object = {}) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  await provision('a');
  await provision('b');
  app = await createApp();
  await app.init();
  server = app.getHttpServer();
});
after(async () => { await app.close(); await owner.end(); });

describe('authentication', () => {
  test('health is public; protected endpoints need a session', async () => {
    assert.equal((await request(server).get('/health')).status, 200);
    const r = await request(server).get('/companies');
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'not_authenticated');
  });

  test('wrong password and unknown e-mail give the same answer', async () => {
    const a = await client().post('/auth/login').send({ email: T.a.email, password: 'Wrong-Pass-2026' });
    const b = await client().post('/auth/login').send({ email: 'nobody@x.example.test', password: 'Wrong-Pass-2026' });
    assert.equal(a.status, 401); assert.equal(b.status, 401);
    assert.deepEqual(a.body, b.body);
  });

  test('login sets an httpOnly SameSite cookie and /auth/me describes the session', async () => {
    const c = client();
    const r = await c.post('/auth/login').send({ email: T.a.email, password: PW });
    const cookie = String(r.headers['set-cookie']);
    assert.match(cookie, /sp_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    const me = await c.get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.tenant.id, T.a.id);
    assert.deepEqual(me.body.roles, ['tenant_admin']);
    assert.ok(me.body.permissions.includes('users.create'));
    assert.equal(me.body.user.password_hash, undefined);
  });

  test('state-changing requests without the CSRF header are rejected', async () => {
    const c = await login(T.a.email);
    const r = await c.raw.post('/companies').send({ nameAr: 'شركة' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'csrf_header_missing');
  });

  test('logout revokes the session server-side', async () => {
    const c = client();
    const r = await c.post('/auth/login').send({ email: T.a.email, password: PW });
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    assert.equal((await request(server).get('/auth/me').set('Cookie', cookie)).status, 200);
    await c.post('/auth/logout');
    assert.equal((await c.get('/auth/me')).status, 401);
    // Replaying the old cookie value does not work either.
    assert.equal((await request(server).get('/auth/me').set('Cookie', cookie)).status, 401);
  });

  test('input validation returns field-level issues', async () => {
    const r = await client().post('/auth/login').send({ email: 'not-an-email', password: '' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'validation_failed');
    assert.deepEqual(r.body.issues.map((i: any) => i.path).sort(), ['email', 'password']);
  });
});

describe('tenant isolation through the API', () => {
  test("tenant B cannot list, read or modify tenant A's company", async () => {
    const a = await login(T.a.email), b = await login(T.b.email, PW, { tenantId: T.b.id });
    const created = await a.post('/companies').send({ nameAr: 'شركة الستائر الحديثة', vatNumber: '300000000000003' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const listB = await b.get('/companies');
    assert.ok(!listB.body.some((x: any) => x.id === created.body.id));
    assert.equal((await b.patch(`/companies/${created.body.id}`).send({ nameAr: 'مخترق' })).status, 404);
    const branch = await b.post('/branches').send({ companyId: created.body.id, code: 'X1', nameAr: 'فرع' });
    assert.equal(branch.status, 409, 'cannot attach a branch to another tenant\'s company');
    const stillA = (await a.get('/companies')).body.find((x: any) => x.id === created.body.id);
    assert.equal(stillA.name_ar, 'شركة الستائر الحديثة');
  });

  test('a session cannot be pointed at another tenant', async () => {
    const a = await login(T.a.email);
    const r = await a.post('/auth/switch-tenant').send({ tenantId: T.b.id });
    assert.equal(r.status, 403);
    assert.equal((await a.get('/auth/me')).body.tenant.id, T.a.id);
  });
});

describe('users, roles and permissions', () => {
  test('invite a technician: one-time password, then limited access', async () => {
    const admin = await login(T.a.email);
    const roles = (await admin.get('/roles')).body;
    const tech = roles.find((r: any) => r.key === 'technician');
    const inv = await admin.post('/users').send({ email: 'tech@a.example.test', fullName: 'فني الستائر', role: { roleId: tech.id, scopeType: 'tenant' } });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal(inv.body.existingAccount, false);
    assert.ok(inv.body.temporaryPassword);

    const t = await login('tech@a.example.test', inv.body.temporaryPassword);
    assert.equal((await t.get('/users')).status, 403);
    assert.equal((await t.post('/companies').send({ nameAr: 'شركة' })).status, 403);
    assert.equal((await t.get('/audit-log')).status, 403);
    const dash = await t.get('/dashboard/summary');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.recentActivity, undefined, 'no audit section without audit_log.view');
  });

  test('inviting an e-mail that exists in another tenant links it without exposing a password', async () => {
    const admin = await login(T.a.email);
    const inv = await admin.post('/users').send({ email: T.b.email, fullName: 'Ignored name' });
    assert.equal(inv.status, 201);
    assert.equal(inv.body.existingAccount, true);
    assert.equal(inv.body.temporaryPassword, undefined);
    // That user now chooses a tenant at login, and can switch between them.
    const c = client();
    const r = await c.post('/auth/login').send({ email: T.b.email, password: PW });
    assert.equal(r.body.status, 'select_tenant');
    assert.deepEqual(r.body.tenants.map((x: any) => x.id).sort(), [T.a.id, T.b.id].sort());
    const ok = await c.post('/auth/login').send({ email: T.b.email, password: PW, tenantId: T.b.id });
    assert.equal(ok.body.status, 'ok');
    assert.equal((await c.post('/auth/switch-tenant').send({ tenantId: T.a.id })).status, 200);
    const me = (await c.get('/auth/me')).body;
    assert.equal(me.tenant.id, T.a.id);
    assert.deepEqual(me.roles, [], 'no roles in tenant A until granted');
    assert.equal((await c.get('/companies')).status, 403);
  });

  test('system roles are read-only; custom roles work; assigned roles cannot be deleted', async () => {
    const admin = await login(T.a.email);
    const roles = (await admin.get('/roles')).body;
    assert.equal(roles.filter((r: any) => r.is_system).length, 14);
    const sys = roles.find((r: any) => r.key === 'technician');
    const denied = await admin.put(`/roles/${sys.id}/permissions`).send({ permissions: ['finance.view'] });
    assert.equal(denied.status, 403);

    const custom = await admin.post('/roles').send({
      key: 'curtain_tailor', nameAr: 'خياط ستائر', nameEn: 'Curtain tailor', permissions: ['execution.view', 'execution.edit'] });
    assert.equal(custom.status, 201, JSON.stringify(custom.body));
    const upd = await admin.put(`/roles/${custom.body.id}/permissions`).send({ permissions: ['execution.view', 'tasks.view'] });
    assert.deepEqual(upd.body.permissions, ['execution.view', 'tasks.view']);

    const users = (await admin.get('/users')).body;
    const tech = users.find((u: any) => u.email === 'tech@a.example.test');
    const asg = await admin.post(`/users/${tech.membership_id}/roles`).send({ roleId: custom.body.id, scopeType: 'tenant' });
    assert.equal(asg.status, 201);
    assert.equal((await admin.delete(`/roles/${custom.body.id}`)).status, 409);
    assert.equal((await admin.delete(`/role-assignments/${asg.body.id}`)).status, 200);
    assert.equal((await admin.delete(`/roles/${custom.body.id}`)).status, 200);
  });

  test('role scope must exist in the same tenant', async () => {
    const a = await login(T.a.email), b = await login(T.b.email, PW, { tenantId: T.b.id });
    const companyB = (await b.get('/companies')).body[0].id;
    const roles = (await a.get('/roles')).body;
    const users = (await a.get('/users')).body;
    const tech = users.find((u: any) => u.email === 'tech@a.example.test');
    const r = await a.post(`/users/${tech.membership_id}/roles`).send({
      roleId: roles.find((x: any) => x.key === 'project_manager').id, scopeType: 'company', scopeId: companyB });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'scope_not_found');
  });

  test('the last administrator cannot lock themselves out', async () => {
    const admin = await login(T.b.email, PW, { tenantId: T.b.id });
    const me = (await admin.get('/users')).body.find((u: any) => u.email === T.b.email);
    assert.equal((await admin.patch(`/users/${me.membership_id}`).send({ isActive: false })).status, 400);
    const adminRole = me.roles.find((r: any) => r.roleKey === 'tenant_admin');
    const r = await admin.delete(`/role-assignments/${adminRole.id}`);
    assert.equal(r.status, 422);
    assert.match(r.body.message, /at least one active administrator/);
  });

  test('deactivating a member ends their access immediately', async () => {
    const admin = await login(T.a.email);
    const inv = await admin.post('/users').send({ email: 'temp@a.example.test', fullName: 'مؤقت', initialPassword: PW });
    const temp = await login('temp@a.example.test');
    assert.equal((await temp.get('/auth/me')).status, 200);
    assert.equal((await admin.patch(`/users/${inv.body.membershipId}`).send({ isActive: false })).status, 200);
    assert.equal((await temp.get('/auth/me')).status, 401);
  });
});

describe('sectors', () => {
  test('enable curtains & furnishings for a tenant', async () => {
    const admin = await login(T.a.email);
    const tpl = (await admin.get('/sector-templates')).body;
    const curtains = tpl.find((t: any) => t.key === 'curtains_furnishings');
    assert.equal(curtains.enabled, false);
    const r = await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' });
    assert.equal(r.status, 201);
    assert.equal(r.body.default_stages.length, 11);
    assert.equal((await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' })).status, 409);
    assert.equal((await admin.post('/project-types/from-template').send({ templateKey: 'nope' })).status, 404);
    const types = (await admin.get('/project-types')).body.map((t: any) => t.key);
    assert.deepEqual(types.sort(), ['curtains_furnishings', 'general']);
    // Tenant B is unaffected.
    const b = await login(T.b.email, PW, { tenantId: T.b.id });
    assert.deepEqual((await b.get('/project-types')).body.map((t: any) => t.key), ['general']);
  });
});

describe('audit log', () => {
  test('records logins, invites and configuration changes with the actor', async () => {
    const admin = await login(T.a.email);
    const r = await admin.get('/audit-log?limit=200');
    assert.equal(r.status, 200);
    const actions = new Set(r.body.items.map((i: any) => `${i.entity}:${i.action}`));
    for (const a of ['users:login', 'memberships:invite', 'project_types:insert', 'companies:insert', 'roles:insert', 'role_assignments:delete']) {
      assert.ok(actions.has(a), `missing ${a}`);
    }
    const ins = r.body.items.find((i: any) => i.entity === 'project_types');
    assert.equal(ins.actor_name, 'Admin a');
    assert.ok(r.body.items.every((i: any) => i.entity !== 'tenants' || i.entity_id === T.a.id), 'only own tenant');
  });
});

describe('security settings', () => {
  test('MFA: set up, enable, then login requires a valid code', async () => {
    const admin = await login(T.a.email);
    const setup = await admin.post('/auth/mfa/setup');
    assert.equal(setup.status, 200);
    const key = base32Decode(setup.body.secret);
    assert.equal((await admin.post('/auth/mfa/enable').send({ code: '000000' })).status, 400);
    assert.equal((await admin.post('/auth/mfa/enable').send({ code: totp(key) })).status, 200);

    const c = client();
    assert.equal((await c.post('/auth/login').send({ email: T.a.email, password: PW })).body.status, 'mfa_required');
    const bad = totp(key) === '123456' ? '654321' : '123456';
    assert.equal((await c.post('/auth/login').send({ email: T.a.email, password: PW, totpCode: bad })).status, 401);
    const ok = await c.post('/auth/login').send({ email: T.a.email, password: PW, totpCode: totp(key) });
    assert.equal(ok.body.status, 'ok');
    // The secret is stored encrypted, never in plain text.
    const stored = (await owner.query('SELECT mfa_secret_enc FROM sp.users WHERE email = $1', [T.a.email])).rows[0].mfa_secret_enc;
    assert.ok(!stored.includes(setup.body.secret));
    // Disable again for the remaining tests.
    assert.equal((await c.post('/auth/mfa/disable').send({ code: totp(key), password: PW })).status, 200);
  });

  test('changing the password revokes the other sessions', async () => {
    const one = await login(T.b.email, PW, { tenantId: T.b.id });
    const two = await login(T.b.email, PW, { tenantId: T.b.id });
    const r = await one.post('/auth/password').send({ currentPassword: PW, newPassword: 'Another-Pass-2027' });
    assert.equal(r.status, 200);
    assert.ok(r.body.otherSessionsRevoked >= 1);
    assert.equal((await two.get('/auth/me')).status, 401);
    assert.equal((await one.get('/auth/me')).status, 200);
    assert.equal((await one.post('/auth/password').send({ currentPassword: 'wrong', newPassword: 'x' })).status, 400);
    await one.post('/auth/password').send({ currentPassword: 'Another-Pass-2027', newPassword: PW });
  });

  test('five wrong passwords lock the account even for the right password', async () => {
    const admin = await login(T.a.email);
    await admin.post('/users').send({ email: 'victim@a.example.test', fullName: 'Victim', initialPassword: PW });
    for (let i = 0; i < 5; i++) await client().post('/auth/login').send({ email: 'victim@a.example.test', password: 'Wrong-Pass-2026' });
    const r = await client().post('/auth/login').send({ email: 'victim@a.example.test', password: PW });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'account_locked');
  });

  test('OpenAPI document is served', async () => {
    const r = await request(server).get('/docs-json');
    assert.equal(r.status, 200);
    assert.ok(r.body.paths['/auth/login']);
    assert.ok(r.body.paths['/users']);
  });

  test('login endpoint is rate limited (runs last)', async () => {
    config.loginRateLimit = 3;
    let limited = false;
    for (let i = 0; i < 6 && !limited; i++) {
      limited = (await client().post('/auth/login').send({ email: 'rate@x.example.test', password: 'whatever-123' })).status === 429;
    }
    assert.ok(limited, 'expected HTTP 429');
  });
});
