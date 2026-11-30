// Tests for migration 013: the council's records. Findings keep their content and are decided once by a person;
// approval requests accept only the short list of low-risk actions (never payments, PO approval, stock transfers,
// prices, contracts, final measurements, deletion, permissions or closing projects), are decided by a person and
// cannot be altered or deleted; runs are append-only; everything is isolated per tenant.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
let seq = 0;

async function as(tenantId, userId, fn, { commit = false } = {}) {
  await api.query('BEGIN');
  try {
    await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(api);
    await api.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await api.query('ROLLBACK').catch(() => {}); throw e; }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };

async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`AI ${k}`, `admin@${k}.ai.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.ai.test`])).id;
  const x = { id, admin };
  await as(id, admin, async (c) => {
    x.project = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id")).id;
    x.run = (await one(c, `INSERT INTO sp.ai_runs (scope, engine, agents, status, started_at) VALUES ('tenant','rules-v1','{orchestrator}','completed', now()) RETURNING id`)).id;
    x.finding = await finding(c, x);
  }, { commit: true });
  return x;
}
const finding = (c, x) => one(c, `INSERT INTO sp.ai_findings (run_id, agent_key, rule, severity, project_id, fingerprint, title_ar, title_en, detail_ar, detail_en, evidence)
  VALUES ($1,'project_management','pm_project_overdue','warning',$2,$3,'ع','t','ت','d','{"days_late":3}') RETURNING id`, [x.run, x.project, `fp-${++seq}`]).then((r) => r.id);
const proposal = (c, x, action = 'create_task', f = null) => one(c, `INSERT INTO sp.approval_requests (number, agent_key, finding_id, run_id, action, required_permission, project_id, payload)
  VALUES ($1,'project_management',$2,$3,$4,'tasks.create',$5,'{"title":"x"}') RETURNING id`, [`APR-${++seq}`, f, x.run, action, x.project]).then((r) => r.id);

before(async () => { await owner.connect(); await api.connect(); T.a = await setup('a'); T.b = await setup('b'); });
after(async () => { await owner.end(); await api.end(); });

test('findings: content is fixed; decided once, by a person, who is recorded', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const f = await finding(c, x);
    await fails(c, () => c.query("UPDATE sp.ai_findings SET title_ar = 'معدّل' WHERE id = $1", [f]), /permission denied|cannot be changed/);
    await fails(c, () => c.query("UPDATE sp.ai_findings SET evidence = '{}' WHERE id = $1", [f]), /permission denied|cannot be changed/);
    await fails(c, () => c.query('DELETE FROM sp.ai_findings WHERE id = $1', [f]), /permission denied|kept/);
    await c.query("UPDATE sp.ai_findings SET status = 'dismissed', decision_note = 'معروف' WHERE id = $1", [f]);
    const d = await one(c, 'SELECT decided_by, decided_at FROM sp.ai_findings WHERE id = $1', [f]);
    assert.equal(d.decided_by, x.admin);
    assert.ok(d.decided_at);
    await fails(c, () => c.query("UPDATE sp.ai_findings SET status = 'accepted' WHERE id = $1", [f]), /already decided/);
  });
  // without a user (an agent has no session) a finding cannot be decided
  await as(x.id, null, async (c) => {
    await fails(c, () => c.query("UPDATE sp.ai_findings SET status = 'accepted' WHERE id = $1", [x.finding]), /decided by a person/);
  });
});

test('approval requests: only low-risk actions can be proposed; sensitive ones are refused by the database', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    for (const a of ['create_task', 'draft_reorder_po', 'send_client_reminder']) await proposal(c, x, a);
    for (const a of ['execute_payment', 'approve_purchase_order', 'issue_purchase_order', 'transfer_stock', 'change_approved_price', 'edit_contract',
      'approve_final_measurements', 'delete_data', 'change_permissions', 'close_project']) {
      await fails(c, () => proposal(c, x, a), /approval_requests_action_check/);
    }
    await fails(c, () => c.query(`INSERT INTO sp.approval_requests (number, agent_key, action, required_permission, payload, status)
      VALUES ('APR-x','project_management','create_task','tasks.create','{}','executed')`), /starts pending/);
  });
});

