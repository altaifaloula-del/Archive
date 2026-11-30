// Phase 8 end-to-end tests over HTTP: tailoring work orders from approved measurements, workshop progress, materials
// issued against a work order, installation bookings and checklist, photos, the client-signed handover, stage moves.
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
  const w = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => (agent as any)[m](url).set('x-sp-csrf', '1');
  return { get: w('get'), post: w('post'), patch: w('patch'), put: w('put'), delete: w('delete') };
}
async function login(email: string) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password: PW });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
type C = ReturnType<typeof client>;
let admin: C, pm: C, tech: C, keeper: C, designer: C, other: C;
const S: Record<string, any> = {};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 1)]);
const day = (offset: number) => new Date(Date.now() + 3 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);
const riyadh = (d: string, hh: string) => `${d}T${hh}:00+03:00`;
const stageOf = async (c: C) => ok(await c.get(`/projects/${S.project}`)).stage_key;

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['e', 'admin@exec.p8.test'], ['o', 'admin@other.p8.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P8 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@exec.p8.test'); other = await login('admin@other.p8.test');
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [email, key] of [['pm', 'project_manager'], ['tech', 'technician'], ['keeper', 'storekeeper'], ['designer', 'designer']]) {
    ok(await admin.post('/users').send({ email: `${email}@exec.p8.test`, fullName: email, initialPassword: PW, role: { roleId: role(key), scopeType: 'tenant' } }), 201);
  }
  pm = await login('pm@exec.p8.test'); tech = await login('tech@exec.p8.test'); keeper = await login('keeper@exec.p8.test'); designer = await login('designer@exec.p8.test');
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.fabric = ok(await admin.post('/items').send({ categoryId: cat.curtain_fabric, sku: 'VEL-8', nameAr: 'مخمل', unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400 }), 201).id;
  S.track = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-8', nameAr: 'سكة', unit: 'm', salePrice: 45, costPrice: 25 }), 201).id;
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'أم سلطان', phone: '+966555000111' }), 201).id;
  S.project = ok(await admin.post('/projects').send({ name: 'شقة أم سلطان', projectTypeId: type, branchId: branch, clientContactId: S.client, siteAddress: 'الرياض، حي العقيق' }), 201).id;
  const site = ok(await admin.post(`/projects/${S.project}/sites`).send({ name: 'الشقة' }), 201).id;
  const floor = ok(await admin.post(`/sites/${site}/floors`).send({ name: 'الدور الأول', level: 1 }), 201).id;
  const room = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'الصالة' }), 201).id;
  S.o1 = ok(await admin.post(`/rooms/${room}/openings`).send({ label: 'النافذة الكبيرة', product: 'curtain', widthMm: 3000, heightMm: 1800, mount: 'wall',
    lengthType: 'floor', trackHeightMm: 2700, fabricItemId: S.fabric, trackItemId: S.track }), 201).id;
  S.o2 = ok(await admin.post(`/rooms/${room}/openings`).send({ label: 'نوافذ جانبية', product: 'roller_blind', widthMm: 900, heightMm: 1400, mount: 'recess', quantity: 2 }), 201).id;
  ok(await admin.post(`/projects/${S.project}/measurements/submit`).send({}));
  ok(await admin.post(`/projects/${S.project}/measurements/approve`).send({}));
  S.wh = ok(await admin.post('/warehouses').send({ branchId: branch, code: 'MAIN', name: 'الرئيسي' }), 201).id;
  ok(await admin.post('/stock/count').send({ warehouseId: S.wh, note: 'رصيد افتتاحي', lines: [{ itemId: S.fabric, countedQty: 100, unitCost: 50 }, { itemId: S.track, countedQty: 40, unitCost: 25 }] }));
  const members = ok(await admin.get('/lookup/members'));
  S.techMember = members.find((m: any) => m.full_name === 'tech').membership_id ?? members.find((m: any) => m.full_name === 'tech').id;
});
after(async () => { await app.close(); await owner.end(); });

