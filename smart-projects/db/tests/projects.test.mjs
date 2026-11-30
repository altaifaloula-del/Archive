// Tests for migration 004: numbering, sector stages and history, tasks, dependencies, scoped access, CRM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];

async function as(tenantId, userId, fn, { commit = false, client = api } = {}) {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    if (userId) await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const r = await fn(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await client.query('ROLLBACK'); throw e; }
}
const newProject = (c, k, extra = '') => one(c,
  `INSERT INTO sp.projects (branch_id, project_type_id, name ${extra ? ', ' + extra.split('=')[0] : ''})
   VALUES ($1, $2, 'مشروع' ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING *`, [T[k].branch, T[k].curtains]);

before(async () => {
  await owner.connect(); await api.connect();
  for (const k of ['p', 'q']) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Projects ${k}`, `admin@${k}.proj.test`, `Admin ${k}`]);
    T[k] = { id, admin: (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.proj.test`])).id };
    await as(id, T[k].admin, async (c) => {
      T[k].branch = (await one(c, 'SELECT id FROM sp.branches')).id;
      T[k].general = (await one(c, "SELECT id FROM sp.project_types WHERE key='general'")).id;
      T[k].curtains = (await one(c, `INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
        SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key='curtains_furnishings' RETURNING id`)).id;
    }, { commit: true });
  }
});
after(async () => { await owner.end(); await api.end(); });

test('new tenants get the general type in the {key, name} stage format', async () => {
  await as(T.p.id, null, async (c) => {
    const s = (await one(c, "SELECT default_stages FROM sp.project_types WHERE key='general'")).default_stages;
    assert.equal(typeof s[0], 'object');
    assert.equal(s[0].key, 'lead');
  });
});

test('project codes are sequential per tenant and year, and unique under concurrency', async () => {
  const year = new Date().getFullYear();
  const a1 = await as(T.p.id, T.p.admin, (c) => newProject(c, 'p'), { commit: true });
  const b1 = await as(T.q.id, T.q.admin, (c) => newProject(c, 'q'), { commit: true });
  assert.equal(a1.code, `P-${year}-0001`);
  assert.equal(b1.code, `P-${year}-0001`, 'each tenant has its own sequence');

  const clients = await Promise.all(Array.from({ length: 8 }, async () => {
    const c = new pg.Client({ connectionString: process.env.API_URL }); await c.connect(); return c;
  }));
  const codes = await Promise.all(clients.map((c) => as(T.p.id, T.p.admin, (x) => newProject(x, 'p'), { commit: true, client: c }).then((r) => r.code)));
  await Promise.all(clients.map((c) => c.end()));
  assert.equal(new Set(codes).size, 8);
  const nums = codes.map((x) => Number(x.split('-')[2])).sort((x, y) => x - y);
  assert.deepEqual(nums, [2, 3, 4, 5, 6, 7, 8, 9], 'gap-free');
});

test('a new project starts at the first stage of its sector; unknown stages are rejected', async () => {
  await as(T.p.id, T.p.admin, async (c) => {
    const p = await newProject(c, 'p');
    assert.equal(p.stage_key, 'inquiry');
    assert.equal(p.status, 'active');
    await assert.rejects(c.query("UPDATE sp.projects SET stage_key='painting' WHERE id=$1", [p.id]), /not defined for this project type/);
  });
});

test('stage and status changes are recorded with note and actor; closing stamps closed_at', async () => {
  await as(T.p.id, T.p.admin, async (c) => {
    const p = await newProject(c, 'p');
    await c.query("SELECT set_config('app.change_note', 'تم القياس في الموقع', true)");
    await c.query("UPDATE sp.projects SET stage_key='measuring' WHERE id=$1", [p.id]);
    await c.query("SELECT set_config('app.change_note', '', true)");
    const closed = await one(c, "UPDATE sp.projects SET status='closed' WHERE id=$1 RETURNING closed_at", [p.id]);
    assert.ok(closed.closed_at);
    const h = (await c.query('SELECT from_stage, to_stage, from_status, to_status, note, changed_by FROM sp.project_stage_history WHERE project_id=$1 ORDER BY id', [p.id])).rows;
    assert.deepEqual(h.map((x) => [x.from_stage, x.to_stage, x.to_status]),
      [[null, 'inquiry', 'active'], ['inquiry', 'measuring', 'active'], ['measuring', 'measuring', 'closed']]);
    assert.equal(h[1].note, 'تم القياس في الموقع');
    assert.equal(h[1].changed_by, T.p.admin);
    const reopened = await one(c, "UPDATE sp.projects SET status='active' WHERE id=$1 RETURNING closed_at", [p.id]);
    assert.equal(reopened.closed_at, null);
  });
});

