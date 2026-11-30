// Phase 7 end-to-end tests over HTTP: project needs from the accepted quotation, draft purchase orders per supplier,
// human approval (four eyes), receiving, stock levels and cost visibility, issue/return/transfer/count, cost comparison.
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
let admin: C, buyer: C, keeper: C, executive: C, designer: C, other: C;
const S: Record<string, any> = {};
const need = (n: any, id: string) => n.items.find((i: any) => i.item_id === id);

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['i', 'admin@inv.p7.test'], ['o', 'admin@other.p7.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P7 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@inv.p7.test'); other = await login('admin@other.p7.test');
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  S.branch = ok(await admin.get('/branches'))[0].id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [email, key] of [['buyer', 'procurement_officer'], ['keeper', 'storekeeper'], ['executive', 'executive'], ['designer', 'designer']]) {
    ok(await admin.post('/users').send({ email: `${email}@inv.p7.test`, fullName: email, initialPassword: PW, role: { roleId: role(key), scopeType: 'tenant' } }), 201);
  }
  buyer = await login('buyer@inv.p7.test'); keeper = await login('keeper@inv.p7.test');
  executive = await login('executive@inv.p7.test'); designer = await login('designer@inv.p7.test');
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.supA = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع الأقمشة' }), 201).id;
  S.supB = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مورد السكك' }), 201).id;
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'أبو ناصر' }), 201).id;
  const item = async (b: object) => ok(await admin.post('/items').send(b), 201).id;
  S.fabric = await item({ categoryId: cat.curtain_fabric, sku: 'VEL-7', nameAr: 'مخمل', unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400, supplierContactId: S.supA, leadTimeDays: 10, minOrderQty: 25 });
  S.lining = await item({ categoryId: cat.lining, sku: 'LIN-7', nameAr: 'بطانة', unit: 'm', salePrice: 30, costPrice: 14, fabricWidthMm: 2800, liningType: 'blackout', supplierContactId: S.supA });
  S.track = await item({ categoryId: cat.track, sku: 'TRK-7', nameAr: 'سكة', unit: 'm', salePrice: 45, costPrice: 25, supplierContactId: S.supB, leadTimeDays: 3 });
  S.motor = await item({ categoryId: cat.motor, sku: 'MOT-7', nameAr: 'محرك', unit: 'each', salePrice: 650, costPrice: 410 });
  S.service = await item({ categoryId: cat.service, sku: 'SRV-7', nameAr: 'تركيب', unit: 'each', salePrice: 60, costPrice: 30 });
  S.project = ok(await admin.post('/projects').send({ name: 'فيلا أبو ناصر', projectTypeId: type, branchId: S.branch, clientContactId: S.client }), 201).id;
  // An accepted quotation is the source of the project's material needs.
  const q = ok(await admin.post(`/projects/${S.project}/quotations`).send({ title: 'عرض' }), 201).id;
  const v = ok(await admin.get(`/quotations/${q}`)).version.id;
  for (const [itemId, kind, quantity, unitPrice, unit] of [[S.fabric, 'material', '19.8', '95', 'm'], [S.lining, 'material', '12.8', '30', 'm'],
    [S.track, 'material', '3.5', '45', 'm'], [S.motor, 'material', '1', '650', 'each'], [S.service, 'installation', '1', '60', 'each']]) {
    ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind, itemId, description: 'بند', quantity, unit, unitPrice }), 201);
  }
  ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind: 'transport', description: 'نقل', quantity: 1, unit: 'each', unitPrice: 150, unitCost: 90 }), 201);
  for (const a of ['submit', 'approve', 'send', 'accept']) ok(await admin.post(`/quotation-versions/${v}/${a}`).send({}));
});
after(async () => { await app.close(); await owner.end(); });

describe('warehouses', () => {
  test('create, unique code, rights', async () => {
    S.main = ok(await keeper.post('/warehouses').send({ branchId: S.branch, code: 'main', name: 'المستودع الرئيسي' }), 201).id;
    S.show = ok(await admin.post('/warehouses').send({ branchId: S.branch, code: 'SHOW', name: 'مستودع المعرض' }), 201).id;
    assert.equal((await admin.post('/warehouses').send({ branchId: S.branch, code: 'MAIN', name: 'x' })).status, 409);
    assert.equal((await buyer.post('/warehouses').send({ branchId: S.branch, code: 'X1', name: 'x' })).status, 403, 'procurement officer: inventory V only');
    const list = ok(await buyer.get('/warehouses'));
    assert.deepEqual(list.map((w: any) => w.code), ['MAIN', 'SHOW']);
  });
});