describe('teams', () => {
  test('create teams with members; rights', async () => {
    assert.equal((await tech.post('/teams').send({ name: 'x' })).status, 403);
    S.teamA = ok(await admin.post('/teams').send({ name: 'فريق التركيب ١', color: '#B8892B', memberIds: [S.techMember] }), 201).id;
    S.teamB = ok(await admin.post('/teams').send({ name: 'فريق التركيب ٢' }), 201).id;
    S.workshop = ok(await admin.post('/teams').send({ name: 'ورشة الخياطة', kind: 'workshop', memberIds: [S.techMember] }), 201).id;
    const teams = ok(await tech.get('/teams'));
    assert.deepEqual(teams.find((t: any) => t.id === S.teamA).members.map((m: any) => m.full_name), ['tech']);
    assert.equal((await admin.post('/teams').send({ name: 'فريق التركيب ١' })).status, 409);
  });
});

describe('work orders', () => {
  test('created from the approved measurements; not twice', async () => {
    assert.equal((await tech.post(`/projects/${S.project}/work-orders`).send({})).status, 403, 'technician: V E');
    const w = ok(await pm.post(`/projects/${S.project}/work-orders`).send({ teamId: S.workshop, dueDate: day(5), notes: 'تفصيل بكسرات أمريكية' }), 201);
    S.wo = w.id;
    assert.match(w.number, /^WO-\d{4}-\d+$/);
    assert.equal(w.lines, 2);
    const again = await pm.post(`/projects/${S.project}/work-orders`).send({});
    assert.deepEqual([again.status, again.body.error], [409, 'nothing_to_produce']);
    const d = ok(await tech.get(`/work-orders/${S.wo}`));
    assert.equal(d.workOrder.status, 'draft');
    const curtain = d.lines.find((l: any) => l.opening_ref === S.o1);
    assert.equal(curtain.location, 'الدور الأول — الصالة');
    assert.ok(curtain.spec.result.cutLengthMm > 0 && curtain.spec.items.fabric.sku === 'VEL-8', 'frozen spec with the chosen fabric');
    const snap = ok(await admin.get(`/projects/${S.project}/measurements/approvals/1`)).snapshot.openings.find((o: any) => o.id === S.o1).result;
    const fab = d.materials.find((m: any) => m.sku === 'VEL-8');
    assert.equal(fab.quantity, snap.fabricOrderMm / 1000);
    assert.equal(d.materials.find((m: any) => m.sku === 'TRK-8').quantity, snap.trackOrderMm / 1000);
    const ov = ok(await tech.get(`/projects/${S.project}/execution`));
    assert.ok(ov.openings.every((o: any) => o.ordered));
  });

  test('progress needs a released order; release moves the project to tailoring', async () => {
    const d = ok(await tech.get(`/work-orders/${S.wo}`));
    const early = await tech.patch(`/work-order-lines/${d.lines[0].id}`).send({ status: 'done' });
    assert.deepEqual([early.status, early.body.error], [409, 'work_order_not_released']);
    assert.equal((await tech.post(`/work-orders/${S.wo}/release`).send({})).status, 200, 'technicians may release (execution.edit)');
    assert.equal(await stageOf(admin), 'tailoring');
    const hist = ok(await admin.get(`/projects/${S.project}`)).history[0];
    assert.match(hist.note, /إصدار أمر العمل WO-/);
    assert.equal((await designer.patch(`/work-order-lines/${d.lines[0].id}`).send({ status: 'done' })).status, 403);
  });

  test('materials are issued from stock against the work order', async () => {
    assert.equal((await tech.post(`/work-orders/${S.wo}/issue`).send({ warehouseId: S.wh, lines: [{ itemId: S.fabric, quantity: 1 }] })).status, 403);
    const d0 = ok(await keeper.get(`/work-orders/${S.wo}`));
    const lines = d0.materials.map((m: any) => ({ itemId: m.itemId, quantity: String(m.quantity) }));
    const r = ok(await keeper.post(`/work-orders/${S.wo}/issue`).send({ warehouseId: S.wh, lines }));
    assert.match(r.number, /^ISS-/);
    const d = ok(await keeper.get(`/work-orders/${S.wo}`));
    assert.equal(d.issued.length, 1);
    assert.ok(d.materials.every((m: any) => m.issued === m.quantity));
    const needs = ok(await admin.get(`/projects/${S.project}/procurement`));
    assert.equal(Number(needs.items.find((i: any) => i.item_id === S.fabric).issued), d0.materials.find((m: any) => m.sku === 'VEL-8').quantity, 'the issue counts for the project');
  });

  test('the order follows its lines', async () => {
    const d = ok(await tech.get(`/work-orders/${S.wo}`));
    const r1 = ok(await tech.patch(`/work-order-lines/${d.lines[0].id}`).send({ status: 'in_progress' }));
    assert.equal(r1.work_order_status, 'in_progress');
    ok(await tech.patch(`/work-order-lines/${d.lines[0].id}`).send({ status: 'done' }));
    const r2 = ok(await tech.patch(`/work-order-lines/${d.lines[1].id}`).send({ status: 'done' }));
    assert.equal(r2.work_order_status, 'completed');
    assert.equal((await tech.post(`/work-orders/${S.wo}/cancel`).send({ note: 'إلغاء' })).status, 409);
    const done = ok(await tech.get(`/work-orders/${S.wo}`));
    assert.equal(done.lines[0].done_by_name, 'tech');
  });
});

