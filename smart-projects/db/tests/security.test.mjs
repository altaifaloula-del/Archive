// Tests for migration 015: plan limits enforced by the database, API keys resolved only while valid, business events
// written in the same transaction as the change (and not when it rolls back), sessions and sign-in history reachable
// only through their functions, append-only logs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
async function as(tenantId, userId, fn, commit = false) {
  await api.query('BEGIN');
  try {
    await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(api);
    await api.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await api.query('ROLLBACK').catch(() => {}); throw e; }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };
const h = (s) => createHash('sha256').update(s).digest();
async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`SEC ${k}`, `admin@${k}.sec.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.sec.test`])).id;
  const membership = (await one(owner, 'SELECT id FROM sp.memberships WHERE user_id = $1 AND tenant_id = $2', [admin, id])).id;
  return { id, admin, membership };
}
before(async () => { await owner.connect(); await api.connect(); T.a = await setup('a'); T.b = await setup('b'); });
after(async () => { await owner.end(); await api.end(); });

test('API keys: resolved only while valid; content fixed; revoked not deleted; plan must include integrations', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await c.query("INSERT INTO sp.api_keys (name, prefix, key_hash, scopes, membership_id) VALUES ('key one', 'sp_aaaa1111', $1, '{projects.view}', $2)", [h('good'), x.membership]);
    await c.query(`INSERT INTO sp.api_keys (name, prefix, key_hash, scopes, membership_id, created_at, expires_at)
                   VALUES ('old key', 'sp_aaaa2222', $1, '{projects.view}', $2, now() - interval '2 days', now() - interval '1 day')`, [h('expired'), x.membership]);
  }, true);
  await as(null, null, async (c) => {
    assert.equal((await c.query('SELECT * FROM sp.api_key_resolve($1)', [h('good')])).rows[0].tenant_id, x.id);
    assert.equal((await c.query('SELECT * FROM sp.api_key_resolve($1)', [h('expired')])).rows.length, 0);
    assert.equal((await c.query('SELECT * FROM sp.api_keys')).rows.length, 0, 'without a tenant the app role sees no keys');
  });
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("UPDATE sp.api_keys SET scopes = '{users.view}' WHERE prefix = 'sp_aaaa1111'"), /permission denied|cannot be changed/);
    await fails(c, () => c.query("DELETE FROM sp.api_keys WHERE prefix = 'sp_aaaa1111'"), /permission denied|revoked, not deleted/);
    await c.query("UPDATE sp.api_keys SET revoked_at = now(), revoked_by = $1 WHERE prefix = 'sp_aaaa1111'", [x.admin]);
  }, true);
  await as(null, null, async (c) => assert.equal((await c.query('SELECT * FROM sp.api_key_resolve($1)', [h('good')])).rows.length, 0, 'revoked'));
  await as(x.id, x.admin, async (c) => {
    await c.query("INSERT INTO sp.api_keys (name, prefix, key_hash, scopes, membership_id) VALUES ('key two', 'sp_aaaa3333', $1, '{projects.view}', $2)", [h('std'), x.membership]);
  }, true);
  await owner.query("UPDATE sp.tenants SET plan = 'standard' WHERE id = $1", [x.id]);
  await as(null, null, async (c) => assert.equal((await c.query('SELECT * FROM sp.api_key_resolve($1)', [h('std')])).rows.length, 0, 'plan without integrations'));
  await owner.query("UPDATE sp.tenants SET plan = 'trial' WHERE id = $1", [x.id]);
});

test('plan limits are enforced by the database', async () => {
  const x = T.b;
  await owner.query("UPDATE sp.tenants SET plan = 'standard' WHERE id = $1", [x.id]);
  try {
    await as(x.id, x.admin, async (c) => {
      const p = await one(c, 'SELECT max_projects FROM sp.plans WHERE key = $1', ['standard']);
      const ins = () => c.query("INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1");
      for (let i = 0; i < p.max_projects; i++) await ins();
      await fails(c, ins, /plan_limit:projects:30/);
      const u = await one(c, 'SELECT * FROM sp.tenant_usage()');
      assert.deepEqual([u.plan, u.projects, u.max_projects], ['standard', 30, 30]);
    });
  } finally { await owner.query("UPDATE sp.tenants SET plan = 'trial' WHERE id = $1", [x.id]); }
});

test('events are written with the business change, and not when it rolls back', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await c.query("INSERT INTO sp.webhook_subscriptions (name, url, events, secret_enc) VALUES ('hook', 'https://example.com/h', '{project.status_changed}', 'enc')");
    const p = await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'ev' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id");
    await c.query("UPDATE sp.projects SET status = 'on_hold' WHERE id = $1", [p.id]);
    const e = await one(c, "SELECT event, payload FROM sp.integration_events WHERE entity_id = $1", [p.id]);
    assert.deepEqual([e.event, e.payload.from, e.payload.to], ['project.status_changed', 'active', 'on_hold']);
    assert.equal((await one(c, "SELECT count(*)::int n FROM sp.webhook_deliveries d JOIN sp.integration_events e ON e.id = d.event_id WHERE e.entity_id = $1", [p.id])).n, 1);
    await fails(c, () => c.query('UPDATE sp.integration_events SET payload = $1', [{}]), /permission denied|append-only/);
    await fails(c, () => c.query('INSERT INTO sp.integration_events (tenant_id, event, entity, entity_id, payload) VALUES ($1,$2,$3,$4,$5)', [x.id, 'x', 'y', p.id, {}]), /permission denied/);
  });                                                        // rolled back
  assert.equal((await one(owner, "SELECT count(*)::int n FROM sp.integration_events WHERE payload->>'code' IS NOT NULL AND tenant_id = $1", [x.id])).n, 0);
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("SELECT sp.emit_event($1, 'invoice.issued', 'invoices', gen_random_uuid(), '{}')", [x.id]), /permission denied/);
  });
});

test('sessions and sign-in history only through their functions', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query('SELECT * FROM sp.sessions'), /permission denied/);
    await fails(c, () => c.query('SELECT * FROM sp.login_events'), /permission denied/);
    await c.query('SELECT * FROM sp.tenant_login_history(10)');
    await c.query('SELECT * FROM sp.my_sessions()');
  });
  // without users.edit nobody can sign others out
  await as(x.id, null, async (c) => { await fails(c, () => c.query('SELECT sp.revoke_user_sessions($1)', [x.admin]), /permission denied/); });
});
