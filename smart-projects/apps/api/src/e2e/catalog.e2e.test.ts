// Phase 5 end-to-end tests over HTTP: catalogue, cost visibility, CSV import/export, lookup, samples, measurement links.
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
let admin: C, estimator: C, tech: C, other: C;
const S: Record<string, any> = {};
const fabricBody = (extra: object = {}) => ({ categoryId: S.cat.curtain_fabric, sku: 'VEL-001', nameAr: 'مخمل ملكي', nameEn: 'Royal velvet',
  unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400, patternRepeatMm: 640, colorName: 'كحلي', colorHex: '#0B1F3A',
  barcode: '6281000000017', ...extra });

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['c', 'admin@cat.p5.test'], ['o', 'admin@other.p5.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P5 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@cat.p5.test'); other = await login('admin@other.p5.test');
  S.type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [email, roleKey] of [['estimator@cat.p5.test', 'estimator'], ['tech@cat.p5.test', 'technician']]) {
    ok(await admin.post('/users').send({ email, fullName: roleKey, initialPassword: PW, role: { roleId: role(roleKey), scopeType: 'tenant' } }), 201);
  }
  estimator = await login('estimator@cat.p5.test'); tech = await login('tech@cat.p5.test');
  S.cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.supplier = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع الأقمشة الحديثة' }), 201).id;
  S.customer = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'أم خالد' }), 201).id;
});
after(async () => { await app.close(); await owner.end(); });

