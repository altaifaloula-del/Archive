// Phase 4 end-to-end tests over HTTP: measurement hierarchy, engine-validated openings, workflow and locking.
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

function client() {
  const agent = request.agent(server);
  const w = (m: 'get' | 'post' | 'patch' | 'delete') => (url: string) => (agent as any)[m](url).set('x-sp-csrf', '1');
  return { get: w('get'), post: w('post'), patch: w('patch'), delete: w('delete') };
}
async function login(email: string) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password: PW });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };

type C = ReturnType<typeof client>;
let admin: C, surveyor: C, pm: C, tech: C, other: C;
const S: Record<string, any> = {};
const window = (extra: object = {}) => ({ label: 'نافذة المجلس', product: 'curtain', widthMm: 2000, heightMm: 1500, mount: 'wall',
  lengthType: 'floor', trackHeightMm: 2700, ...extra });

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['m', 'admin@meas.p4.test'], ['x', 'admin@other.p4.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P4 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@meas.p4.test');
  other = await login('admin@other.p4.test');
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [key, email, roleKey] of [['surveyor', 'surveyor@meas.p4.test', 'surveyor'], ['pm', 'pm@meas.p4.test', 'project_manager'], ['tech', 'tech@meas.p4.test', 'technician']]) {
    ok(await admin.post('/users').send({ email, fullName: key, initialPassword: PW, role: { roleId: role(roleKey), scopeType: 'tenant' } }), 201);
  }
  surveyor = await login('surveyor@meas.p4.test'); pm = await login('pm@meas.p4.test'); tech = await login('tech@meas.p4.test');
  S.project = ok(await admin.post('/projects').send({ name: 'قصر الياسمين', projectTypeId: type, branchId: branch,
    customFields: { default_fullness_ratio: 2.5 } }), 201).id;
});
after(async () => { await app.close(); await owner.end(); });

describe('hierarchy and openings', () => {
  test('site → floor → room with an outline; invalid outlines are refused', async () => {
    S.site = ok(await surveyor.post(`/projects/${S.project}/sites`).send({ name: 'القصر', address: 'الرياض، حي الياسمين' }), 201).id;
    S.floor = ok(await surveyor.post(`/sites/${S.site}/floors`).send({ name: 'الدور الأرضي', level: 0 }), 201).id;
    const bad = await surveyor.post(`/floors/${S.floor}/rooms`).send({ name: 'x', outline: [{ x: 0, y: 0 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }] });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body, { error: 'invalid_outline', reason: 'self_intersecting' });
    S.room = ok(await surveyor.post(`/floors/${S.floor}/rooms`).send({ name: 'المجلس الرئيسي', ceilingHeightMm: 3200,
      outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] }), 201).id;
  });

  test('a curtain opening uses the project’s default fullness (2.5) and returns its quantities', async () => {
    const o = ok(await surveyor.post(`/rooms/${S.room}/openings`).send(window()), 201);
    S.opening = o.id;
    assert.equal(o.calc.ok, true);
    const r = o.calc.result;
    // track 2300; pleated ⌈2300 × 2.5⌉ = 5750; panel ⌈5850/2⌉ + 100 = 3025; 2 widths/panel; 4 × 3040
    assert.deepEqual([r.trackWidthMm, r.fullness, r.panelFlatWidthMm, r.totalWidths, r.fabricPerOpeningMm], [2300, 2.5, 3025, 4, 12160]);
    // An explicit fullness on the opening wins.
    const o2 = ok(await surveyor.post(`/rooms/${S.room}/openings`).send(window({ label: 'نافذة جانبية', params: { fullness: 2 } })), 201);
    assert.equal(o2.calc.result.fabricPerOpeningMm, 6080);
    S.opening2 = o2.id;
  });

  test('impossible measurements are refused and nothing is stored', async () => {
    const before = ok(await surveyor.get(`/projects/${S.project}/measurements`)).sites[0].floors[0].rooms[0].openings.length;
    const r = await surveyor.post(`/rooms/${S.room}/openings`).send(window({ trackHeightMm: null }));
    assert.equal(r.status, 422);
    assert.equal(r.body.error, 'measurement_invalid');
    assert.equal(r.body.issues[0].code, 'track_height_required');
    const frac = await surveyor.post(`/rooms/${S.room}/openings`).send(window({ widthMm: 2000.5 }));
    assert.equal(frac.status, 400, 'whole millimetres only');
    const p = await surveyor.patch(`/openings/${S.opening}`).send({ lengthType: 'below_sill', mount: 'recess' });
    assert.equal(p.status, 422);
    const after = ok(await surveyor.get(`/projects/${S.project}/measurements`));
    const room = after.sites[0].floors[0].rooms[0];
    assert.equal(room.openings.length, before);
    assert.equal(room.openings.find((o: any) => o.id === S.opening).mount, 'wall', 'refused update rolled back');
  });

  test('roller blinds, room geometry and project totals', async () => {
    ok(await surveyor.post(`/rooms/${S.room}/openings`).send({ label: 'نوافذ الممر', product: 'roller_blind', widthMm: 1000, heightMm: 1500, mount: 'recess', quantity: 3 }), 201);
    const m = ok(await surveyor.get(`/projects/${S.project}/measurements`));
    const room = m.sites[0].floors[0].rooms[0];
    assert.equal(room.geometry.areaMm2, 20_000_000);
    assert.equal(room.geometry.perimeterMm, 18_000);
    assert.equal(m.totals.curtains.openings, 2);
    assert.equal(m.totals.curtains.fabricTotalMm, 12160 + 6080);
    assert.equal(m.totals.blinds.openings, 3);
    assert.equal(m.totals.blinds.areaMm2, 3 * 990 * 1500);
    assert.equal(m.totals.invalid, 0);
    assert.equal(m.set.status, 'draft');
    assert.deepEqual(m.rights, { create: true, edit: true, delete: false, approve: false }, 'surveyor matrix: V C E');
  });

  test('the stateless calculator gives the same answer', async () => {
    const r = ok(await tech.post('/measurements/calculate').send(window()));
    assert.equal(r.ok, true);
    assert.equal(r.result.fabricPerOpeningMm, 6080, 'engine default fullness 2 without a project');
  });
});