describe('installation', () => {
  test('booking: no double booking of a team; calendar and my work', async () => {
    const d = day(2);
    S.job = ok(await pm.post(`/projects/${S.project}/installation-jobs`).send({ teamId: S.teamA, startsAt: riyadh(d, '09:00'), endsAt: riyadh(d, '13:00'), workOrderId: S.wo }), 201).id;
    const clash = await pm.post(`/projects/${S.project}/installation-jobs`).send({ teamId: S.teamA, startsAt: riyadh(d, '12:00'), endsAt: riyadh(d, '15:00') });
    assert.deepEqual([clash.status, clash.body.error], [409, 'team_already_booked']);
    assert.match(clash.body.job, /^INS-\d{4}-\d+$/);
    ok(await pm.post(`/projects/${S.project}/installation-jobs`).send({ teamId: S.teamB, startsAt: riyadh(d, '12:00'), endsAt: riyadh(d, '15:00') }), 201);
    const cal = ok(await tech.get(`/installation-jobs?from=${d}&to=${d}`));
    assert.equal(cal.length, 2);
    assert.equal((await tech.get(`/installation-jobs?from=${day(0)}&to=${day(90)}`)).status, 400, 'at most two months');
    const mine = ok(await tech.get('/my-work'));
    assert.deepEqual(mine.jobs.map((j: any) => j.id), [S.job], 'only the jobs of my teams');
    assert.equal(mine.jobs[0].site, 'الرياض، حي العقيق');
    const job = ok(await tech.get(`/installation-jobs/${S.job}`));
    assert.equal(job.checklist.length, 7, 'default checklist');
    assert.deepEqual(job.team.members, ['tech']);
  });

  test('checklist: only after starting; completion needs the required items', async () => {
    const job = ok(await tech.get(`/installation-jobs/${S.job}`));
    const early = await tech.patch(`/installation-checklist/${job.checklist[0].id}`).send({ done: true });
    assert.deepEqual([early.status, early.body.error], [409, 'job_not_started']);
    ok(await tech.post(`/installation-jobs/${S.job}/start`).send({}));
    assert.equal(await stageOf(admin), 'installation');
    assert.equal((await pm.patch(`/installation-jobs/${S.job}`).send({ startsAt: riyadh(day(3), '09:00'), endsAt: riyadh(day(3), '10:00') })).status, 422, 'started jobs keep their time');
    ok(await tech.patch(`/installation-checklist/${job.checklist[0].id}`).send({ done: true, note: 'مطابقة' }));
    const incomplete = await tech.post(`/installation-jobs/${S.job}/complete`).send({});
    assert.equal(incomplete.status, 409);
    assert.equal(incomplete.body.error, 'checklist_incomplete');
    assert.equal(incomplete.body.open.length, 5);
  });

  test('photos: real images only, readable by the team, kept after completion', async () => {
    const bad = await tech.post(`/installation-jobs/${S.job}/photos?filename=x.pdf`).set('content-type', 'application/pdf').send(Buffer.from('%PDF-1.4'));
    assert.equal(bad.status, 400);
    const fake = await tech.post(`/installation-jobs/${S.job}/photos?filename=x.jpg`).set('content-type', 'image/jpeg').send(PNG);
    assert.deepEqual([fake.status, fake.body.error], [400, 'not_an_image']);
    const big = await tech.post(`/installation-jobs/${S.job}/photos`).set('content-type', 'image/jpeg').send(Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]));
    assert.equal(big.status, 400);
    const job = ok(await tech.get(`/installation-jobs/${S.job}`));
    const p = ok(await tech.post(`/installation-jobs/${S.job}/photos?filename=${encodeURIComponent('الصالة بعد التركيب.jpg')}&caption=${encodeURIComponent('الصالة')}&checklistId=${job.checklist[6].id}`)
      .set('content-type', 'image/jpeg').send(JPEG), 201);
    S.photo = p.id;
    assert.deepEqual([p.filename, p.size_bytes, p.checklist_id], ['الصالة بعد التركيب.jpg', JPEG.length, job.checklist[6].id]);
    const img = await designer.get(`/attachments/${p.id}`).buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (x: Buffer) => b.push(x)); res.on('end', () => cb(null, Buffer.concat(b))); });
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/jpeg');
    assert.ok(Buffer.compare(img.body, JPEG) === 0);
    assert.equal((await other.get(`/attachments/${p.id}`)).status, 404);
    // Finish the checklist and the job.
    for (const k of job.checklist.filter((x: any) => x.required)) ok(await tech.patch(`/installation-checklist/${k.id}`).send({ done: true }));
    ok(await tech.post(`/installation-jobs/${S.job}/complete`).send({ note: 'تم التركيب' }));
    const del = await tech.delete(`/attachments/${p.id}`);
    assert.equal(del.status, 422);
    assert.match(del.body.message, /kept as evidence/);
  });
});