describe('project needs and purchase orders', () => {
  test('needs come from the accepted quotation; services are not materials', async () => {
    const n = ok(await buyer.get(`/projects/${S.project}/procurement`));
    assert.equal(n.accepted.length, 1);
    assert.deepEqual(n.items.map((i: any) => i.sku).sort(), ['LIN-7', 'MOT-7', 'TRK-7', 'VEL-7'], 'fabric, lining, track, motor — not the service or transport');
    assert.deepEqual([need(n, S.fabric).needed, need(n, S.fabric).to_order], ['19.800', '19.800']);
    assert.equal(n.costVisible, true, 'procurement officer edits the catalogue');
    assert.equal((await designer.get(`/projects/${S.project}/procurement`)).status, 403);
  });

  test('generate draft orders per supplier, honouring minimum order quantities', async () => {
    assert.equal((await keeper.post(`/projects/${S.project}/procurement/generate`).send({ warehouseId: S.main })).status, 403);
    const g = ok(await buyer.post(`/projects/${S.project}/procurement/generate`).send({ warehouseId: S.main }));
    assert.equal(g.created.length, 2);
    assert.deepEqual(g.skipped.map((s: any) => [s.sku, s.reason]), [['MOT-7', 'no_supplier']]);
    S.poA = g.created.find((x: any) => x.supplier === 'مصنع الأقمشة').id;
    S.poB = g.created.find((x: any) => x.supplier === 'مورد السكك').id;
    const a = ok(await buyer.get(`/purchase-orders/${S.poA}`));
    assert.equal(a.po.status, 'draft');
    assert.equal(a.project.id, S.project);
    const fab = a.lines.find((l: any) => l.item_id === S.fabric);
    assert.deepEqual([fab.quantity, fab.unit_cost, fab.unit], ['25.000', '52.00', 'm'], 'raised to the minimum order of 25 m, at catalogue cost');
    assert.deepEqual([a.po.subtotal, a.po.vat, a.po.total], ['1479.20', '221.88', '1701.08'], '25×52 + 12.8×14');
    assert.equal(a.po.expected_date > new Date().toISOString().slice(0, 10), true, 'lead time of 10 days');
    // Asked again: only the motor is still missing, and it has no supplier.
    const again = ok(await buyer.post(`/projects/${S.project}/procurement/generate`).send({ warehouseId: S.main }));
    assert.deepEqual([again.created.length, again.skipped.length], [0, 1]);
    const n = ok(await buyer.get(`/projects/${S.project}/procurement`));
    assert.deepEqual([need(n, S.fabric).ordered, need(n, S.fabric).to_order], ['25.000', '0']);
  });

  test('draft edits, submission locks, human approval with four eyes, then send', async () => {
    const a = ok(await buyer.get(`/purchase-orders/${S.poA}`));
    const lin = a.lines.find((l: any) => l.item_id === S.lining);
    ok(await buyer.patch(`/purchase-order-lines/${lin.id}`).send({ unitCost: '13.50' }));
    assert.equal((await buyer.post(`/purchase-orders/${S.poA}/lines`).send({ itemId: S.service, quantity: 1 })).status, 409, 'services are not purchased into stock');
    ok(await buyer.post(`/purchase-orders/${S.poA}/submit`).send({}));
    const locked = await buyer.patch(`/purchase-order-lines/${lin.id}`).send({ unitCost: '1' });
    assert.deepEqual([locked.status, locked.body.error], [409, 'purchase_order_locked']);
    assert.equal((await buyer.post(`/purchase-orders/${S.poA}/approve`).send({})).status, 403, 'buyer cannot approve');
    assert.equal((await buyer.post(`/purchase-orders/${S.poA}/receive`).send({ lines: [{ lineId: lin.id, quantity: 1 }] })).status, 403);
    ok(await executive.post(`/purchase-orders/${S.poA}/approve`).send({ note: 'موافق' }));
    ok(await buyer.post(`/purchase-orders/${S.poA}/send`).send({}));
    const sent = ok(await buyer.get(`/purchase-orders/${S.poA}`));
    assert.deepEqual([sent.po.status, sent.po.approved_by_name, sent.po.total], ['sent', 'executive', '1693.72']);
    // The admin may approve, but not an order they submitted while another approver exists.
    ok(await admin.post(`/purchase-orders/${S.poB}/submit`).send({}));
    const self = await admin.post(`/purchase-orders/${S.poB}/approve`).send({});
    assert.deepEqual([self.status, self.body.error], [403, 'same_user_cannot_approve']);
    ok(await executive.post(`/purchase-orders/${S.poB}/approve`).send({}));
    const dash = ok(await executive.get('/dashboard/summary'));
    assert.deepEqual([dash.purchasing.open, dash.purchasing.pending_approval], [2, 0]);
  });

  test('receiving: partial, over-receipt refused, then full', async () => {
    const a = ok(await keeper.get(`/purchase-orders/${S.poA}`));
    const fab = a.lines.find((l: any) => l.item_id === S.fabric), lin = a.lines.find((l: any) => l.item_id === S.lining);
    const r1 = ok(await keeper.post(`/purchase-orders/${S.poA}/receive`).send({ note: 'الشحنة الأولى', lines: [{ lineId: fab.id, quantity: '10' }] }));
    assert.match(r1.number, /^GRN-\d{4}-\d+$/);
    assert.equal(r1.status, 'partially_received');
    const over = await keeper.post(`/purchase-orders/${S.poA}/receive`).send({ lines: [{ lineId: fab.id, quantity: '15.5' }] });
    assert.deepEqual([over.status, over.body.error, over.body.open], [409, 'over_receipt', '15']);
    const r2 = ok(await keeper.post(`/purchase-orders/${S.poA}/receive`).send({ lines: [{ lineId: fab.id, quantity: '15' }, { lineId: lin.id, quantity: '12.8' }] }));
    assert.equal(r2.status, 'received');
    const after = ok(await keeper.get(`/purchase-orders/${S.poA}`));
    assert.equal(after.receipts.length, 2);
    assert.equal((await buyer.post(`/purchase-orders/${S.poA}/cancel`).send({ note: 'إلغاء' })).status, 409, 'received orders cannot be cancelled');
    // Track order: partial, then short-closed.
    const b = ok(await keeper.get(`/purchase-orders/${S.poB}`));
    ok(await keeper.post(`/purchase-orders/${S.poB}/receive`).send({ lines: [{ lineId: b.lines[0].id, quantity: '3' }] }));
    assert.equal((await buyer.post(`/purchase-orders/${S.poB}/close`).send({})).status, 400, 'a reason is required');
    ok(await buyer.post(`/purchase-orders/${S.poB}/close`).send({ note: 'المورد لا يملك الباقي' }));
    const n = ok(await buyer.get(`/projects/${S.project}/procurement`));
    assert.deepEqual([need(n, S.track).ordered, need(n, S.track).to_order], ['3.000', '0.500'], 'a short-closed order counts what came');
  });
});

