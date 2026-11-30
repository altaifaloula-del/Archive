// Phase 6 end-to-end tests over HTTP: quotations built from approved measurements, lines, totals,
// cost visibility, internal approval, sending, acceptance, revisions, settings and isolation.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import request from 'supertest';
import { quoteTotals } from '@smart-projects/measure';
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
let admin: C, estimator: C, executive: C, designer: C, other: C;
const S: Record<string, any> = {};
const linesOf = (q: any) => q.lines.map((l: any) => ({ quantity: l.quantity, unitPrice: l.unit_price, discountPct: l.discount_pct, vatRate: l.vat_rate, unitCost: l.unit_cost }));

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['q', 'admin@quote.p6.test'], ['o', 'admin@other.p6.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P6 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@quote.p6.test'); other = await login('admin@other.p6.test');
  S.type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const k of ['estimator', 'executive', 'designer']) {
    ok(await admin.post('/users').send({ email: `${k}@quote.p6.test`, fullName: k, initialPassword: PW, role: { roleId: role(k), scopeType: 'tenant' } }), 201);
  }
  estimator = await login('estimator@quote.p6.test'); executive = await login('executive@quote.p6.test'); designer = await login('designer@quote.p6.test');
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.velvet = ok(await admin.post('/items').send({ categoryId: cat.curtain_fabric, sku: 'VEL-001', nameAr: 'مخمل ملكي', unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400 }), 201).id;
  S.lining = ok(await admin.post('/items').send({ categoryId: cat.lining, sku: 'LIN-BO', nameAr: 'بطانة بلاك آوت', unit: 'm', salePrice: 30, costPrice: 14, fabricWidthMm: 2800, liningType: 'blackout' }), 201).id;
  S.track = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-AL', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 45, costPrice: 25 }), 201).id;
  S.blind = ok(await admin.post('/items').send({ categoryId: cat.blind_fabric, sku: 'RB-SUN', nameAr: 'رول عازل', unit: 'm2', salePrice: 120, costPrice: 70, fabricWidthMm: 2500 }), 201).id;
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'أبو فهد', phone: '+966500000006' }), 201).id;
  S.project = ok(await admin.post('/projects').send({ name: 'فيلا النخيل', projectTypeId: S.type, branchId: branch, clientContactId: S.client }), 201).id;
  const site = ok(await admin.post(`/projects/${S.project}/sites`).send({ name: 'الفيلا' }), 201).id;
  const floor = ok(await admin.post(`/sites/${site}/floors`).send({ name: 'الأرضي', level: 0 }), 201).id;
  S.majlis = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'المجلس' }), 201).id;
  S.kitchen = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'المطبخ' }), 201).id;
});
after(async () => { await app.close(); await owner.end(); });