describe('catalogue', () => {
  test('enabling the curtains sector seeds 8 categories', () => {
    assert.deepEqual(Object.keys(S.cat).sort(), ['accessory', 'blind_fabric', 'curtain_fabric', 'lining', 'motor', 'service', 'sheer_fabric', 'track']);
  });

  test('items: fabrics need a width, suppliers must be suppliers, SKUs are unique', async () => {
    assert.equal((await estimator.post('/items').send(fabricBody({ fabricWidthMm: null }))).status, 422);
    const sup = await estimator.post('/items').send(fabricBody({ supplierContactId: S.customer }));
    assert.equal(sup.status, 422);
    assert.match(sup.body.message, /supplier/);
    const it = ok(await estimator.post('/items').send(fabricBody({ supplierContactId: S.supplier, supplierSku: 'MV-77' })), 201);
    S.velvet = it.id;
    assert.equal(it.kind, 'fabric');
    assert.equal(it.margin_pct, 45.3, '(95 − 52) / 95');
    assert.equal(it.supplier_name, 'مصنع الأقمشة الحديثة');
    assert.equal((await estimator.post('/items').send(fabricBody({ barcode: null }))).status, 409, 'duplicate SKU');
    S.lining = ok(await admin.post('/items').send({ categoryId: S.cat.lining, sku: 'LIN-BO', nameAr: 'بطانة بلاك آوت', unit: 'm',
      salePrice: 30, costPrice: 14, fabricWidthMm: 2800, liningType: 'blackout' }), 201).id;
    S.track = ok(await admin.post('/items').send({ categoryId: S.cat.track, sku: 'TRK-AL', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 45 }), 201).id;
    S.blind = ok(await admin.post('/items').send({ categoryId: S.cat.blind_fabric, sku: 'RB-SUN', nameAr: 'رول عازل', unit: 'm2',
      salePrice: 120, fabricWidthMm: 2500 }), 201).id;
  });

  test('cost prices are hidden from roles that neither edit the catalogue nor see finance', async () => {
    const t = ok(await tech.get('/items?q=VEL'));
    assert.equal(t.costVisible, false);
    assert.equal(t.items[0].cost_price, undefined);
    assert.equal(t.items[0].margin_pct, undefined);
    assert.equal(t.items[0].sale_price, '95.00');
    const d = ok(await tech.get(`/items/${S.velvet}`));
    assert.ok(d.priceHistory.every((h: any) => h.cost_price === undefined));
    assert.equal(ok(await estimator.get('/items?q=VEL')).items[0].cost_price, '52.00');
    assert.equal((await tech.post('/items').send(fabricBody({ sku: 'X' }))).status, 403);
    assert.equal((await tech.patch(`/items/${S.velvet}`).send({ salePrice: 1 })).status, 403);
  });

  test('every price change is kept with its author', async () => {
    ok(await estimator.patch(`/items/${S.velvet}`).send({ salePrice: 99.5 }));
    const h = ok(await admin.get(`/items/${S.velvet}`)).priceHistory;
    assert.deepEqual(h.map((x: any) => x.sale_price), ['99.50', '95.00']);
    assert.deepEqual(h.map((x: any) => x.changed_by_name), ['estimator', 'estimator']);
  });

  test('CSV import validates every row, is all-or-nothing, and upserts by SKU', async () => {
    const csv = ['sku,category,name_ar,unit,sale_price,cost_price,fabric_width_cm,pattern_repeat_cm,color_name,barcode',
      'VEL-001,curtain_fabric,مخمل ملكي,m,105,55,140,64,كحلي,6281000000017',
      'SHR-010,sheer_fabric,"شيفون، أبيض",m,٤٥٫٥,20,300,,أبيض,',
      'BAD-1,curtains,خطأ,m,10,,140,,,'].join('\n');
    const dry = ok(await estimator.post('/items/import').send({ csv, dryRun: true }));
    assert.deepEqual([dry.created, dry.updated, dry.failed], [1, 1, 1]);
    assert.deepEqual(dry.results.map((r: any) => [r.line, r.action]), [[2, 'update'], [3, 'create'], [4, 'error']]);
    assert.match(dry.results[2].errors[0], /unknown category "curtains"/);

    const fail = await estimator.post('/items/import').send({ csv, dryRun: false });
    assert.equal(fail.status, 400);
    assert.equal(fail.body.error, 'import_failed');
    assert.equal(ok(await admin.get(`/items/${S.velvet}`)).sale_price, '99.50', 'nothing changed');

    const good = ok(await estimator.post('/items/import').send({ csv: csv.split('\n').slice(0, 3).join('\n'), dryRun: false }));
    assert.deepEqual([good.created, good.updated, good.failed], [1, 1, 0]);
    const vel = ok(await admin.get(`/items/${S.velvet}`));
    assert.equal(vel.sale_price, '105.00');
    // Columns absent from the file are left untouched (regression: they used to be erased).
    assert.deepEqual([vel.name_en, vel.color_hex, vel.supplier_sku, vel.supplier_name], ['Royal velvet', '#0B1F3A', 'MV-77', 'مصنع الأقمشة الحديثة']);
    const sheer = ok(await admin.get('/items?q=SHR-010')).items[0];
    assert.deepEqual([sheer.name_ar, sheer.sale_price, sheer.fabric_width_mm], ['شيفون، أبيض', '45.50', 3000], 'Arabic digits and decimal comma');
    assert.equal((await tech.post('/items/import').send({ csv, dryRun: true })).status, 403);
    assert.equal((await estimator.post('/items/import').send({ csv: 'sku,name_ar\nX,y', dryRun: true })).body.error, 'csv_missing_columns');
  });

  test('CSV export: Excel-friendly UTF-8 with BOM, costs only for those allowed', async () => {
    const r = await admin.get('/items/export.csv').buffer(true).parse((res: any, cb: any) => { let d = ''; res.setEncoding('utf8'); res.on('data', (x: string) => (d += x)); res.on('end', () => cb(null, d)); });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/csv/);
    assert.ok(r.body.startsWith('﻿sku,category,name_ar'));
    assert.ok(r.body.includes('VEL-001,curtain_fabric,مخمل ملكي,Royal velvet,m,105.00,55.00'), JSON.stringify(r.body.slice(0, 600)));
    assert.ok(r.body.includes(',شيفون، أبيض,'), 'the Arabic comma is not a separator, so no quoting is needed');
    assert.equal((await tech.get('/items/export.csv')).status, 403);
  });

  test('lookup by barcode, SKU (case-insensitive) or sample code', async () => {
    assert.equal(ok(await tech.get('/catalog/lookup?code=6281000000017')).item.sku, 'VEL-001');
    assert.equal(ok(await tech.get('/catalog/lookup?code=vel-001')).item.id, S.velvet);
    assert.equal((await tech.get('/catalog/lookup?code=NOPE-404')).status, 404);
  });
});