test('approval requests: decided by a person, rejection needs a reason, the proposal cannot be altered or deleted', async () => {
  const x = T.a;
  await as(x.id, null, async (c) => {
    const r = await proposal(c, x);                              // the agent proposes (no user)…
    await fails(c, () => c.query("UPDATE sp.approval_requests SET status = 'executed', result = '{}' WHERE id = $1", [r]), /decided by a person/);
  });
  await as(x.id, x.admin, async (c) => {
    const r = await proposal(c, x);
    await fails(c, () => c.query("UPDATE sp.approval_requests SET payload = '{\"title\":\"other\"}' WHERE id = $1", [r]), /permission denied|cannot be changed/);
    await fails(c, () => c.query("UPDATE sp.approval_requests SET action = 'draft_reorder_po' WHERE id = $1", [r]), /permission denied|cannot be changed/);
    await fails(c, () => c.query("UPDATE sp.approval_requests SET status = 'rejected' WHERE id = $1", [r]), /needs a reason/);
    await fails(c, () => c.query("UPDATE sp.approval_requests SET status = 'executed' WHERE id = $1", [r]), /approval_requests_check/);
    await c.query(`UPDATE sp.approval_requests SET status = 'executed', result = '{"entity":"tasks"}' WHERE id = $1`, [r]);
    assert.equal((await one(c, 'SELECT decided_by FROM sp.approval_requests WHERE id = $1', [r])).decided_by, x.admin);
    await fails(c, () => c.query("UPDATE sp.approval_requests SET status = 'rejected', decision_note = 'تراجع' WHERE id = $1", [r]), /already decided/);
    await fails(c, () => c.query('DELETE FROM sp.approval_requests WHERE id = $1', [r]), /permission denied|kept/);
    // one pending request per finding
    const f = await finding(c, x);
    await proposal(c, x, 'create_task', f);
    await fails(c, () => proposal(c, x, 'create_task', f), /approval_requests_one_pending/);
  });
});

test('runs are append-only; memory dismissals are unique; everything is isolated per tenant', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query('UPDATE sp.ai_runs SET findings = 99 WHERE id = $1', [x.run]), /permission denied|append-only/);
    await fails(c, () => c.query('DELETE FROM sp.ai_runs WHERE id = $1', [x.run]), /permission denied|append-only/);
    await fails(c, () => c.query('TRUNCATE sp.ai_runs CASCADE'), /permission denied|append-only/);
    await c.query("INSERT INTO sp.ai_memory (kind, key, content) VALUES ('dismissal','fp-x','معروف')");
    await fails(c, () => c.query("INSERT INTO sp.ai_memory (kind, key, content) VALUES ('dismissal','fp-x','مرة أخرى')"), /ai_memory_dismissal/);
  });
  await as(T.b.id, T.b.admin, async (c) => {
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.ai_findings WHERE id = $1', [x.finding])).n, 0);
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.ai_runs WHERE id = $1', [x.run])).n, 0);
    await fails(c, () => c.query(`INSERT INTO sp.ai_findings (tenant_id, run_id, agent_key, rule, severity, fingerprint, title_ar, title_en, detail_ar, detail_en, evidence)
      VALUES ($1,$2,'a_b_c','r','info','fp','a','a','a','a','{}')`, [x.id, x.run]), /row-level security/);
  });
});

test('sign-in alerts: only this tenant\'s accounts, only for users.view, and only the flagged ones', async () => {
  await owner.query("UPDATE sp.users SET failed_logins = 4 WHERE email IN ('admin@a.ai.test','admin@b.ai.test')");
  try {
    await as(T.a.id, T.a.admin, async (c) => {
      const rows = (await c.query('SELECT * FROM sp.sign_in_alerts()')).rows;
      assert.deepEqual(rows.map((r) => r.user_id), [T.a.admin]);
      assert.deepEqual(Object.keys(rows[0]).sort(), ['failed_logins', 'full_name', 'locked', 'user_id']);
      await fails(c, () => c.query('SELECT failed_logins FROM sp.users'), /permission denied/);
    });
    await as(T.a.id, null, async (c) => assert.equal((await c.query('SELECT * FROM sp.sign_in_alerts()')).rows.length, 0));
  } finally { await owner.query("UPDATE sp.users SET failed_logins = 0 WHERE email IN ('admin@a.ai.test','admin@b.ai.test')"); }
});