describe('building from measurements', () => {
  test('refused until measurements are approved', async () => {
    const r = await estimator.post(`/projects/${S.project}/quotations/from-measurements`).send({});
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'measurements_not_approved');
  });

  test('lines per opening: fabric, lining, track, tailoring, installation, blinds, transport', async () => {
    S.curtain = ok(await admin.post(`/rooms/${S.majlis}/openings`).send({ label: 'نافذة المجلس', product: 'curtain', widthMm: 2000, heightMm: 1500,
      mount: 'wall', lengthType: 'floor', trackHeightMm: 2700, fabricItemId: S.velvet, liningItemId: S.lining, trackItemId: S.track }), 201).id;
    S.rb = ok(await admin.post(`/rooms/${S.kitchen}/openings`).send({ label: 'نوافذ المطبخ', product: 'roller_blind', widthMm: 1000, heightMm: 1500,
      mount: 'recess', quantity: 2, fabricItemId: S.blind }), 201).id;
    ok(await admin.post(`/projects/${S.project}/measurements/submit`).send({}));
    ok(await admin.post(`/projects/${S.project}/measurements/approve`).send({}));
    // A price change after approval: the quotation uses today's catalogue price, quantities from the snapshot.
    ok(await admin.patch(`/items/${S.velvet}`).send({ salePrice: 100 }));
    const snap = ok(await admin.get(`/projects/${S.project}/measurements/approvals/1`)).snapshot.openings;
    const cur = snap.find((o: any) => o.id === S.curtain).result, rb = snap.find((o: any) => o.id === S.rb).result;

    const made = ok(await estimator.post(`/projects/${S.project}/quotations/from-measurements`).send({}), 201);
    S.q = made.id;
    assert.equal(made.lines, 9, 'curtain: fabric, lining, track, tailoring, installation · blinds: fabric, making, installation · transport');
    const q = ok(await estimator.get(`/quotations/${S.q}`));
    S.v1 = q.version.id;
    assert.match(q.quotation.number, /^Q-\d{4}-\d+$/);
    assert.equal(q.quotation.measurement_version, 1);
    assert.equal(q.project.client_name, 'أبو فهد');
    assert.equal(q.version.status, 'draft');
    const by = (re: RegExp) => q.lines.find((l: any) => re.test(l.description));
    const fabric = by(/مخمل/);
    assert.deepEqual([fabric.kind, fabric.unit, Number(fabric.quantity), fabric.unit_price, fabric.unit_cost, fabric.group_label],
      ['material', 'm', cur.fabricOrderMm / 1000, '100.00', '52.00', 'الأرضي — المجلس']);
    assert.equal(Number(by(/بطانة/).quantity), cur.liningOrderMm / 1000);
    assert.equal(Number(by(/سكة/).quantity), cur.trackOrderMm / 1000);
    assert.deepEqual([Number(by(/تفصيل/).quantity), by(/تفصيل/).unit_price], [cur.trackOrderMm / 1000, '35.00']);
    const blind = by(/رول عازل/);
    assert.deepEqual([blind.unit, Number(blind.quantity)], ['m2', (rb.areaMm2 * 2) / 1e6]);
    assert.deepEqual([Number(by(/تصنيع رول/).quantity), Number(by(/المطبخ — تركيب/).quantity)], [(rb.areaMm2 * 2) / 1e6, 2]);
    assert.equal(by(/نقل/).unit_price, '150.00');
    // The stored totals equal the shared pricing engine on the same lines.
    const ts = quoteTotals(linesOf(q), q.version.discount_pct);
    assert.deepEqual([q.version.subtotal, q.version.vat, q.version.total, q.version.cost], [ts.subtotal, ts.vat, ts.total, ts.cost]);
    assert.equal(q.version.cost_complete, true);
    assert.equal(Number(q.version.margin_pct), ts.marginPct);
    assert.match(q.version.terms, /دفعة مقدمة/);
    assert.deepEqual(q.rights, { edit: true, approve: false, delete: false, create: true }, 'estimator: V C E X');
  });
});