describe('samples', () => {
  test('register, check out to a client for a project, overdue, return; every move is logged', async () => {
    S.project = ok(await admin.post('/projects').send({ name: 'فيلا أم خالد', projectTypeId: S.type, branchId: ok(await admin.get('/branches'))[0].id }), 201).id;
    const s = ok(await admin.post('/samples').send({ itemId: S.velvet, location: 'الرف أ-3' }), 201);
    S.sample = s.id;
    assert.equal(s.code, `S-${year}-0001`);
    assert.equal(ok(await tech.get(`/catalog/lookup?code=${s.code}`)).type, 'sample');

    const out = ok(await tech.post(`/samples/${s.id}/checkout`).send({ contactId: S.customer, projectId: S.project, dueBackAt: isoDay(-1), note: 'لمطابقة لون الكنب' }));
    assert.deepEqual([out.status, out.holder_name, out.holder_kind, out.overdue], ['checked_out', 'أم خالد', 'contact', true]);
    assert.equal((await tech.post(`/samples/${s.id}/checkout`).send({ contactId: S.customer, dueBackAt: isoDay(3) })).status, 409);
    assert.deepEqual(ok(await tech.get('/samples?overdue=true')).map((x: any) => x.id), [s.id]);
    assert.deepEqual(ok(await admin.get('/dashboard/summary')).samples, { out: 1, overdue: 1 });

    ok(await tech.post(`/samples/${s.id}/return`).send({ location: 'الرف ب-1' }));
    const d = ok(await tech.get(`/samples/${s.id}`));
    assert.equal(d.location, 'الرف ب-1');
    assert.deepEqual(d.movements.map((m: any) => m.action), ['return', 'checkout', 'created']);
    assert.equal(d.movements[1].contact_name, 'أم خالد');
    assert.equal(d.movements[1].note, 'لمطابقة لون الكنب');
    assert.equal(d.movements[1].project_code, `P-${year}-0001`);
    assert.equal(d.movements[1].by_name, 'technician');
  });

  test('lost / found / retired need catalog.edit', async () => {
    assert.equal((await tech.post(`/samples/${S.sample}/status`).send({ status: 'lost' })).status, 403);
    ok(await admin.post(`/samples/${S.sample}/status`).send({ status: 'lost', note: 'لم يُعد' }));
    assert.equal((await tech.post(`/samples/${S.sample}/checkout`).send({ contactId: S.customer, dueBackAt: isoDay(2) })).status, 409);
    ok(await admin.post(`/samples/${S.sample}/status`).send({ status: 'available' }));
    assert.deepEqual(ok(await admin.get(`/samples/${S.sample}`)).movements.slice(0, 2).map((m: any) => m.action), ['found', 'lost']);
  });
});

