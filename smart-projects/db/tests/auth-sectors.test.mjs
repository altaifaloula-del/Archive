// Tests for migration 003: sessions, lockout, invites, system-role protection, last-admin guard, sectors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const sha = (b) => createHash('sha256').update(b).digest();
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];

async function as(tenantId, userId, fn, { commit = false } = {}) {
  await api.query('BEGIN');
  try {
    if (tenantId) await api.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    if (userId) await api.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const r = await fn(api);
    await api.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await api.query('ROLLBACK'); throw e; }
}

before(async () => {
  await owner.connect(); await api.connect();
  for (const k of ['x', 'y']) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Tenant ${k}`, `admin@${k}.test`, `Admin ${k}`]);
    T[k] = { id };
    T[k].admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.test`])).id;
  }
});
after(async () => { await owner.end(); await api.end(); });

test('API role cannot read password hashes or MFA secrets', async () => {
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query('SELECT password_hash FROM sp.users')), /permission denied/);
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query('SELECT mfa_secret_enc FROM sp.users')), /permission denied/);
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query('SELECT * FROM sp.sessions')), /permission denied/);
});

test('session lifecycle: create, resolve, revoke', async () => {
  const token = randomBytes(32);
  await api.query('SELECT sp.session_create($1,$2,$3,$4,$5)', [T.x.admin, T.x.id, sha(token), '10.0.0.1', 'test']);
  const s = await one(api, 'SELECT * FROM sp.session_resolve($1)', [sha(token)]);
  assert.equal(s.tenant_id, T.x.id);
  assert.equal(s.user_id, T.x.admin);
  assert.equal(s.kind, 'staff');
  await api.query('SELECT sp.session_revoke($1)', [sha(token)]);
  assert.equal((await api.query('SELECT * FROM sp.session_resolve($1)', [sha(token)])).rowCount, 0);
});

test('cannot open a session in a tenant the user does not belong to', async () => {
  await assert.rejects(
    api.query('SELECT sp.session_create($1,$2,$3,NULL,NULL)', [T.x.admin, T.y.id, sha(randomBytes(32))]),
    /no active membership/);
});

test('expired and idle sessions do not resolve', async () => {
  const t1 = randomBytes(32), t2 = randomBytes(32);
  await api.query("SELECT sp.session_create($1,$2,$3,NULL,NULL,interval '-1 second')", [T.x.admin, T.x.id, sha(t1)]);
  assert.equal((await api.query('SELECT * FROM sp.session_resolve($1)', [sha(t1)])).rowCount, 0);
  await api.query('SELECT sp.session_create($1,$2,$3,NULL,NULL)', [T.x.admin, T.x.id, sha(t2)]);
  await owner.query("UPDATE sp.sessions SET last_seen_at = now() - interval '3 hours' WHERE token_hash=$1", [sha(t2)]);
  assert.equal((await api.query('SELECT * FROM sp.session_resolve($1)', [sha(t2)])).rowCount, 0);
});

test('five failed logins lock the account; success resets the counter', async () => {
  const { id } = await one(owner, "INSERT INTO sp.users (email, full_name) VALUES ('lock@x.test','L') RETURNING id");
  for (let i = 0; i < 4; i++) await api.query("SELECT sp.auth_record('lock@x.test',$1,NULL,'bad_password',NULL)", [id]);
  assert.equal((await one(owner, 'SELECT locked_until FROM sp.users WHERE id=$1', [id])).locked_until, null);
  await api.query("SELECT sp.auth_record('lock@x.test',$1,NULL,'bad_password',NULL)", [id]);
  assert.ok((await one(owner, 'SELECT locked_until FROM sp.users WHERE id=$1', [id])).locked_until > new Date());
  await api.query("SELECT sp.auth_record('lock@x.test',$1,NULL,'success',NULL)", [id]);
  const u = await one(owner, 'SELECT failed_logins, locked_until FROM sp.users WHERE id=$1', [id]);
  assert.deepEqual([u.failed_logins, u.locked_until], [0, null]);
});

