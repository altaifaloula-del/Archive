// Phase 3 end-to-end tests over HTTP: CRM, projects with sector stages, scoped access, tasks, dependencies.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../app';
import { hashPassword } from '../common/crypto';
import { config } from '../config';

const PW = 'Strong-Pass-2026';
let app: Awaited<ReturnType<typeof createApp>>;
let server: any;
const owner = new Client({ connectionString: process.env.OWNER_URL });
const year = new Date().getFullYear();
const isoDay = (offset: number) => new Date(Date.now() + offset * 86400_000 + 3 * 3600_000).toISOString().slice(0, 10);

function client() {
  const agent = request.agent(server);
  const w = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => (agent as any)[m](url).set('x-sp-csrf', '1');
  return { get: w('get'), post: w('post'), patch: w('patch'), put: w('put'), delete: w('delete') };
}
async function login(email: string, extra: object = {}) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password: PW, ...extra });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };

let admin: ReturnType<typeof client>, other: ReturnType<typeof client>;
const S: Record<string, any> = {};

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['c', 'admin@curtains.p3.test'], ['o', 'admin@other.p3.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P3 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@curtains.p3.test');
  other = await login('admin@other.p3.test');

  S.curtains = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const company = ok(await admin.get('/companies'))[0].id;
  S.hq = ok(await admin.get('/branches'))[0].id;
  S.jed = ok(await admin.post('/branches').send({ companyId: company, code: 'JED', nameAr: 'فرع جدة' }), 201).id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  // Branch-scoped project manager (Jeddah) and a tenant-wide technician.
  S.pm = ok(await admin.post('/users').send({ email: 'pm@curtains.p3.test', fullName: 'مدير مشاريع جدة', initialPassword: PW,
    role: { roleId: role('project_manager'), scopeType: 'branch', scopeId: S.jed } }), 201);
  S.tech = ok(await admin.post('/users').send({ email: 'tech@curtains.p3.test', fullName: 'فني التركيب', initialPassword: PW,
    role: { roleId: role('technician'), scopeType: 'tenant' } }), 201);
  S.tech2 = ok(await admin.post('/users').send({ email: 'tech2@curtains.p3.test', fullName: 'فني ثانٍ', initialPassword: PW,
    role: { roleId: role('technician'), scopeType: 'tenant' } }), 201);
});
after(async () => { await app.close(); await owner.end(); });