describe('cost visibility and rights', () => {
  test('a designer sees prices but no costs or margin, and cannot edit', async () => {
    const q = ok(await designer.get(`/quotations/${S.q}`));
    assert.equal(q.costVisible, false);
    assert.ok(!('cost' in q.version) && !('margin_pct' in q.version));
    assert.ok(q.lines.every((l: any) => !('unit_cost' in l)));
    assert.ok(!JSON.stringify(q).includes('"52.00"'), 'no cost value anywhere in the payload');
    const list = ok(await designer.get(`/projects/${S.project}/quotations`));
    assert.ok(!('cost' in list[0]) && !('margin_pct' in list[0]));
    assert.equal((await designer.post(`/quotation-versions/${S.v1}/lines`).send({ kind: 'other', description: 'x', quantity: 1, unit: 'each', unitPrice: 1 })).status, 403);
    assert.equal((await designer.post(`/projects/${S.project}/quotations`).send({})).status, 403);
  });

  test('lines: validation, catalogue cost recorded, edits recalc totals', async () => {
    const bad = await estimator.post(`/quotation-versions/${S.v1}/lines`).send({ kind: 'other', description: 'x', quantity: '1.2345', unit: 'each', unitPrice: 1 });
    assert.equal(bad.status, 400, 'three decimals at most');
    assert.equal((await estimator.post(`/quotation-versions/${S.v1}/lines`).send({ kind: 'other', description: 'x', quantity: 1, unit: 'each', unitPrice: -5 })).status, 400);
    const motor = ok(await estimator.post(`/quotation-versions/${S.v1}/lines`).send({ kind: 'material', itemId: S.track, description: 'سكة إضافية',
      quantity: '2.5', unit: 'm', unitPrice: '45', discountPct: '10' }), 201);
    assert.equal(motor.unit_cost, '25.00', 'catalogue cost taken when not given');
    assert.equal(motor.net, '101.25', '2.5 × 45 − 10%');
    S.extra = motor.id;
    ok(await estimator.patch(`/quotation-lines/${S.extra}`).send({ quantity: 3 }));
    ok(await estimator.patch(`/quotation-versions/${S.v1}`).send({ discountPct: '5', notes: 'شامل الإزالة' }));
    const q = ok(await estimator.get(`/quotations/${S.q}`));
    const ts = quoteTotals(linesOf(q), '5');
    assert.deepEqual([q.version.discount_amount, q.version.taxable, q.version.total], [ts.discount, ts.taxable, ts.total]);
    assert.equal(q.lines.find((l: any) => l.id === S.extra).net, '121.50');
    // A designer cannot see costs, so the API also ignores costs it sends (the catalogue cost is used).
    const pm = ok(await executive.get(`/quotations/${S.q}`));
    assert.equal(pm.costVisible, true, 'finance.view sees cost');
  });
});