describe('measurements use the catalogue', () => {
  test('a chosen fabric supplies width and repeat; lining type comes from the lining item; totals per item', async () => {
    const site = ok(await admin.post(`/projects/${S.project}/sites`).send({ name: 'الفيلا' }), 201).id;
    const floor = ok(await admin.post(`/sites/${site}/floors`).send({ name: 'الأرضي' }), 201).id;
    S.room = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'المجلس' }), 201).id;
    const o = ok(await admin.post(`/rooms/${S.room}/openings`).send({ label: 'نافذة', product: 'curtain', widthMm: 2000, heightMm: 1500,
      mount: 'wall', lengthType: 'floor', trackHeightMm: 2700, fabricItemId: S.velvet, liningItemId: S.lining, trackItemId: S.track }), 201);
    const r = o.calc.result;
    // Velvet: width 1400 (usable 1370), repeat 640 — taken from the catalogue item
    assert.equal(r.widthsPerPanel, 2, '⌈2450 / 1370⌉');
    assert.equal(r.cutLengthMm, 3200, '3040 rounded up to 5 × 640');
    assert.equal(r.fabricPerOpeningMm, 4 * 3200 + 640);
    assert.ok(r.liningPerOpeningMm > 0, 'blackout lining from the lining item');
    S.opening = o.id;
    ok(await admin.post(`/rooms/${S.room}/openings`).send({ label: 'رول', product: 'roller_blind', widthMm: 1000, heightMm: 1500, mount: 'recess', quantity: 2, fabricItemId: S.blind }), 201);

    const m = ok(await admin.get(`/projects/${S.project}/measurements`));
    const by = Object.fromEntries(m.totals.byItem.map((x: any) => [x.sku, x]));
    assert.equal(by['VEL-001'].quantity, Math.ceil((13440 * 1.05) / 100) / 10, 'fabric order in metres');
    assert.equal(by['TRK-AL'].quantity, 2.3);
    assert.equal(by['LIN-BO'].unit, 'm');
    assert.equal(by['RB-SUN'].quantity, 2.97, 'm² item → area: 2 × 0.99 × 1.5');
    assert.equal(m.sites[0].floors[0].rooms[0].openings[0].fabric_item.sku, 'VEL-001');
    assert.equal(m.sites[0].floors[0].rooms[0].openings[0].fabric_item.cost_price, undefined, 'never cost in measurements');
  });

  test('wrong kinds and inactive items are refused; items in use cannot be deleted', async () => {
    const bad = await admin.patch(`/openings/${S.opening}`).send({ fabricItemId: S.track });
    assert.equal(bad.status, 400);
    assert.deepEqual([bad.body.error, bad.body.expected, bad.body.actual], ['item_kind_mismatch', 'fabric', 'track']);
    assert.equal((await admin.patch(`/openings/${S.opening}`).send({ fabricItemId: S.blind })).body.error, 'item_kind_mismatch', 'blind fabric on a curtain');
    const old = ok(await admin.post('/items').send({ categoryId: S.cat.curtain_fabric, sku: 'OLD-1', nameAr: 'قديم', unit: 'm', salePrice: 10, fabricWidthMm: 2800, isActive: false }), 201).id;
    assert.equal((await admin.patch(`/openings/${S.opening}`).send({ fabricItemId: old })).body.error, 'item_inactive');
    assert.equal((await admin.delete(`/items/${S.velvet}`)).status, 409);
    ok(await admin.delete(`/items/${old}`));
  });

  test('the approval snapshot freezes the chosen items', async () => {
    ok(await admin.post(`/projects/${S.project}/measurements/submit`).send({}));
    ok(await admin.post(`/projects/${S.project}/measurements/approve`).send({}));
    const snap = ok(await admin.get(`/projects/${S.project}/measurements/approvals/1`));
    const o = snap.snapshot.openings.find((x: any) => x.id === S.opening);
    assert.deepEqual([o.items.fabric.sku, o.items.lining.lining_type, o.items.track.sku], ['VEL-001', 'blackout', 'TRK-AL']);
    assert.equal(o.items.fabric.sale_price, '105.00', 'price at approval time');
    assert.ok(snap.totals.byItem.length === 4);
  });
});

describe('isolation', () => {
  test('another tenant cannot find or touch the catalogue or samples', async () => {
    assert.equal((await other.get(`/items/${S.velvet}`)).status, 404);
    assert.equal((await other.get('/catalog/lookup?code=VEL-001')).status, 404);
    assert.equal((await other.patch(`/items/${S.velvet}`).send({ salePrice: 1 })).status, 404);
    assert.equal((await other.post(`/samples/${S.sample}/checkout`).send({ contactId: S.customer, dueBackAt: isoDay(1) })).status, 404);
    assert.equal(ok(await other.get('/items')).total, 0);
  });
});