describe('contacts (CRM)', () => {
  test('create, validate, search, follow up', async () => {
    const bad = await admin.post('/contacts').send({ kind: 'customer', name: 'عميل', vatNumber: '12345' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.issues[0].path, 'vatNumber');
    S.client = ok(await admin.post('/contacts').send({
      kind: 'customer', name: 'أبو فهد العتيبي', phone: '+966 50 123 4567', city: 'جدة', email: 'abufahad@example.test' }), 201);
    ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع الأقمشة الحديثة' }), 201);

    const found = ok(await admin.get('/contacts?q=123%204567'));
    assert.deepEqual(found.items.map((x: any) => x.name), ['أبو فهد العتيبي']);
    assert.equal(ok(await admin.get('/contacts?kind=supplier')).total, 1);

    const due = new Date(Date.now() - 3600_000).toISOString();
    const i = ok(await admin.post(`/contacts/${S.client.id}/interactions`).send({ kind: 'call', summary: 'طلب زيارة لقياس 6 نوافذ', followUpAt: due }), 201);
    const fu = ok(await admin.get('/follow-ups'));
    assert.equal(fu[0].id, i.id); assert.equal(fu[0].overdue, true);
    ok(await admin.patch(`/interactions/${i.id}`).send({ followUpDone: true }));
    assert.equal(ok(await admin.get('/follow-ups')).length, 0);

    const edited = ok(await admin.patch(`/contacts/${S.client.id}`).send({ city: 'الرياض', email: '' }));
    assert.deepEqual([edited.city, edited.email, edited.phone], ['الرياض', null, '+966 50 123 4567'], 'only sent fields change');
  });
});

describe('projects', () => {
  test('create a curtains project: auto code, first stage, sector fields validated', async () => {
    const invalid = await admin.post('/projects').send({
      name: 'فيلا أبو فهد', projectTypeId: S.curtains, branchId: S.hq, customFields: { lining: 'silk', rooms: 3 } });
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body.issues.map((x: any) => x.path).sort(), ['customFields.lining', 'customFields.rooms']);

    S.villa = ok(await admin.post('/projects').send({
      name: 'فيلا أبو فهد — ستائر وبلاك آوت', projectTypeId: S.curtains, branchId: S.hq, clientContactId: S.client.id,
      dueDate: isoDay(-1), budget: 48500.5, siteCity: 'الرياض',
      customFields: { product_lines: ['curtains', 'blackout', 'motorized'], building_type: 'villa', rooms_count: 6, default_fullness_ratio: 2.5, lining: 'blackout', motorization: true },
    }), 201);
    assert.equal(S.villa.code, `P-${year}-0001`);
    assert.equal(S.villa.stage_key, 'inquiry');
    assert.equal(S.villa.status, 'active');

    const d = ok(await admin.get(`/projects/${S.villa.id}`));
    assert.equal(d.type.stages.length, 11);
    assert.equal(d.client.name, 'أبو فهد العتيبي');
    assert.equal(d.late, true, 'due yesterday');
    assert.deepEqual(d.rights, { editProject: true, approve: true, createTask: true, editTask: true, deleteTask: true, viewMeasurements: true, viewQuotations: true, viewProcurement: true, viewCosts: true, viewExecution: true, viewFinance: true, viewService: true, viewDocuments: true });

    const late = ok(await admin.get('/projects?late=true'));
    assert.deepEqual(late.map((p: any) => p.code), [S.villa.code]);
    assert.equal(ok(await admin.get('/projects?q=أبو%20فهد')).length, 1);
  });

  test('stage moves are recorded with a note; unknown stages are rejected', async () => {
    ok(await admin.post(`/projects/${S.villa.id}/stage`).send({ stageKey: 'site_visit', note: 'موعد الزيارة الأحد' }));
    ok(await admin.post(`/projects/${S.villa.id}/stage`).send({ stageKey: 'measuring' }));
    const bad = await admin.post(`/projects/${S.villa.id}/stage`).send({ stageKey: 'painting' });
    assert.equal(bad.status, 422);
    const h = ok(await admin.get(`/projects/${S.villa.id}`)).history;
    assert.deepEqual(h.map((x: any) => x.to_stage), ['measuring', 'site_visit', 'inquiry']);
    assert.equal(h[1].note, 'موعد الزيارة الأحد');
    assert.equal(h[1].changed_by_name, 'مدير c');
  });

  test('a branch-scoped manager sees and creates only within their branch', async () => {
    const pm = await login('pm@curtains.p3.test');
    assert.equal((await pm.get(`/projects/${S.villa.id}`)).status, 404, 'HQ project is invisible, not just forbidden');
    assert.equal((await pm.post('/projects').send({ name: 'مشروع الرياض', projectTypeId: S.curtains, branchId: S.hq })).status, 403);
    S.jedProject = ok(await pm.post('/projects').send({ name: 'شقة الحمراء', projectTypeId: S.curtains, branchId: S.jed }), 201);
    assert.equal(S.jedProject.code, `P-${year}-0002`);
    assert.deepEqual(ok(await pm.get('/projects')).map((p: any) => p.id), [S.jedProject.id]);
    assert.equal(ok(await admin.get('/projects')).length, 2, 'tenant admin sees both');
    // The manager has no tenant-wide projects.view, yet the project types needed to create projects are available.
    assert.ok(ok(await pm.get('/project-types')).some((t: any) => t.key === 'curtains_furnishings'));
  });

  test('closing and cancelling need approval rights; closed projects are frozen', async () => {
    const pm = await login('pm@curtains.p3.test');
    ok(await pm.post(`/projects/${S.jedProject.id}/status`).send({ status: 'on_hold', note: 'بانتظار العميل' }));
    ok(await pm.post(`/projects/${S.jedProject.id}/status`).send({ status: 'active' }));
    assert.equal((await pm.post(`/projects/${S.jedProject.id}/status`).send({ status: 'closed' })).status, 403);
    const closed = ok(await admin.post(`/projects/${S.jedProject.id}/status`).send({ status: 'closed', note: 'تم التسليم' }));
    assert.ok(closed.closed_at);
    assert.equal((await pm.post(`/projects/${S.jedProject.id}/stage`).send({ stageKey: 'measuring' })).body.error, 'project_not_active');
    assert.equal((await pm.post(`/projects/${S.jedProject.id}/status`).send({ status: 'active' })).status, 403, 'reopening needs approval');
  });

  test('editing keeps unsent fields and validates sector fields', async () => {
    const r = ok(await admin.patch(`/projects/${S.villa.id}`).send({ description: 'ستائر لست غرف + محركات' }));
    assert.equal(r.budget, '48500.50');
    assert.equal(r.custom_fields.rooms_count, 6);
    assert.equal((await admin.patch(`/projects/${S.villa.id}`).send({ customFields: { rooms_count: -1 } })).status, 400);
  });

  test('a contact used by a project cannot be deleted', async () => {
    assert.equal((await admin.delete(`/contacts/${S.client.id}`)).status, 409);
  });
});

