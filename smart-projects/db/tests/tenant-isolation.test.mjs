// Database-level tests for tenant isolation, RBAC and the audit log.
// Run through db/scripts/test-db.sh (needs OWNER_URL and API_URL).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {}; // tenants: { a: {id, adminUser, branch, type}, b: {...} }

// Run fn inside a transaction as the API role with the given tenant/user context; always rolls back.
async function as(tenantId, userId, fn) {
  await api.query('BEGIN');
  try {
    if (tenantId) await api.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    if (userId) await api.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return await fn(api);
  } finally {
    await api.query('ROLLBACK');
  }
}
// Like `as` but commits, for fixtures.
async function commitAs(tenantId, userId, fn) {
  await api.query('BEGIN');
  await api.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  if (userId) await api.query("SELECT set_config('app.user_id', $1, true)", [userId]);
  try { const r = await fn(api); await api.query('COMMIT'); return r; }
  catch (e) { await api.query('ROLLBACK'); throw e; }
}
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];

before(async () => {
  await owner.connect(); await api.connect();
  for (const [k, name, email] of [['a', 'شركة أ', 'admin@a.test'], ['b', 'شركة ب', 'admin@b.test']]) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$2,$3,$4) AS id', [name, name, email, 'Admin ' + k]);
    T[k] = { id };
  }
  for (const k of ['a', 'b']) {
    await as(T[k].id, null, async (c) => {
      T[k].branch = (await one(c, 'SELECT id FROM sp.branches')).id;
      T[k].company = (await one(c, 'SELECT id FROM sp.companies')).id;
      T[k].type = (await one(c, "SELECT id FROM sp.project_types WHERE key='general'")).id;
      T[k].admin = (await one(c, 'SELECT user_id FROM sp.memberships')).user_id;
    });
    T[k].project = await commitAs(T[k].id, T[k].admin, async (c) =>
      (await one(c, `INSERT INTO sp.projects (branch_id, project_type_id, code, name)
                     VALUES ($1,$2,'P-001','مشروع ${k}') RETURNING id`, [T[k].branch, T[k].type])).id);
  }
});
after(async () => { await owner.end(); await api.end(); });