describe('stock', () => {
  test('levels: storekeepers see quantities, not costs', async () => {
    const k = ok(await keeper.get(`/stock?warehouseId=${S.main}`));
    const fab = k.items.find((i: any) => i.item_id === S.fabric);
    assert.equal(fab.quantity, '25.000');
    assert.ok(!('avg_cost' in fab) && !('value' in fab) && k.totalValue === undefined);
    const a = ok(await admin.get(`/stock?warehouseId=${S.main}`));
    assert.equal(a.items.find((i: any) => i.item_id === S.fabric).avg_cost, '52.0000');
    assert.equal(a.totalValue, (25 * 52 + 12.8 * 13.5 + 3 * 25).toFixed(2));
  });

  test('issue to the project at average cost; shortages are refused with what is available', async () => {
    const short = await keeper.post('/stock/issue').send({ warehouseId: S.main, projectId: S.project, lines: [{ itemId: S.fabric, quantity: '25.5' }] });
    assert.deepEqual([short.status, short.body.error, short.body.available, short.body.sku], [409, 'insufficient_stock', '25.000', 'VEL-7']);
    const iss = ok(await keeper.post('/stock/issue').send({ warehouseId: S.main, projectId: S.project, note: 'للتفصيل',
      lines: [{ itemId: S.fabric, quantity: '19.8' }, { itemId: S.track, quantity: '3' }] }));
    assert.match(iss.number, /^ISS-/);
    assert.equal(iss.value, (19.8 * 52 + 3 * 25).toFixed(2));
    assert.equal((await keeper.post('/stock/issue').send({ warehouseId: S.main, projectId: S.project, lines: [{ itemId: S.service, quantity: 1 }] })).status, 409);
    assert.equal((await buyer.post('/stock/issue').send({ warehouseId: S.main, projectId: S.project, lines: [{ itemId: S.fabric, quantity: 1 }] })).status, 403);
  });

  test('returns: at most what the project holds', async () => {
    const tooMuch = await keeper.post('/stock/return').send({ warehouseId: S.main, projectId: S.project, lines: [{ itemId: S.fabric, quantity: '20' }] });
    assert.deepEqual([tooMuch.status, tooMuch.body.error, tooMuch.body.issued], [409, 'return_exceeds_issued', '19.8']);
    ok(await keeper.post('/stock/return').send({ warehouseId: S.main, projectId: S.project, note: 'زائد عن التفصيل', lines: [{ itemId: S.fabric, quantity: '1.8' }] }));
    const lv = ok(await admin.get(`/stock?warehouseId=${S.main}`)).items.find((i: any) => i.item_id === S.fabric);
    assert.deepEqual([lv.quantity, lv.avg_cost], ['7.000', '52.0000']);
  });

  test('transfer keeps the cost; counts need a reason and the approve right', async () => {
    const t = ok(await keeper.post('/stock/transfer').send({ fromWarehouseId: S.main, toWarehouseId: S.show, lines: [{ itemId: S.lining, quantity: '2.8' }] }));
    assert.match(t.number, /^TRF-/);
    const show = ok(await admin.get(`/stock?warehouseId=${S.show}`)).items[0];
    assert.deepEqual([show.quantity, show.avg_cost], ['2.800', '13.5000']);
    assert.equal((await keeper.post('/stock/count').send({ warehouseId: S.main, note: 'جرد', lines: [{ itemId: S.fabric, countedQty: 6 }] })).status, 403);
    assert.equal((await admin.post('/stock/count').send({ warehouseId: S.main, lines: [{ itemId: S.fabric, countedQty: 6 }] })).status, 400);
    const cnt = ok(await admin.post('/stock/count').send({ warehouseId: S.main, note: 'جرد نهاية الشهر: تالف متر',
      lines: [{ itemId: S.fabric, countedQty: '6' }, { itemId: S.lining, countedQty: '10' }, { itemId: S.motor, countedQty: '2', unitCost: '400' }] }));
    assert.deepEqual(cnt.changes.map((x: any) => x.diff), ['-1.000', '2.000'], 'lining unchanged (10 = 10)');
    const ledger = ok(await admin.get(`/stock/movements?kind=adjustment`));
    assert.equal(ledger.length, 2);
    assert.equal(ledger.find((m: any) => m.item_id === S.motor).unit_cost, '400.0000');
    assert.equal(ok(await keeper.get(`/stock/movements?kind=adjustment`)).every((m: any) => !('unit_cost' in m)), true);
  });

  test('reorder points and the low-stock list', async () => {
    ok(await keeper.put('/stock/min-qty').send({ itemId: S.track, warehouseId: S.main, minQty: '5' }));
    ok(await keeper.put('/stock/min-qty').send({ itemId: S.fabric, warehouseId: S.show, minQty: '2' }));
    const low = ok(await keeper.get('/stock?low=true')).items.map((i: any) => [i.sku, i.warehouse_code, i.quantity]);
    assert.deepEqual(low.sort(), [['TRK-7', 'MAIN', '0.000'], ['VEL-7', 'SHOW', '0.000']]);
    assert.equal(ok(await keeper.get('/dashboard/summary')).stock.low, 2);
  });
});