describe('tasks', () => {
  test('create tasks, assign, and compute weighted project progress', async () => {
    const mk = (body: object) => admin.post(`/projects/${S.villa.id}/tasks`).send(body);
    S.t1 = ok(await mk({ title: 'قياس نوافذ الفيلا', stageKey: 'measuring', estimatedHours: 3, assigneeMembershipId: S.tech.membershipId,
      startDate: isoDay(0), dueDate: isoDay(1) }), 201);
    S.t2 = ok(await mk({ title: 'تفصيل الستائر', stageKey: 'tailoring', estimatedHours: 9, startDate: isoDay(2), dueDate: isoDay(6) }), 201);
    S.t3 = ok(await mk({ title: 'تركيب المحركات', stageKey: 'installation', assigneeMembershipId: S.tech2.membershipId,
      dueDate: isoDay(-2) }), 201);
    assert.equal(S.t1.assignee_name, 'فني التركيب');
    assert.equal(S.t3.overdue, true);
    assert.equal((await mk({ title: 'x', stageKey: 'painting' })).status, 422);

    ok(await admin.patch(`/tasks/${S.t2.id}`).send({ progress: 50 }));
    ok(await admin.patch(`/tasks/${S.t1.id}`).send({ status: 'done' }));
    // (3h×100 + 9h×50 + 1h×0) / 13h = 57.7 → 58
    assert.equal(ok(await admin.get(`/projects/${S.villa.id}`)).progress, 58);
    ok(await admin.patch(`/tasks/${S.t1.id}`).send({ status: 'in_progress', progress: 30 }));
  });

  test('assignees without tasks.edit may update only status and progress of their own tasks', async () => {
    const tech = await login('tech@curtains.p3.test');
    const mine = ok(await tech.get('/my-tasks'));
    assert.deepEqual(mine.map((t: any) => t.id), [S.t1.id]);
    assert.equal(mine[0].project_code, S.villa.code);

    const r = ok(await tech.patch(`/tasks/${S.t1.id}`).send({ status: 'review', progress: 90 }));
    assert.deepEqual([r.status, r.progress], ['review', 90]);
    const renamed = await tech.patch(`/tasks/${S.t1.id}`).send({ title: 'عنوان جديد' });
    assert.equal(renamed.status, 403);
    assert.deepEqual(renamed.body.allowedFields, ['status', 'progress']);
    assert.equal((await tech.patch(`/tasks/${S.t3.id}`).send({ status: 'done' })).status, 403, "someone else's task");
    assert.equal((await tech.post(`/projects/${S.villa.id}/tasks`).send({ title: 'x' })).status, 403);
    ok(await tech.post(`/tasks/${S.t1.id}/move`).send({ status: 'done', sortOrder: 5 }));
    assert.equal(ok(await tech.get('/my-tasks')).length, 0, 'done tasks hidden by default');
    assert.equal(ok(await tech.get('/my-tasks?includeDone=true')).length, 1);
  });

  test('Kanban move changes column and order', async () => {
    const r = ok(await admin.post(`/tasks/${S.t2.id}/move`).send({ status: 'in_progress', sortOrder: -1 }));
    assert.equal(r.status, 'in_progress');
    const list = ok(await admin.get(`/projects/${S.villa.id}/tasks`));
    assert.equal(list[0].id, S.t2.id, 'lowest sort order first');
  });

  test('dependencies: finish-to-start chain, no cycles, no cross-project links', async () => {
    ok(await admin.post(`/tasks/${S.t2.id}/dependencies`).send({ dependsOnId: S.t1.id }), 201);
    ok(await admin.post(`/tasks/${S.t3.id}/dependencies`).send({ dependsOnId: S.t2.id }), 201);
    const cyc = await admin.post(`/tasks/${S.t1.id}/dependencies`).send({ dependsOnId: S.t3.id });
    assert.equal(cyc.status, 422);
    assert.match(cyc.body.message, /cycle/);
    const otherTask = ok(await admin.post(`/projects/${S.jedProject.id}/tasks`).send({ title: 'مهمة جدة' }), 201);
    assert.equal((await admin.post(`/tasks/${S.t1.id}/dependencies`).send({ dependsOnId: otherTask.id })).status, 422);
    const t3 = ok(await admin.get(`/projects/${S.villa.id}/tasks`)).find((t: any) => t.id === S.t3.id);
    assert.deepEqual(t3.depends_on, [S.t2.id]);
    ok(await admin.delete(`/tasks/${S.t3.id}/dependencies/${S.t2.id}`));
  });

  test('deleting needs tasks.delete', async () => {
    const pm = await login('pm@curtains.p3.test');
    assert.equal((await pm.delete(`/tasks/${S.t1.id}`)).status, 404, 'PM cannot even see the HQ project');
    const tmp = ok(await admin.post(`/projects/${S.villa.id}/tasks`).send({ title: 'مؤقتة' }), 201);
    ok(await admin.delete(`/tasks/${tmp.id}`));
  });
});