test('API role is not superuser and cannot bypass RLS', async () => {
  const r = await one(api, 'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
  assert.equal(r.rolsuper, false);
  assert.equal(r.rolbypassrls, false);
});

test('each tenant sees only its own rows in every tenant table', async () => {
  const tables = ['companies', 'branches', 'memberships', 'roles', 'role_permissions',
                  'role_assignments', 'project_types', 'contacts', 'projects', 'audit_log', 'tenants'];
  for (const k of ['a', 'b']) {
    await as(T[k].id, null, async (c) => {
      for (const t of tables) {
        const col = t === 'tenants' ? 'id' : 'tenant_id';
        const r = await one(c, `SELECT count(*)::int n, count(*) FILTER (WHERE ${col} <> $1)::int foreign FROM sp.${t}`, [T[k].id]);
        assert.equal(r.foreign, 0, `${t}: leaked rows from another tenant`);
        if (!['contacts'].includes(t)) assert.ok(r.n > 0, `${t}: expected own rows`);
      }
    });
  }
});

test('no tenant context: reads return nothing and writes are rejected', async () => {
  await as(null, null, async (c) => {
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.projects')).n, 0);
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.companies')).n, 0);
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.users')).n, 0);
  });
  await assert.rejects(as(null, null, (c) => c.query("INSERT INTO sp.contacts (kind, name) VALUES ('customer','x')")));
});

test('cannot insert a row into another tenant', async () => {
  await assert.rejects(
    as(T.a.id, null, (c) => c.query("INSERT INTO sp.contacts (tenant_id, kind, name) VALUES ($1,'customer','x')", [T.b.id])),
    /row-level security/);
});

test('cannot move a row to another tenant', async () => {
  await assert.rejects(
    as(T.a.id, null, (c) => c.query('UPDATE sp.projects SET tenant_id = $1 WHERE id = $2', [T.b.id, T.a.project])),
    /row-level security/);
});

test("cannot update or delete another tenant's row by id", async () => {
  await as(T.a.id, null, async (c) => {
    assert.equal((await c.query("UPDATE sp.projects SET name='hacked' WHERE id=$1", [T.b.project])).rowCount, 0);
    assert.equal((await c.query('DELETE FROM sp.projects WHERE id=$1', [T.b.project])).rowCount, 0);
  });
  await as(T.b.id, null, async (c) => {
    assert.equal((await one(c, 'SELECT name FROM sp.projects WHERE id=$1', [T.b.project])).name, 'مشروع b');
  });
});

test("cannot reference another tenant's branch, even knowing its id", async () => {
  await assert.rejects(
    as(T.a.id, null, (c) => c.query(
      "INSERT INTO sp.projects (branch_id, project_type_id, code, name) VALUES ($1,$2,'X-1','x')", [T.b.branch, T.a.type])),
    /foreign key/);
});

test("users of another tenant are invisible", async () => {
  await as(T.a.id, T.a.admin, async (c) => {
    const emails = (await c.query('SELECT email FROM sp.users')).rows.map((r) => r.email);
    assert.deepEqual(emails, ['admin@a.test']);
  });
});

test('audit log is append-only for the API role and for the owner', async () => {
  await assert.rejects(as(T.a.id, null, (c) => c.query('UPDATE sp.audit_log SET action = action')), /permission denied/);
  await assert.rejects(as(T.a.id, null, (c) => c.query('DELETE FROM sp.audit_log')), /permission denied/);
  await owner.query('BEGIN');
  await owner.query("SELECT set_config('app.tenant_id', $1, true)", [T.a.id]);
  await assert.rejects(owner.query('DELETE FROM sp.audit_log'), /append-only/);
  await owner.query('ROLLBACK');
});

test('role assignment changes are audited with before/after', async () => {
  await as(T.a.id, T.a.admin, async (c) => {
    const role = (await one(c, "SELECT id FROM sp.roles WHERE key='auditor'")).id;
    const m = (await one(c, 'SELECT id FROM sp.memberships')).id;
    const ra = (await one(c, "INSERT INTO sp.role_assignments (membership_id, role_id, scope_type) VALUES ($1,$2,'tenant') RETURNING id", [m, role])).id;
    await c.query('DELETE FROM sp.role_assignments WHERE id=$1', [ra]);
    const rows = (await c.query("SELECT action, actor_user_id, before, after FROM sp.audit_log WHERE entity='role_assignments' AND entity_id=$1 ORDER BY id", [ra])).rows;
    assert.deepEqual(rows.map((r) => r.action), ['insert', 'delete']);
    assert.equal(rows[0].actor_user_id, T.a.admin);
    assert.equal(rows[1].before.role_id, role);
    assert.equal(rows[1].after, null);
  });
});

test('permission checks honour scope (tenant / branch / project)', async () => {
  await as(T.a.id, T.a.admin, async (c) => {
    const has = async (u, p, s = {}) => (await one(c, 'SELECT sp.has_permission($1,$2,$3,$4,$5) ok',
      [u, p, s.company ?? null, s.branch ?? null, s.project ?? null])).ok;

    assert.equal(await has(T.a.admin, 'projects.approve', { project: T.a.project }), true);
    assert.equal(await has(T.a.admin, 'audit_log.delete'), false, 'no one can delete audit log');

    // A project manager scoped to a single project.
    const pm = (await one(c, "INSERT INTO sp.users (id, email, full_name) VALUES (gen_random_uuid(),'pm@a.test','PM') RETURNING id")
      .catch(() => null))?.id;
    assert.equal(pm, undefined, 'RETURNING a user without membership must not be visible');
  });

  // Create the PM through a committed fixture so the membership makes them visible.
  const pmId = (await one(owner, "INSERT INTO sp.users (email, full_name) VALUES ('pm@a.test','PM') RETURNING id")).id;
  const otherProject = await commitAs(T.a.id, T.a.admin, async (c) => {
    const m = (await one(c, 'INSERT INTO sp.memberships (user_id) VALUES ($1) RETURNING id', [pmId])).id;
    const role = (await one(c, "SELECT id FROM sp.roles WHERE key='project_manager'")).id;
    await c.query("INSERT INTO sp.role_assignments (membership_id, role_id, scope_type, scope_id) VALUES ($1,$2,'project',$3)", [m, role, T.a.project]);
    return (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, code, name) VALUES ($1,$2,'P-002','آخر') RETURNING id", [T.a.branch, T.a.type])).id;
  });
  await as(T.a.id, pmId, async (c) => {
    const has = async (p, project) => (await one(c, 'SELECT sp.has_permission($1,$2,NULL,NULL,$3) ok', [pmId, p, project])).ok;
    assert.equal(await has('projects.edit', T.a.project), true);
    assert.equal(await has('projects.edit', otherProject), false, 'PM must not edit projects outside scope');
    assert.equal(await has('finance.approve', T.a.project), false);
    assert.equal(await has('users.create', T.a.project), false);
  });
  // The same PM user has no rights at all in tenant B.
  await as(T.b.id, pmId, async (c) => {
    assert.equal((await one(c, "SELECT sp.has_permission($1,'projects.view',NULL,NULL,$2) ok", [pmId, T.b.project])).ok, false);
  });
});

test('system role matrix: auditor and portals cannot change data they should not', async () => {
  await as(T.a.id, null, async (c) => {
    const grants = async (role, pattern) => (await c.query(
      `SELECT rp.permission_key FROM sp.role_permissions rp JOIN sp.roles r ON r.id = rp.role_id
       WHERE r.key = $1 AND rp.permission_key ~ $2 ORDER BY 1`, [role, pattern])).rows.map((r) => r.permission_key);
    assert.deepEqual(await grants('auditor', '\\.(create|edit|delete|approve)$'), []);
    assert.deepEqual(await grants('customer', '^(users|roles|settings|integrations|audit_log|purchase_orders|inventory)\\.'), []);
    assert.deepEqual(await grants('supplier', '^(projects|quotations|users|roles|audit_log|inventory)\\.'), []);
    assert.deepEqual(await grants('technician', '^(finance|payments)\\.'), []);
    // Every role except tenant_admin is barred from users/roles/settings writes.
    const r = await one(c, `SELECT count(*)::int n FROM sp.role_permissions rp JOIN sp.roles r ON r.id = rp.role_id
       WHERE r.key <> 'tenant_admin' AND rp.permission_key ~ '^(users|roles|settings|integrations)\\.(create|edit|delete)$'`);
    assert.equal(r.n, 0);
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.roles WHERE is_system')).n, 14);
  });
});

test('API role cannot provision tenants or write the permission catalogue', async () => {
  await assert.rejects(as(null, null, (c) => c.query("SELECT sp.provision_tenant('x','x','x@x.test','x')")), /permission denied/);
  await assert.rejects(as(T.a.id, null, (c) => c.query("INSERT INTO sp.permissions (key) VALUES ('x.view')")), /permission denied/);
  await assert.rejects(as(T.a.id, null, (c) => c.query('DELETE FROM sp.tenants')), /permission denied/);
});

test('login lookup returns only the memberships of that email', async () => {
  const rows = (await api.query('SELECT tenant_id FROM sp.auth_lookup($1)', ['admin@b.test'])).rows;
  assert.deepEqual(rows.map((r) => r.tenant_id), [T.b.id]);
  assert.equal((await api.query('SELECT 1 FROM sp.auth_lookup($1)', ['nobody@x.test'])).rowCount, 0);
});

test('data constraints: dates, budget, project code uniqueness per tenant', async () => {
  await assert.rejects(as(T.a.id, null, (c) => c.query(
    "INSERT INTO sp.projects (branch_id, project_type_id, code, name, start_date, due_date) VALUES ($1,$2,'D-1','x','2026-02-01','2026-01-01')",
    [T.a.branch, T.a.type])), /check constraint/);
  await assert.rejects(as(T.a.id, null, (c) => c.query(
    "INSERT INTO sp.projects (branch_id, project_type_id, code, name, budget) VALUES ($1,$2,'D-2','x',-1)",
    [T.a.branch, T.a.type])), /check constraint/);
  await assert.rejects(as(T.a.id, null, (c) => c.query(
    "INSERT INTO sp.projects (branch_id, project_type_id, code, name) VALUES ($1,$2,'P-001','dup')",
    [T.a.branch, T.a.type])), /duplicate key/);
  // Same code is fine in a different tenant (already exists as P-001 in both).
});
