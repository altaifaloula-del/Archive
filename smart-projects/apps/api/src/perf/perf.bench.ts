// Phase 14 performance benchmark (npm run test:perf). Seeds one organisation with a realistic year of data, then measures
// the main screens' API calls sequentially and under concurrency, against budgets. Prints a table and fails on a breach.
// Volumes: 2 000 projects, 20 000 tasks, 5 000 contacts, 1 000 items, 2 000 quotations with 12 000 lines, 10 000 openings.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../app';
import { hashPassword } from '../common/crypto';
import { config } from '../config';

const PW = 'Strong-Pass-2026';
const N = { projects: 2000, tasksPer: 10, contacts: 5000, items: 1000, quotations: 2000, linesPer: 6, openingsPer: 5 };

async function seed(owner: Client) {
  await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', ['PERF', 'admin@perf.p14.test', 'مدير']);
  await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', ['admin@perf.p14.test', await hashPassword(PW)]);
  const t = (await owner.query("SELECT tenant_id FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE u.email = 'admin@perf.p14.test'")).rows[0].tenant_id;
  const u = (await owner.query("SELECT id FROM sp.users WHERE email = 'admin@perf.p14.test'")).rows[0].id;
  await owner.query("UPDATE sp.tenants SET plan = 'enterprise' WHERE id = $1", [t]);
  await owner.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.user_id', $2, false)", [t, u]);
  await owner.query(`INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
                     SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key = 'curtains_furnishings'`);
  await owner.query('SELECT sp.seed_curtain_categories()');
  const s0 = performance.now();
  await owner.query(`INSERT INTO sp.contacts (kind, name, phone, city) SELECT CASE WHEN g % 10 = 0 THEN 'supplier' ELSE 'customer' END,
                     'جهة اتصال ' || g, '+9665' || lpad(g::text, 8, '0'), (ARRAY['الرياض','جدة','الدمام','مكة'])[1 + g % 4] FROM generate_series(1, $1) g`, [N.contacts]);
  await owner.query(`INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price, cost_price, fabric_width_mm)
                     SELECT (SELECT id FROM sp.item_categories WHERE key = 'curtain_fabric'), 'fabric', 'SKU-' || lpad(g::text, 5, '0'), 'قماش ' || g, 'm', 50 + g % 200, 20 + g % 100, 2800
                     FROM generate_series(1, $1) g`, [N.items]);
  await owner.query(`INSERT INTO sp.projects (branch_id, project_type_id, name, client_contact_id, due_date, site_city, stage_key)
                     SELECT (SELECT id FROM sp.branches LIMIT 1), (SELECT id FROM sp.project_types LIMIT 1), 'مشروع رقم ' || g,
                            (SELECT id FROM sp.contacts WHERE kind = 'customer' ORDER BY id OFFSET (g % 4000) LIMIT 1),
                            sp.today() + (g % 120) - 30, 'الرياض', (SELECT default_stages->(g % 8)->>'key' FROM sp.project_types LIMIT 1)
                     FROM generate_series(1, $1) g`, [N.projects]);
  await owner.query(`INSERT INTO sp.tasks (project_id, title, status, priority, due_date)
                     SELECT p.id, 'مهمة ' || g, (ARRAY['todo','in_progress','review','done'])[1 + g % 4], 'normal', sp.today() + (g % 40) - 20
                     FROM sp.projects p, generate_series(1, $1) g`, [N.tasksPer]);
  await owner.query(`WITH s AS (INSERT INTO sp.sites (project_id, name) SELECT id, 'الموقع' FROM sp.projects RETURNING id, project_id),
                          f AS (INSERT INTO sp.floors (project_id, site_id, name, level) SELECT project_id, id, 'الأرضي', 0 FROM s RETURNING id, project_id)
                     INSERT INTO sp.rooms (project_id, floor_id, name) SELECT project_id, id, 'الصالة' FROM f`);
  await owner.query(`INSERT INTO sp.openings (project_id, room_id, label, kind, product, width_mm, height_mm, mount, length_type, track_height_mm, quantity)
                     SELECT r.project_id, r.id, 'نافذة ' || g, 'window', 'curtain', 1000 + g * 300, 1800, 'wall', 'floor', 2700, 1
                     FROM sp.rooms r, generate_series(1, $1) g`, [N.openingsPer]);
  await owner.query(`INSERT INTO sp.quotations (project_id, number, title, client_contact_id, valid_until)
                     SELECT p.id, 'Q-PERF-' || lpad(row_number() OVER ()::text, 5, '0'), 'عرض ' || p.name, p.client_contact_id, sp.today() + 30
                     FROM sp.projects p LIMIT $1`, [N.quotations]);
  await owner.query(`INSERT INTO sp.quotation_versions (quotation_id, version) SELECT id, 1 FROM sp.quotations`);
  await owner.query(`INSERT INTO sp.quotation_lines (version_id, sort, kind, item_id, description, quantity, unit, unit_price, vat_rate, unit_cost)
                     SELECT v.id, g, 'material', (SELECT id FROM sp.items ORDER BY sku OFFSET (g * 37 % 1000) LIMIT 1), 'بند ' || g, 10 + g, 'm', 80 + g, 15, 40 + g
                     FROM sp.quotation_versions v, generate_series(1, $1) g`, [N.linesPer]);
  await owner.query('ANALYZE');
  const counts = (await owner.query(`SELECT (SELECT count(*) FROM sp.projects)::int projects, (SELECT count(*) FROM sp.tasks)::int tasks, (SELECT count(*) FROM sp.contacts)::int contacts,
    (SELECT count(*) FROM sp.items)::int items, (SELECT count(*) FROM sp.quotation_lines)::int quotation_lines, (SELECT count(*) FROM sp.openings)::int openings,
    (SELECT count(*) FROM sp.audit_log)::int audit_rows`)).rows[0];
  return { counts, seconds: Math.round((performance.now() - s0) / 100) / 10, tenant: t };
}

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function main() {
  config.loginRateLimit = 10_000;
  config.apiRateLimit = 1_000_000;
  const owner = new Client({ connectionString: process.env.OWNER_URL });
  await owner.connect();
  const seeded = await seed(owner);
  const app = await createApp(); await app.init(); const server = app.getHttpServer();
  const agent = request.agent(server);
  const login = await agent.post('/auth/login').set('x-sp-csrf', '1').send({ email: 'admin@perf.p14.test', password: PW });
  assert.equal(login.body.status, 'ok');
  const project = (await owner.query('SELECT id FROM sp.projects ORDER BY code OFFSET 1000 LIMIT 1')).rows[0].id;
  const quotation = (await owner.query('SELECT id FROM sp.quotations ORDER BY number OFFSET 500 LIMIT 1')).rows[0].id;
  // [label, method, path, budget p95 ms, runs]
  const cases: [string, 'get' | 'post', string, number, number][] = [
    ['Dashboard', 'get', '/dashboard/summary', 400, 20],
    ['Projects list (2 000)', 'get', '/projects', 600, 20],
    ['Projects search', 'get', `/projects?q=${encodeURIComponent('مشروع رقم 15')}`, 400, 20],
    ['Project detail', 'get', `/projects/${project}`, 250, 30],
    ['Project tasks (kanban)', 'get', `/projects/${project}/tasks`, 250, 30],
    ['Project measurements', 'get', `/projects/${project}/measurements`, 300, 20],
    ['Contacts search (5 000)', 'get', `/contacts?q=${encodeURIComponent('جهة اتصال 42')}`, 300, 20],
    ['Catalogue (1 000 items)', 'get', '/items?limit=500', 500, 20],
    ['Quotation editor', 'get', `/quotations/${quotation}`, 300, 30],
    ['My tasks', 'get', '/my-tasks', 300, 20],
    ['Report: projects (2 000 rows)', 'get', '/reports/projects', 1500, 10],
    ['Report: quantities (12 000 lines)', 'get', '/reports/quantities', 1500, 10],
    ['Report: quotations', 'get', '/reports/quotations', 1500, 10],
    ['Excel export: projects', 'get', '/reports/projects/export?format=xlsx', 3000, 5],
    ['Advisory council (all advisors)', 'post', '/ai/runs', 8000, 3],
  ];
  const results: { label: string; p50: number; p95: number; budget: number; ok: boolean }[] = [];
  for (const [label, m, path, budget, runs] of cases) {
    const xs: number[] = [];
    for (let i = 0; i < runs + 1; i++) {
      const t0 = performance.now();
      const r = await (agent as any)[m](path).set('x-sp-csrf', '1').send(m === 'post' ? {} : undefined);
      const ms = performance.now() - t0;
      assert.ok(r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      if (i > 0) xs.push(ms);                                 // the first call warms caches
    }
    results.push({ label, p50: Math.round(pct(xs, 50)), p95: Math.round(pct(xs, 95)), budget, ok: pct(xs, 95) <= budget });
  }
  // Concurrency: 20 simultaneous users mixing the common screens, 200 requests.
  const mix = ['/dashboard/summary', '/projects', `/projects/${project}`, `/projects/${project}/tasks`, `/quotations/${quotation}`, '/my-tasks'];
  const c0 = performance.now(); const lat: number[] = []; let errors = 0;
  await Promise.all(Array.from({ length: 20 }, async (_, w) => {
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const r = await agent.get(mix[(w + i) % mix.length]);
      lat.push(performance.now() - t0); if (r.status >= 300) errors++;
    }
  }));
  const wall = (performance.now() - c0) / 1000;
  const conc = { requests: lat.length, errors, rps: Math.round(lat.length / wall), p50: Math.round(pct(lat, 50)), p95: Math.round(pct(lat, 95)), budget: 1500 };
  // Isolation under load: another organisation still sees nothing of this one.
  await owner.query("SELECT sp.provision_tenant('PERF2','PERF2','admin@perf2.p14.test','x')");
  await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', ['admin@perf2.p14.test', await hashPassword(PW)]);
  const other = request.agent(server);
  await other.post('/auth/login').set('x-sp-csrf', '1').send({ email: 'admin@perf2.p14.test', password: PW });
  const leak = (await other.get('/projects')).body.length;

  console.log(JSON.stringify({ seeded, results, concurrency: conc, isolation: { otherTenantProjects: leak } }, null, 2));
  console.table(results);
  await app.close(); await owner.end();
  const breached = results.filter((r) => !r.ok);
  assert.equal(leak, 0, 'isolation under load');
  assert.equal(conc.errors, 0, 'no errors under concurrency');
  assert.ok(conc.p95 <= conc.budget, `concurrency p95 ${conc.p95} ms > ${conc.budget} ms`);
  assert.deepEqual(breached.map((b) => `${b.label}: p95 ${b.p95} ms > ${b.budget} ms`), []);
}
main().catch((e) => { console.error(e); process.exit(1); });