test('invite: new account, and an existing account is linked without changing its password', async () => {
  await owner.query("UPDATE sp.users SET password_hash='ORIGINAL' WHERE id=$1", [T.y.admin]);
  const r = await as(T.x.id, T.x.admin, (c) => one(c, "SELECT * FROM sp.invite_user('admin@y.test','Hijack','EVIL')"), { commit: true });
  assert.equal(r.existing_account, true);
  const u = await one(owner, 'SELECT full_name, password_hash FROM sp.users WHERE id=$1', [T.y.admin]);
  assert.deepEqual([u.full_name, u.password_hash], ['Admin y', 'ORIGINAL']);

  const n = await as(T.x.id, T.x.admin, (c) => one(c, "SELECT * FROM sp.invite_user('new@x.test','New','H')"));
  assert.equal(n.existing_account, false);
});

test('invite requires users.create', async () => {
  const { id } = await one(owner, "INSERT INTO sp.users (email, full_name) VALUES ('tech@x.test','T') RETURNING id");
  await as(T.x.id, T.x.admin, async (c) => {
    const m = (await one(c, 'INSERT INTO sp.memberships (user_id) VALUES ($1) RETURNING id', [id])).id;
    const role = (await one(c, "SELECT id FROM sp.roles WHERE key='technician'")).id;
    await c.query("INSERT INTO sp.role_assignments (membership_id, role_id, scope_type) VALUES ($1,$2,'tenant')", [m, role]);
  }, { commit: true });
  await assert.rejects(as(T.x.id, id, (c) => c.query("SELECT sp.invite_user('z@x.test','Z','H')")), /users.create required/);
  await assert.rejects(as(null, T.x.admin, (c) => c.query("SELECT sp.invite_user('z@x.test','Z','H')")), /users.create required/);
});

test('system roles are read-only; custom roles are editable', async () => {
  await as(T.x.id, T.x.admin, async (c) => {
    const sys = (await one(c, "SELECT id FROM sp.roles WHERE key='technician'")).id;
    await assert.rejects(c.query("INSERT INTO sp.role_permissions (role_id, permission_key) VALUES ($1,'finance.view')", [sys]), /system roles/);
  });
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query("DELETE FROM sp.role_permissions rp USING sp.roles r WHERE r.id=rp.role_id AND r.key='auditor'")), /system roles/);
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query("UPDATE sp.roles SET name_ar='x' WHERE key='auditor'")), /system roles/);
  await assert.rejects(as(T.x.id, T.x.admin, (c) => c.query("INSERT INTO sp.roles (key,name_ar,name_en,is_system) VALUES ('fake','f','f',true)")), /cannot create system roles/);
  await as(T.x.id, T.x.admin, async (c) => {
    const r = (await one(c, "INSERT INTO sp.roles (key,name_ar,name_en) VALUES ('curtain_tailor','خياط ستائر','Curtain tailor') RETURNING id")).id;
    await c.query("INSERT INTO sp.role_permissions (role_id, permission_key) VALUES ($1,'execution.view')", [r]);
    await c.query('DELETE FROM sp.roles WHERE id=$1', [r]);
  });
});

test('the last tenant admin cannot be removed or deactivated', async () => {
  await assert.rejects(as(T.y.id, T.y.admin, (c) => c.query(
    "DELETE FROM sp.role_assignments ra USING sp.roles r WHERE r.id = ra.role_id AND r.key='tenant_admin'")), /at least one active administrator/);
  await assert.rejects(as(T.y.id, T.y.admin, (c) => c.query('UPDATE sp.memberships SET is_active=false WHERE user_id=$1', [T.y.admin])),
    /at least one active administrator/);
});

test('curtains & furnishings sector template can be enabled for a tenant', async () => {
  await as(T.x.id, T.x.admin, async (c) => {
    await c.query(`INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
                   SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key='curtains_furnishings'`);
    const t = await one(c, "SELECT default_stages, custom_fields_schema FROM sp.project_types WHERE key='curtains_furnishings'");
    assert.equal(t.default_stages.length, 11);
    assert.equal(t.default_stages[2].key, 'measuring');
    assert.ok(t.custom_fields_schema.properties.default_fullness_ratio);
    const audit = await one(c, "SELECT count(*)::int n FROM sp.audit_log WHERE entity='project_types' AND action='insert'");
    assert.ok(audit.n >= 1);
  });
});
