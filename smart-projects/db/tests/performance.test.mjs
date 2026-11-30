// Test for migration 016: sp.visible_projects(permission) gives exactly the projects sp.can_project allows, for users
// granted at every scope (tenant, company, branch, project), for users with no grant, and across tenants.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
const X = {};
before(async () => {
  await owner.connect(); await api.connect();
  const t = (await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', ['VIS', 'admin@vis.test', 'Admin'])).id;
  const t2 = (await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', ['VIS2', 'admin@vis2.test', 'Admin2'])).id;
  X.t = t; X.t2 = t2;
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [t]);
  const company = (await one(owner, 'SELECT id FROM sp.companies LIMIT 1')).id;
  const b1 = (await one(owner, 'SELECT id FROM sp.branches LIMIT 1')).id;
  const b2 = (await one(owner, "INSERT INTO sp.branches (company_id, code, name_ar) VALUES ($1, 'JED', 'فرع جدة') RETURNING id", [company])).id;
  const type = (await one(owner, "INSERT INTO sp.project_types (key, name_ar, name_en, default_stages) VALUES ('g', 'عام', 'General', '[]') RETURNING id")).id;
  X.projects = [];
  for (const [b, n] of [[b1, 4], [b2, 3]]) for (let i = 0; i < n; i++) X.projects.push((await one(owner, 'INSERT INTO sp.projects (branch_id, project_type_id, name) VALUES ($1,$2,$3) RETURNING id', [b, type, `p${i}`])).id);
  const role = (await one(owner, "SELECT id FROM sp.roles WHERE key = 'project_manager'")).id;
  const mk = async (email, scope, scopeId) => {
    const u = (await one(owner, 'INSERT INTO sp.users (email, full_name) VALUES ($1, $2) RETURNING id', [email, email])).id;
    const m = (await one(owner, "INSERT INTO sp.memberships (user_id, kind) VALUES ($1, 'staff') RETURNING id", [u])).id;
    if (scope) await owner.query('INSERT INTO sp.role_assignments (membership_id, role_id, scope_type, scope_id) VALUES ($1,$2,$3,$4)', [m, role, scope, scopeId]);
    return u;
  };
  X.users = {
    tenant: await mk('t@vis.test', 'tenant', null), company: await mk('c@vis.test', 'company', company), branch: await mk('b@vis.test', 'branch', b2),
    project: await mk('p@vis.test', 'project', X.projects[1]), none: await mk('n@vis.test', null, null),
  };
});
after(async () => { await owner.end(); await api.end(); });

test('visible_projects equals can_project for every scope, and nothing crosses tenants', async () => {
  const expected = { tenant: 7, company: 7, branch: 3, project: 1, none: 0 };
  for (const [scope, u] of Object.entries(X.users)) {
    for (const perm of ['projects.view', 'finance.view', 'users.edit']) {
      await api.query('BEGIN');
      await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [X.t, u]);
      const a = (await api.query('SELECT p.id FROM sp.projects p WHERE sp.can_project($1, p.id) ORDER BY 1', [perm])).rows.map((r) => r.id);
      const b = (await api.query('SELECT id FROM sp.projects WHERE id IN (SELECT sp.visible_projects($1)) ORDER BY 1', [perm])).rows.map((r) => r.id);
      await api.query('ROLLBACK');
      assert.deepEqual(b, a, `${scope} / ${perm}`);
      if (perm === 'projects.view') assert.equal(b.length, expected[scope], scope);
      if (perm === 'users.edit') assert.equal(b.length, 0, 'a project manager has no users.edit');
    }
  }
  await api.query('BEGIN');
  await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [X.t2, X.users.tenant]);
  assert.equal((await api.query("SELECT count(*)::int n FROM sp.visible_projects('projects.view')")).rows[0].n, 0, 'another tenant: nothing');
  await api.query('ROLLBACK');
});