describe('workflow', () => {
  test('submit locks the draft; only an approver approves; then send', async () => {
    ok(await estimator.post(`/quotation-versions/${S.v1}/submit`).send({ note: 'جاهز' }));
    const locked = await estimator.patch(`/quotation-lines/${S.extra}`).send({ quantity: 9 });
    assert.deepEqual([locked.status, locked.body.error], [409, 'quotation_locked']);
    assert.equal((await estimator.patch(`/quotation-versions/${S.v1}`).send({ discountPct: 50 })).status, 409);
    assert.equal((await estimator.post(`/quotation-versions/${S.v1}/approve`).send({})).status, 403);
    assert.equal((await estimator.post(`/quotation-versions/${S.v1}/send`).send({})).status, 409, 'not approved yet');
    const dash = ok(await executive.get('/dashboard/summary'));
    assert.equal(dash.quotations.pending_approval, 1);
    ok(await executive.post(`/quotation-versions/${S.v1}/return`).send({ note: 'راجع الخصم' }));
    ok(await estimator.patch(`/quotation-versions/${S.v1}`).send({ discountPct: '3' }));
    ok(await estimator.post(`/quotation-versions/${S.v1}/submit`).send({}));
    const ap = ok(await executive.post(`/quotation-versions/${S.v1}/approve`).send({ note: 'معتمد' }));
    assert.equal(ap.status, 'approved');
    ok(await estimator.post(`/quotation-versions/${S.v1}/send`).send({}));
    const q = ok(await estimator.get(`/quotations/${S.q}`));
    assert.deepEqual([q.version.status, q.version.approved_by_name, q.version.submitted_by_name], ['sent', 'executive', 'estimator']);
    assert.equal(q.quotation.expired, false);
    assert.equal(ok(await executive.get('/dashboard/summary')).quotations.sent, 1);
    S.total1 = q.version.total;
  });

  test('revising a sent quotation supersedes it and copies the lines', async () => {
    const before = ok(await estimator.get(`/quotations/${S.q}`)).lines.length;
    const nv = ok(await estimator.post(`/quotations/${S.q}/revise`).send({}));
    assert.equal(nv.version, 2);
    assert.equal((await estimator.post(`/quotations/${S.q}/revise`).send({})).status, 409, 'a draft already exists');
    const q = ok(await estimator.get(`/quotations/${S.q}`));
    assert.deepEqual(q.versions.map((v: any) => [v.version, v.status]), [[2, 'draft'], [1, 'superseded']]);
    assert.equal(q.lines.length, before);
    assert.equal(q.version.discount_pct, '3.00');
    assert.equal(q.version.total, S.total1, 'same content, same total');
    S.v2 = q.version.id;
    // The old version can still be read as it was.
    const v1 = ok(await estimator.get(`/quotations/${S.q}?version=1`));
    assert.equal(v1.version.status, 'superseded');
    // Delete a line on v2 only.
    ok(await estimator.delete(`/quotation-lines/${q.lines.find((l: any) => /نقل/.test(l.description)).id}`));
    assert.equal(ok(await estimator.get(`/quotations/${S.q}?version=1`)).lines.length, before);
  });

  test('acceptance sets the budget and moves the project to client approval', async () => {
    ok(await estimator.post(`/quotation-versions/${S.v2}/submit`).send({}));
    ok(await executive.post(`/quotation-versions/${S.v2}/approve`).send({}));
    ok(await estimator.post(`/quotation-versions/${S.v2}/send`).send({}));
    const rej = await estimator.post(`/quotation-versions/${S.v2}/reject`).send({});
    assert.deepEqual([rej.status, rej.body.error], [400, 'reason_required']);
    const acc = ok(await estimator.post(`/quotation-versions/${S.v2}/accept`).send({ note: 'وافق العميل هاتفياً' }));
    assert.equal(acc.status, 'accepted');
    const p = ok(await admin.get(`/projects/${S.project}`));
    assert.equal(p.budget, acc.total);
    assert.equal(p.stage_key, 'client_approval');
    assert.match(p.history[0].note, /قبول عرض السعر Q-\d{4}-\d+ \(الإصدار 2\)/);
    assert.equal((await estimator.post(`/quotations/${S.q}/revise`).send({})).status, 409, 'accepted quotations are final');
    assert.equal((await admin.delete(`/quotations/${S.q}`)).status, 409, 'history cannot be deleted');
    const audit = ok(await admin.get(`/audit-log?entity=quotation_versions&entityId=${S.v2}`)).items;
    const statuses = audit.filter((a: any) => a.action === 'update' && a.before?.status !== a.after?.status).map((a: any) => a.after.status).reverse();
    assert.deepEqual(statuses, ['pending_approval', 'approved', 'sent', 'accepted'], 'every transition audited');
  });

  test('rejection needs a reason; an empty draft quotation can be deleted', async () => {
    const e = ok(await estimator.post(`/projects/${S.project}/quotations`).send({ title: 'عرض بديل' }), 201);
    const q = ok(await estimator.get(`/quotations/${e.id}`));
    assert.equal((await estimator.post(`/quotation-versions/${q.version.id}/submit`).send({})).status, 422, 'no lines');
    ok(await estimator.post(`/quotation-versions/${q.version.id}/lines`).send({ kind: 'service', description: 'استشارة', quantity: 1, unit: 'each', unitPrice: 200 }), 201);
    ok(await estimator.post(`/quotation-versions/${q.version.id}/submit`).send({}));
    ok(await executive.post(`/quotation-versions/${q.version.id}/approve`).send({}));
    ok(await estimator.post(`/quotation-versions/${q.version.id}/send`).send({}));
    ok(await estimator.post(`/quotation-versions/${q.version.id}/reject`).send({ note: 'السعر مرتفع' }));
    const r = ok(await estimator.get(`/quotations/${e.id}`));
    assert.deepEqual([r.version.status, r.version.decision_note], ['rejected', 'السعر مرتفع']);

    const d = ok(await estimator.post(`/projects/${S.project}/quotations`).send({}), 201);
    assert.equal((await estimator.delete(`/quotations/${d.id}`)).status, 403, 'estimator has no delete');
    ok(await admin.delete(`/quotations/${d.id}`));
    assert.equal((await admin.get(`/quotations/${d.id}`)).status, 404);
  });

  test('expired: a sent quotation past its validity is flagged', async () => {
    const e = ok(await estimator.post(`/projects/${S.project}/quotations`).send({}), 201);
    const v = ok(await estimator.get(`/quotations/${e.id}`)).version.id;
    ok(await estimator.post(`/quotation-versions/${v}/lines`).send({ kind: 'other', description: 'بند', quantity: 1, unit: 'each', unitPrice: 10 }), 201);
    ok(await estimator.patch(`/quotations/${e.id}`).send({ validUntil: '2020-01-01' }));
    for (const [who, a] of [[estimator, 'submit'], [executive, 'approve'], [estimator, 'send']] as const) ok(await who.post(`/quotation-versions/${v}/${a}`).send({}));
    assert.equal(ok(await estimator.get(`/quotations/${e.id}`)).quotation.expired, true);
    assert.equal(ok(await estimator.get(`/projects/${S.project}/quotations`)).find((x: any) => x.id === e.id).expired, true);
    assert.equal(ok(await executive.get('/dashboard/summary')).quotations.expired, 1);
    const all = ok(await executive.get('/quotations?status=expired'));
    assert.deepEqual(all.map((x: any) => x.id), [e.id]);
    assert.equal(all[0].client_name, 'أبو فهد');
    assert.ok(ok(await designer.get('/quotations')).every((x: any) => !('cost' in x)));
    assert.equal((await executive.get('/quotations?status=bogus')).status, 400);
    assert.equal((await estimator.patch(`/quotations/${e.id}`).send({ title: 'x' })).status, 409, 'sent quotations are locked');
  });
});