describe('dashboard and isolation', () => {
  test('dashboard shows live project, task and follow-up figures', async () => {
    const d = ok(await admin.get('/dashboard/summary'));
    assert.deepEqual(d.projects, { active: 1, late: 1, on_hold: 0, closed_this_month: 1 });
    assert.ok(d.projectsByStage.some((s: any) => s.stage_key === 'measuring' && s.n === 1 && s.name_ar === 'القياسات'));
    assert.deepEqual(d.followUps, { overdue: 0, next_24h: 0 });
    const tech2 = await login('tech2@curtains.p3.test');
    assert.deepEqual(ok(await tech2.get('/dashboard/summary')).myTasks, { open: 1, overdue: 1, due_today: 0 });
  });

  test('another tenant cannot reach any of it', async () => {
    assert.equal((await other.get(`/projects/${S.villa.id}`)).status, 404);
    assert.equal((await other.get(`/projects/${S.villa.id}/tasks`)).status, 404);
    assert.equal((await other.get(`/contacts/${S.client.id}`)).status, 404);
    assert.equal((await other.patch(`/tasks/${S.t2.id}`).send({ title: 'x' })).status, 404);
    assert.equal((await other.post(`/contacts/${S.client.id}/interactions`).send({ kind: 'note', summary: 'x' })).status, 404);
    assert.equal(ok(await other.get('/projects')).length, 0);
    assert.equal(ok(await other.get('/contacts')).total, 0);
    // Using tenant C's branch or type ids from tenant O fails.
    assert.equal((await other.post('/projects').send({ name: 'مشروع دخيل', projectTypeId: S.curtains, branchId: S.hq })).status, 403);
  });
});