test('stage history is append-only for the API role', async () => {
  await assert.rejects(as(T.p.id, null, (c) => c.query('DELETE FROM sp.project_stage_history')), /permission denied/);
  await assert.rejects(as(T.p.id, null, (c) => c.query("UPDATE sp.project_stage_history SET note='x'")), /permission denied/);
});

test('a stage in use cannot be removed from the project type', async () => {
  await assert.rejects(as(T.p.id, T.p.admin, async (c) => {
    await newProject(c, 'p');
    await c.query(`UPDATE sp.project_types SET default_stages = (
      SELECT jsonb_agg(s) FROM jsonb_array_elements(default_stages) s WHERE s->>'key' <> 'inquiry') WHERE id=$1`, [T.p.curtains]);
  }), /still used by projects/);
});

test('tasks: done forces 100% and completion time; reopening clears it; stage must belong to the sector', async () => {
  await as(T.p.id, T.p.admin, async (c) => {
    const p = await newProject(c, 'p');
    const t = await one(c, "INSERT INTO sp.tasks (project_id, title, stage_key, progress) VALUES ($1,'تفصيل ستائر الصالة','tailoring',40) RETURNING *", [p.id]);
    const done = await one(c, "UPDATE sp.tasks SET status='done' WHERE id=$1 RETURNING progress, completed_at", [t.id]);
    assert.equal(done.progress, 100); assert.ok(done.completed_at);
    const re = await one(c, "UPDATE sp.tasks SET status='in_progress' WHERE id=$1 RETURNING completed_at", [t.id]);
    assert.equal(re.completed_at, null);
    await c.query('SAVEPOINT s');
    await assert.rejects(c.query("INSERT INTO sp.tasks (project_id, title, stage_key) VALUES ($1,'x','painting')", [p.id]), /not defined/);
    await c.query('ROLLBACK TO s');
    await assert.rejects(c.query("INSERT INTO sp.tasks (project_id, title, start_date, due_date) VALUES ($1,'x','2026-05-02','2026-05-01')", [p.id]), /check constraint/);
  });
});

test('dependencies: no self, no cycles, no cross-project links', async () => {
  await as(T.p.id, T.p.admin, async (c) => {
    const p = await newProject(c, 'p'), p2 = await newProject(c, 'p');
    const mk = async (title, proj = p.id) => (await one(c, 'INSERT INTO sp.tasks (project_id, title) VALUES ($1,$2) RETURNING id', [proj, title])).id;
    const a = await mk('قياس'), b = await mk('تفصيل'), d = await mk('تركيب'), other = await mk('آخر', p2.id);
    const dep = (x, y) => c.query('INSERT INTO sp.task_dependencies (task_id, depends_on_id) VALUES ($1,$2)', [x, y]);
    await dep(b, a); await dep(d, b);
    await c.query('SAVEPOINT s');
    await assert.rejects(dep(a, d), /cycle/); await c.query('ROLLBACK TO s');
    await assert.rejects(dep(a, a), /cycle|check constraint/); await c.query('ROLLBACK TO s');
    await assert.rejects(dep(a, other), /same project/); await c.query('ROLLBACK TO s');
  });
});