describe('pricing settings', () => {
  test('only settings.edit changes them; values are validated; rules apply to new quotations', async () => {
    const s = ok(await estimator.get('/pricing-settings'));
    assert.equal(s.tailoringPricePerMetre, 35);
    assert.equal((await estimator.put('/pricing-settings').send({ ...s, transportPrice: 0 })).status, 403);
    assert.equal((await admin.put('/pricing-settings').send({ ...s, vatRate: 150 })).status, 400);
    ok(await admin.put('/pricing-settings').send({ ...s, transportPrice: 0, tailoringPricePerMetre: 40, validityDays: 30, requireSeparateApprover: true }));
    const q = ok(await estimator.post(`/projects/${S.project}/quotations/from-measurements`).send({}), 201);
    const full = ok(await estimator.get(`/quotations/${q.id}`));
    assert.equal(q.lines, 8, 'no transport line');
    assert.equal(full.lines.find((l: any) => /تفصيل/.test(l.description)).unit_price, '40.00');
    const days = (Date.parse(full.quotation.valid_until) - Date.parse(new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10))) / 86400_000;
    assert.equal(days, 30);
    // Separate approver: the admin may approve, but not a version they submitted themselves.
    ok(await admin.post(`/quotation-versions/${full.version.id}/submit`).send({}));
    const self = await admin.post(`/quotation-versions/${full.version.id}/approve`).send({});
    assert.deepEqual([self.status, self.body.error], [403, 'same_user_cannot_approve']);
    ok(await executive.post(`/quotation-versions/${full.version.id}/approve`).send({}));
  });

  test('low margin warning', async () => {
    const e = ok(await estimator.post(`/projects/${S.project}/quotations`).send({}), 201);
    const v = ok(await estimator.get(`/quotations/${e.id}`)).version.id;
    ok(await estimator.post(`/quotation-versions/${v}/lines`).send({ kind: 'material', itemId: S.velvet, description: 'مخمل بسعر التكلفة', quantity: 1, unit: 'm', unitPrice: 55 }), 201);
    const q = ok(await estimator.get(`/quotations/${e.id}`));
    assert.deepEqual(q.warnings, ['low_margin']);
    assert.deepEqual(ok(await designer.get(`/quotations/${e.id}`)).warnings, [], 'margin warnings only for people who see cost');
  });
});

describe('isolation', () => {
  test('another tenant cannot read or act on a quotation', async () => {
    assert.equal((await other.get(`/quotations/${S.q}`)).status, 404);
    assert.equal((await other.post(`/quotations/${S.q}/revise`).send({})).status, 404);
    assert.equal((await other.post(`/quotation-versions/${S.v2}/reject`).send({ note: 'x' })).status, 404);
    assert.equal((await other.get(`/projects/${S.project}/quotations`)).status, 404);
  });
});