describe('permissions and workflow', () => {
  test('a technician can view but not measure; a surveyor cannot approve', async () => {
    ok(await tech.get(`/projects/${S.project}/measurements`));
    assert.equal((await tech.post(`/rooms/${S.room}/openings`).send(window())).status, 403);
    assert.equal((await surveyor.delete(`/openings/${S.opening2}`)).status, 403, 'surveyor has no delete');
  });

  test('submit → locked → returned → corrected → approved with a frozen snapshot', async () => {
    const sub = ok(await surveyor.post(`/projects/${S.project}/measurements/submit`).send({ note: 'جاهزة للمراجعة' }));
    assert.equal(sub.status, 'submitted');
    const locked = await surveyor.patch(`/openings/${S.opening}`).send({ widthMm: 2050 });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.error, 'measurements_locked');
    assert.equal((await surveyor.post(`/projects/${S.project}/measurements/approve`).send({})).status, 403);

    ok(await pm.post(`/projects/${S.project}/measurements/return`).send({ note: 'أعد قياس نافذة المجلس' }));
    ok(await surveyor.patch(`/openings/${S.opening}`).send({ widthMm: 2050 }));
    ok(await surveyor.post(`/projects/${S.project}/measurements/submit`).send({}));
    const ap = ok(await pm.post(`/projects/${S.project}/measurements/approve`).send({ note: 'معتمد' }));
    assert.deepEqual([ap.status, ap.version], ['approved', 1]);

    const m = ok(await pm.get(`/projects/${S.project}/measurements`));
    assert.equal(m.set.approved_by_name, 'pm');
    assert.equal(m.approvals.length, 1);
    const snap = ok(await pm.get(`/projects/${S.project}/measurements/approvals/1`));
    const w = snap.snapshot.openings.find((o: any) => o.id === S.opening);
    assert.equal(w.input.widthMm, 2050);
    assert.equal(w.result.trackWidthMm, 2350);
    assert.equal(w.room, 'المجلس الرئيسي');
    assert.equal(snap.snapshot.settings.fullness, 2.5);
    assert.equal(snap.totals.blinds.openings, 3);
    assert.equal((await surveyor.post(`/rooms/${S.room}/openings`).send(window())).status, 409, 'approved = locked');
  });

  test('reopening starts version 2 and keeps the version-1 snapshot', async () => {
    assert.equal((await surveyor.post(`/projects/${S.project}/measurements/reopen`).send({})).status, 403);
    const r = ok(await admin.post(`/projects/${S.project}/measurements/reopen`).send({ note: 'العميل أضاف غرفة' }));
    assert.deepEqual([r.status, r.version], ['draft', 2]);
    ok(await surveyor.patch(`/openings/${S.opening}`).send({ widthMm: 2100 }));
    const v1 = ok(await pm.get(`/projects/${S.project}/measurements/approvals/1`));
    assert.equal(v1.snapshot.openings.find((o: any) => o.id === S.opening).input.widthMm, 2050, 'frozen');
    assert.equal((await surveyor.post(`/projects/${S.project}/measurements/approve`).send({})).status, 403);
    assert.equal((await admin.post(`/projects/${S.project}/measurements/approve`).send({})).body.error, 'invalid_measurement_status');
  });

  test('the history of an opening lists every change with its author', async () => {
    const h = ok(await pm.get(`/openings/${S.opening}/history`));
    assert.deepEqual(h.map((x: any) => x.after?.width_mm), [2100, 2050, 2000]);
    assert.deepEqual(h.map((x: any) => x.action), ['update', 'update', 'insert']);
    assert.ok(h.every((x: any) => x.actor_name === 'surveyor'));
  });

  test('deleting cascades from a room to its openings (admin, draft only)', async () => {
    const tmp = ok(await surveyor.post(`/floors/${S.floor}/rooms`).send({ name: 'غرفة مؤقتة' }), 201).id;
    ok(await surveyor.post(`/rooms/${tmp}/openings`).send(window({ label: 'مؤقتة' })), 201);
    ok(await admin.delete(`/rooms/${tmp}`));
    const m = ok(await admin.get(`/projects/${S.project}/measurements`));
    assert.equal(m.sites[0].floors[0].rooms.length, 1);
  });

  test('another tenant cannot see or touch any of it', async () => {
    assert.equal((await other.get(`/projects/${S.project}/measurements`)).status, 404);
    assert.equal((await other.patch(`/openings/${S.opening}`).send({ widthMm: 1500 })).status, 404);
    assert.equal((await other.post(`/rooms/${S.room}/openings`).send(window())).status, 404);
    assert.equal((await other.get(`/openings/${S.opening}/history`)).status, 404);
    assert.equal((await other.delete(`/sites/${S.site}`)).status, 404);
  });
});