describe('cost comparison and isolation', () => {
  test('estimated vs actual material cost per item', async () => {
    const r = ok(await admin.get(`/projects/${S.project}/cost-comparison`));
    const fab = r.items.find((i: any) => i.item_id === S.fabric);
    assert.deepEqual([fab.est_qty, fab.est_cost, fab.actual_qty, fab.actual_cost, fab.variance], ['19.800', '1029.60', '18.000', '936.00', '-93.60']);
    const trk = r.items.find((i: any) => i.item_id === S.track);
    assert.deepEqual([trk.est_cost, trk.actual_cost], ['87.50', '75.00']);
    assert.equal(r.items.find((i: any) => i.item_id === S.motor).variance, null, 'nothing issued yet: no variance');
    assert.equal(r.totals.services_est, '120.00', 'installation 30 + transport 90');
    assert.equal(r.totals.revenue, '3282.50', '1881 + 384 + 157.50 + 650 + 60 + 150');
    assert.equal((await designer.get(`/projects/${S.project}/cost-comparison`)).status, 403);
    assert.equal((await keeper.get(`/projects/${S.project}/cost-comparison`)).status, 403, 'storekeepers do not see costs');
  });

  test('another tenant sees nothing', async () => {
    assert.equal((await other.get(`/purchase-orders/${S.poA}`)).status, 404);
    assert.equal(ok(await other.get('/purchase-orders')).length, 0);
    assert.equal(ok(await other.get('/stock')).items.length, 0);
    assert.equal((await other.post('/stock/issue').send({ warehouseId: S.main, projectId: S.project, lines: [{ itemId: S.fabric, quantity: 1 }] })).status, 409, 'unknown warehouse');
  });
});