test('scoped access: project and branch scopes are honoured by can_project / can_branch', async () => {
  const pm = (await one(owner, "INSERT INTO sp.users (email, full_name) VALUES ('pm@p.proj.test','PM') RETURNING id")).id;
  const [mine, other] = await as(T.p.id, T.p.admin, async (c) => {
    const x = await newProject(c, 'p'), y = await newProject(c, 'p');
    const m = (await one(c, 'INSERT INTO sp.memberships (user_id) VALUES ($1) RETURNING id', [pm])).id;
    const role = (await one(c, "SELECT id FROM sp.roles WHERE key='project_manager'")).id;
    await c.query("INSERT INTO sp.role_assignments (membership_id, role_id, scope_type, scope_id) VALUES ($1,$2,'project',$3)", [m, role, x.id]);
    return [x.id, y.id];
  }, { commit: true });
  await as(T.p.id, pm, async (c) => {
    const can = async (perm, id) => (await one(c, 'SELECT sp.can_project($1,$2) ok', [perm, id])).ok;
    assert.equal(await can('projects.view', mine), true);
    assert.equal(await can('tasks.create', mine), true);
    assert.equal(await can('projects.view', other), false);
    assert.equal(await can('projects.approve', mine), false, 'PM cannot close projects');
    assert.equal((await one(c, 'SELECT sp.can_branch($1,$2) ok', ['projects.create', T.p.branch])).ok, false);
  });
  await as(T.p.id, T.p.admin, async (c) => {
    assert.equal((await one(c, 'SELECT sp.can_branch($1,$2) ok', ['projects.create', T.p.branch])).ok, true);
  });
});

test('technicians no longer hold tasks.edit (assignee rule replaces it)', async () => {
  await as(T.p.id, null, async (c) => {
    const r = await c.query("SELECT 1 FROM sp.role_permissions rp JOIN sp.roles r ON r.id=rp.role_id WHERE r.key='technician' AND rp.permission_key='tasks.edit'");
    assert.equal(r.rowCount, 0);
    const v = await c.query("SELECT 1 FROM sp.role_permissions rp JOIN sp.roles r ON r.id=rp.role_id WHERE r.key='technician' AND rp.permission_key='tasks.view'");
    assert.equal(v.rowCount, 1);
  });
});

test('CRM: interactions follow their contact; tenants cannot see each other’s tasks or interactions', async () => {
  const ids = await as(T.p.id, T.p.admin, async (c) => {
    const ct = (await one(c, "INSERT INTO sp.contacts (kind, name, phone) VALUES ('customer','أبو فهد','0500000000') RETURNING id")).id;
    await c.query("INSERT INTO sp.contact_interactions (contact_id, kind, summary, follow_up_at) VALUES ($1,'call','طلب زيارة قياس', now() + interval '1 day')", [ct]);
    const p = await newProject(c, 'p');
    const t = (await one(c, "INSERT INTO sp.tasks (project_id, title) VALUES ($1,'مهمة') RETURNING id", [p.id])).id;
    return { ct, t };
  }, { commit: true });
  await as(T.q.id, T.q.admin, async (c) => {
    assert.equal((await c.query('SELECT 1 FROM sp.tasks WHERE id=$1', [ids.t])).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.contact_interactions WHERE contact_id=$1', [ids.ct])).rowCount, 0);
    assert.equal((await c.query("UPDATE sp.tasks SET title='x' WHERE id=$1", [ids.t])).rowCount, 0);
  });
  await as(T.p.id, T.p.admin, async (c) => {
    await c.query('DELETE FROM sp.contacts WHERE id=$1', [ids.ct]);
    assert.equal((await c.query('SELECT 1 FROM sp.contact_interactions WHERE contact_id=$1', [ids.ct])).rowCount, 0);
  });
});

test('today() follows the business time zone, not the server’s UTC clock', async () => {
  const riyadh = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
  const r = await one(api, "SELECT sp.today()::text d");
  assert.equal(r.d, riyadh);
  await api.query('BEGIN');
  await api.query("SELECT set_config('app.timezone', 'Pacific/Kiritimati', true)");
  const k = await one(api, 'SELECT sp.today()::text d');
  await api.query('ROLLBACK');
  assert.equal(k.d, new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date()));
});