describe('handover', () => {
  test('prepared from the measurements, signed on the device, then final', async () => {
    assert.equal((await designer.post(`/projects/${S.project}/handovers`).send({})).status, 403);
    const h = ok(await tech.post(`/projects/${S.project}/handovers`).send({ jobId: S.job }), 201);
    S.ho = h.id;
    assert.match(h.number, /^HO-/);
    const d = ok(await tech.get(`/handovers/${S.ho}`));
    assert.deepEqual([d.handover.client_name, d.handover.summary.length, d.signature], ['أم سلطان', 2, null]);
    assert.equal(d.photos.length, 1, 'photos of the job appear on the certificate');
    assert.equal((await tech.post(`/handovers/${S.ho}/sign`).send({ clientName: 'أم سلطان', signature: 'data:image/png;base64,AAAA' })).status, 400);
    assert.equal((await tech.post(`/handovers/${S.ho}/sign`).send({ clientName: 'أم سلطان', signature: `data:image/jpeg;base64,${JPEG.toString('base64')}` })).status, 400);
    ok(await tech.post(`/handovers/${S.ho}/sign`).send({ clientName: 'أم سلطان', clientMobile: '+966555000111', remarks: 'استلمت الستائر بحالة ممتازة',
      signature: `data:image/png;base64,${PNG.toString('base64')}` }));
    assert.equal(await stageOf(admin), 'handover');
    const s = ok(await designer.get(`/handovers/${S.ho}`));
    assert.equal(s.handover.status, 'signed');
    assert.equal(s.handover.witnessed_by_name, 'tech');
    assert.equal(s.signature, `data:image/png;base64,${PNG.toString('base64')}`);
    assert.equal((await tech.patch(`/handovers/${S.ho}`).send({ remarks: 'x' })).status, 409);
    assert.equal((await admin.delete(`/handovers/${S.ho}`)).status, 409);
    const audit = ok(await admin.get(`/audit-log?entity=handovers&entityId=${S.ho}`)).items;
    assert.ok(audit.every((a: any) => !JSON.stringify(a).includes(PNG.toString('base64'))), 'no signature bytes in the audit log');
  });

  test('dashboard and isolation', async () => {
    const dash = ok(await pm.get('/dashboard/summary'));
    assert.equal(dash.execution.work_orders_open, 0);
    assert.equal((await other.get(`/work-orders/${S.wo}`)).status, 404);
    assert.equal((await other.get(`/installation-jobs/${S.job}`)).status, 404);
    assert.equal((await other.get(`/handovers/${S.ho}`)).status, 404);
    assert.equal(ok(await other.get(`/installation-jobs?from=${day(0)}&to=${day(30)}`)).length, 0);
    assert.equal((await other.post(`/projects/${S.project}/installation-jobs`).send({ teamId: S.teamA, startsAt: riyadh(day(9), '09:00'), endsAt: riyadh(day(9), '10:00') })).status, 404);
  });
});
