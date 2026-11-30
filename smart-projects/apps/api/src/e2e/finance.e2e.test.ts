// Phase 9 end-to-end tests over HTTP: tax invoices from the accepted quotation (milestones), ZATCA QR, finality,
// credit notes, receipts and balances, receivables ageing, supplier invoices matched to purchase orders, four-eyes
// supplier payments, project profitability, rights and isolation.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import request from 'supertest';
import { parseZatcaQr } from '@smart-projects/measure';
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
let admin: C, accountant: C, executive: C, pm: C, designer: C, other: C;
const S: Record<string, any> = {};
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [k, email] of [['f', 'admin@fin.p9.test'], ['o', 'admin@other.p9.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [`P9 ${k}`, email, `مدير ${k}`]);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@fin.p9.test'); other = await login('admin@other.p9.test');
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  S.type = type;
  S.branch = ok(await admin.get('/branches'))[0].id;
  S.company = ok(await admin.get('/companies'))[0].id;
  const roles = ok(await admin.get('/roles'));
  const role = (k: string) => roles.find((r: any) => r.key === k).id;
  for (const [email, key] of [['accountant', 'accountant'], ['executive', 'executive'], ['pm', 'project_manager'], ['designer', 'designer']]) {
    ok(await admin.post('/users').send({ email: `${email}@fin.p9.test`, fullName: email, initialPassword: PW, role: { roleId: role(key), scopeType: 'tenant' } }), 201);
  }
  accountant = await login('accountant@fin.p9.test'); executive = await login('executive@fin.p9.test');
  pm = await login('pm@fin.p9.test'); designer = await login('designer@fin.p9.test');
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'أبو خالد', phone: '+966511111111' }), 201).id;
  S.supplier = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع الأقمشة', vatNumber: '311111111100003' }), 201).id;
  S.project = ok(await admin.post('/projects').send({ name: 'فيلا أبو خالد', projectTypeId: type, branchId: S.branch, clientContactId: S.client, siteCity: 'الرياض' }), 201).id;
  const q = ok(await admin.post(`/projects/${S.project}/quotations`).send({ title: 'ستائر الفيلا' }), 201).id;
  const v = ok(await admin.get(`/quotations/${q}`)).version.id;
  ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind: 'material', description: 'قماش', quantity: '20', unit: 'm', unitPrice: '95', unitCost: '52' }), 201);
  ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind: 'installation', description: 'تركيب', quantity: '4', unit: 'each', unitPrice: '60', unitCost: '30' }), 201);
  ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind: 'other', description: 'رسوم تصميم (معفاة)', quantity: '1', unit: 'each', unitPrice: '100', vatRate: '0' }), 201);
  for (const a of ['submit', 'approve', 'send', 'accept']) ok(await admin.post(`/quotation-versions/${v}/${a}`).send({}));
  S.qv = v;                                    // taxable: 1900 + 240 at 15 %, 100 at 0 %  → total 2240 + 321 = 2561
});
after(async () => { await app.close(); await owner.end(); });

describe('customer invoices', () => {
  test('issuing needs the company VAT number and address; milestones come from the accepted quotation', async () => {
    assert.equal((await designer.get(`/projects/${S.project}/finance`)).status, 403);
    const d = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 50 }), 201);
    S.inv1 = d.id;
    const inv = ok(await accountant.get(`/invoices/${S.inv1}`));
    assert.deepEqual(inv.lines.map((l: any) => [l.unit_price, l.vat_rate]), [['50.00', '0.00'], ['1070.00', '15.00']], 'half of each VAT rate base');
    assert.deepEqual([inv.invoice.subtotal, inv.invoice.vat, inv.invoice.total], ['1120.00', '160.50', '1280.50']);
    assert.equal(inv.annex.length, 3, 'the quotation lines are shown as the detail of the works');
    let r = await accountant.post(`/invoices/${S.inv1}/issue`).send({});
    assert.deepEqual([r.status, r.body.error], [409, 'company_vat_missing']);
    ok(await admin.patch(`/companies/${S.company}`).send({ vatNumber: '300000000000003' }));
    r = await accountant.post(`/invoices/${S.inv1}/issue`).send({});
    assert.deepEqual([r.status, r.body.error], [409, 'seller_address_missing']);
    assert.equal((await accountant.put('/finance-settings').send({ sellerAddress: 'x' })).status, 403);
    ok(await admin.put('/finance-settings').send({ sellerAddress: 'الرياض، طريق الملك فهد، مبنى 12', crNumber: '1010000000', bankDetails: 'SA0000000000000000000000', paymentTermsDays: 15 }));
  });

  test('issue: consecutive number, simplified type for a consumer, ZATCA QR, then final', async () => {
    const r = ok(await accountant.post(`/invoices/${S.inv1}/issue`).send({}));
    assert.match(r.number, /^INV-\d{4}-0001$/);
    assert.equal(r.invoice_type, 'simplified', 'the client has no VAT number');
    const f = parseZatcaQr(r.qr);
    const name = ok(await admin.get('/companies'))[0].name_ar;
    assert.deepEqual([f[1], f[2], f[4], f[5]], [name, '300000000000003', '1280.50', '160.50']);
    assert.match(f[3], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const inv = ok(await pm.get(`/invoices/${S.inv1}`));
    assert.equal(inv.invoice.seller.address, 'الرياض، طريق الملك فهد، مبنى 12');
    assert.equal(inv.invoice.buyer.name, 'أبو خالد');
    assert.equal(inv.balance, '1280.50');
    // Final.
    assert.equal((await accountant.patch(`/invoices/${S.inv1}`).send({ title: 'x' })).status, 409);
    assert.equal((await accountant.delete(`/invoices/${S.inv1}`)).status, 409);
    assert.equal((await accountant.post(`/invoices/${S.inv1}/lines`).send({ description: 'x', quantity: 1, unit: 'each', unitPrice: 1 })).status, 409);
    assert.equal((await pm.post(`/projects/${S.project}/invoices`).send({ mode: 'blank' })).status, 403, 'project manager: finance V');
  });

  test('milestones cannot pass 100 % of the quotation', async () => {
    const over = await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 60 });
    assert.deepEqual([over.status, over.body.error, Number(over.body.invoiced_pct)], [409, 'milestone_exceeds_quotation', 50]);
    S.inv2 = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 50 }), 201).id;
    const extra = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 10 }), 201).id;
    ok(await accountant.post(`/invoices/${S.inv2}/issue`).send({}));
    const late = await accountant.post(`/invoices/${extra}/issue`).send({});
    assert.equal(late.status, 422, 'the database stops a draft prepared before the limit was reached');
    assert.match(late.body.message, /exceed 100%/);
    ok(await accountant.delete(`/invoices/${extra}`));
    const ov = ok(await pm.get(`/projects/${S.project}/finance`));
    assert.equal(Number(ov.quotations[0].invoiced_pct), 100);
    assert.equal(ov.totals.invoiced, '2561.00', 'two halves add up to the quotation total exactly');
  });

  test('receipts: never above the balance; voiding needs payments.approve', async () => {
    const over = await accountant.post(`/projects/${S.project}/receipts`).send({ invoiceId: S.inv1, amount: '1300', method: 'bank_transfer', receivedOn: today() });
    assert.deepEqual([over.status, over.body.error, over.body.balance], [409, 'exceeds_balance', '1280.50']);
    S.r1 = ok(await accountant.post(`/projects/${S.project}/receipts`).send({ invoiceId: S.inv1, amount: '1000', method: 'bank_transfer', reference: 'TRX-881', receivedOn: today() }), 201).id;
    const bounced = ok(await accountant.post(`/projects/${S.project}/receipts`).send({ invoiceId: S.inv1, amount: '280.50', method: 'cheque', reference: 'CHQ-12', receivedOn: today() }), 201).id;
    assert.equal(ok(await accountant.get(`/invoices/${S.inv1}`)).balance, '0.00');
    assert.equal((await accountant.post(`/receipts/${bounced}/void`).send({ reason: 'شيك مرتجع' })).status, 403);
    ok(await executive.post(`/receipts/${bounced}/void`).send({ reason: 'شيك مرتجع من البنك' }));
    assert.equal(ok(await accountant.get(`/invoices/${S.inv1}`)).balance, '280.50');
    const rc = ok(await pm.get(`/receipts/${S.r1}`));
    assert.match(rc.receipt.number, /^RCPT-/);
    ok(await accountant.post(`/projects/${S.project}/receipts`).send({ amount: '500', method: 'cash', receivedOn: today(), notes: 'دفعة مقدمة على الحساب' }), 201);
  });

  test('credit notes: drafted by the accountant, issued only with approval, within what is left', async () => {
    const cn = ok(await accountant.post(`/invoices/${S.inv2}/credit-note`).send({ reason: 'خصم لتأخر التركيب' }), 201).id;
    const d = ok(await accountant.get(`/invoices/${cn}`));
    assert.equal(d.lines.length, 2);
    // Credit 100 + VAT of the 15 % line only.
    ok(await accountant.delete(`/invoice-lines/${d.lines.find((l: any) => l.vat_rate === '0.00').id}`));
    ok(await accountant.patch(`/invoice-lines/${d.lines.find((l: any) => l.vat_rate === '15.00').id}`).send({ unitPrice: '100' }));
    assert.equal((await accountant.post(`/invoices/${cn}/issue`).send({})).status, 403, 'credit notes need finance.approve');
    const r = ok(await executive.post(`/invoices/${cn}/issue`).send({}));
    assert.match(r.number, /^CN-\d{4}-0001$/);
    const inv2 = ok(await accountant.get(`/invoices/${S.inv2}`));
    assert.equal(inv2.balance, '1165.50', '1280.50 − 115.00');
    assert.equal(inv2.credits[0].number, r.number);
    const ov = ok(await pm.get(`/projects/${S.project}/finance`));
    assert.deepEqual([ov.totals.credited, ov.totals.collected, ov.totals.on_account, ov.totals.balance], ['115.00', '1500.00', '500.00', '1446.00']);
  });

  test('a client with a VAT number gets a standard tax invoice', async () => {
    ok(await admin.patch(`/contacts/${S.client}`).send({ vatNumber: '312345678900003', companyName: 'شركة أبو خالد القابضة' }));
    const b = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'blank', title: 'أعمال إضافية' }), 201).id;
    ok(await accountant.post(`/invoices/${b}/lines`).send({ description: 'ستارة إضافية للمكتب', quantity: '1', unit: 'each', unitPrice: '800' }), 201);
    const r = ok(await accountant.post(`/invoices/${b}/issue`).send({}));
    assert.equal(r.invoice_type, 'standard');
    assert.equal(ok(await accountant.get(`/invoices/${b}`)).invoice.buyer.vat_number, '312345678900003');
    S.inv3 = b;
  });

  test('receivables with ageing', async () => {
    const r = ok(await accountant.get(`/receivables?asOf=${new Date(Date.now() + 50 * 86400_000).toISOString().slice(0, 10)}`));
    assert.deepEqual(r.items.map((i: any) => i.number).sort(), [ok(await accountant.get(`/invoices/${S.inv1}`)).invoice.number,
      ok(await accountant.get(`/invoices/${S.inv2}`)).invoice.number, ok(await accountant.get(`/invoices/${S.inv3}`)).invoice.number].sort());
    assert.equal(r.total, (280.5 + 1165.5 + 920).toFixed(2));
    assert.equal(r.items[0].bucket, 'd31_60', 'due in 15 days, looked at 50 days ahead → 35 days overdue');
    assert.deepEqual([r.aging.d1_30, r.aging.d31_60], ['280.50', (1165.5 + 920).toFixed(2)], 'the first invoice was drafted before the 15-day terms were set (30 days)');
    assert.equal((await designer.get('/receivables')).status, 403);
  });
});

describe('suppliers', () => {
  test('supplier invoice matched to a purchase order; variance needs a reason; four eyes', async () => {
    const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
    const item = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-9', nameAr: 'سكة', unit: 'm', salePrice: 45, costPrice: 25, supplierContactId: S.supplier }), 201).id;
    const wh = ok(await admin.post('/warehouses').send({ branchId: S.branch, code: 'MAIN', name: 'الرئيسي' }), 201).id;
    const po = ok(await admin.post('/purchase-orders').send({ supplierId: S.supplier, warehouseId: wh, projectId: S.project, lines: [{ itemId: item, quantity: 40, unitCost: '25' }] }), 201).id;
    ok(await admin.post(`/purchase-orders/${po}/submit`).send({}));
    ok(await executive.post(`/purchase-orders/${po}/approve`).send({}));
    ok(await admin.post(`/purchase-orders/${po}/send`).send({}));
    const line = ok(await admin.get(`/purchase-orders/${po}`)).lines[0].id;
    ok(await admin.post(`/purchase-orders/${po}/receive`).send({ lines: [{ lineId: line, quantity: 40 }] }));
    S.po = po;
    // The supplier bills 1050 for goods received worth 1000 (5 % over).
    const si = ok(await accountant.post('/supplier-invoices').send({ supplierId: S.supplier, supplierRef: 'F-2026-118', poId: po, invoiceDate: today(), subtotal: '1050', vat: '157.50' }), 201);
    assert.deepEqual([si.total, si.received_value, si.variance], ['1207.50', '1000.00', '50.00']);
    S.si = si.id;
    assert.equal((await accountant.post('/supplier-invoices').send({ supplierId: S.supplier, supplierRef: 'F-2026-118', invoiceDate: today(), subtotal: '1', vat: '0' })).status, 409, 'booked twice');
    assert.equal((await accountant.post(`/supplier-invoices/${S.si}/approve`).send({})).status, 403, 'accountant: finance V C E X');
    const noReason = await executive.post(`/supplier-invoices/${S.si}/approve`).send({});
    assert.deepEqual([noReason.status, noReason.body.error], [409, 'variance_needs_reason']);
    ok(await executive.post(`/supplier-invoices/${S.si}/approve`).send({ note: 'فرق سعر متفق عليه بعد ارتفاع الألمنيوم' }));
    const d = ok(await accountant.get(`/supplier-invoices/${S.si}`));
    assert.deepEqual([d.invoice.status, d.invoice.approved_by_name, d.available], ['approved', 'executive', '1207.50']);
  });

  test('supplier payments: requested, approved by another person, then paid', async () => {
    const over = await accountant.post(`/supplier-invoices/${S.si}/payments`).send({ amount: '1300', method: 'bank_transfer' });
    assert.deepEqual([over.status, over.body.error, over.body.available], [409, 'exceeds_supplier_balance', '1207.50']);
    const p = ok(await accountant.post(`/supplier-invoices/${S.si}/payments`).send({ amount: '1207.50', method: 'bank_transfer' }), 201);
    assert.equal(p.status, 'pending');
    assert.equal((await accountant.post(`/supplier-payments/${p.id}/approve`).send({})).status, 403, 'no approve right');
    assert.equal(ok(await executive.get('/dashboard/summary')).payments.pending, 1);
    ok(await executive.post(`/supplier-payments/${p.id}/approve`).send({}));
    assert.equal((await executive.post(`/supplier-payments/${p.id}/approve`).send({})).status, 409);
    ok(await accountant.post(`/supplier-payments/${p.id}/paid`).send({ reference: 'TRX-55102' }));
    const d = ok(await accountant.get(`/supplier-invoices/${S.si}`));
    assert.deepEqual([d.paid, d.payments[0].status, d.payments[0].reference], ['1207.50', 'paid', 'TRX-55102']);
    // Even the administrator, who may both request and approve, cannot approve their own request.
    const direct = ok(await accountant.post('/supplier-invoices').send({ supplierId: S.supplier, supplierRef: 'F-2026-200', projectId: S.project, invoiceDate: today(), subtotal: '300', vat: '45', notes: 'تركيب من مقاول باطن' }), 201).id;
    ok(await executive.post(`/supplier-invoices/${direct}/approve`).send({}));
    const own = ok(await admin.post(`/supplier-invoices/${direct}/payments`).send({ amount: '345', method: 'cash' }), 201).id;
    const self = await admin.post(`/supplier-payments/${own}/approve`).send({});
    assert.deepEqual([self.status, self.body.error], [403, 'same_user_cannot_approve']);
  });

  test('project profitability: revenue after credit notes, materials issued, direct supplier costs', async () => {
    const stock = ok(await admin.get('/stock')).items[0];
    ok(await admin.post('/stock/issue').send({ warehouseId: stock.warehouse_id, projectId: S.project, lines: [{ itemId: stock.item_id, quantity: '10' }] }));
    const p = ok(await pm.get(`/projects/${S.project}/finance`)).profit;
    assert.equal(p.revenue, (2240 + 800 - 100).toFixed(2), 'invoiced before VAT, less the credit note');
    assert.equal(p.materials, '250.00', '10 m at 25');
    assert.equal(p.direct_costs, '300.00', 'supplier invoice without a purchase order');
    assert.equal(p.gross_profit, (2940 - 550).toFixed(2));
    assert.equal(p.margin_pct, Math.round(((2940 - 550) / 2940) * 1000) / 10);
    assert.equal(p.quoted_cost, '1160.00');
  });

  test('isolation', async () => {
    assert.equal((await other.get(`/invoices/${S.inv1}`)).status, 404);
    assert.equal(ok(await other.get('/receivables')).items.length, 0);
    assert.equal(ok(await other.get('/supplier-invoices')).length, 0);
    assert.equal((await other.post(`/projects/${S.project}/receipts`).send({ amount: '1', method: 'cash', receivedOn: today() })).status, 404);
  });

  test('milestones on an odd amount: the last one takes the remainder, so nothing is over-billed by a halala', async () => {
    const p = ok(await admin.post('/projects').send({ name: 'رواق صغير', projectTypeId: S.type, branchId: S.branch, clientContactId: S.client }), 201).id;
    const q = ok(await admin.post(`/projects/${p}/quotations`).send({ title: 'ستارة واحدة' }), 201).id;
    const v = ok(await admin.get(`/quotations/${q}`)).version.id;
    ok(await admin.post(`/quotation-versions/${v}/lines`).send({ kind: 'material', description: 'ستارة', quantity: '1', unit: 'each', unitPrice: '100.01', unitCost: '50' }), 201);
    for (const a of ['submit', 'approve', 'send', 'accept']) ok(await admin.post(`/quotation-versions/${v}/${a}`).send({}));
    const subs: string[] = [];
    for (const pct of [50, 50]) {
      const id = ok(await accountant.post(`/projects/${p}/invoices`).send({ mode: 'quotation', quotationVersionId: v, pct }), 201).id;
      ok(await accountant.post(`/invoices/${id}/issue`).send({}));
      subs.push(ok(await accountant.get(`/invoices/${id}`)).invoice.subtotal);
    }
    assert.deepEqual(subs, ['50.01', '50.00'], 'first rounded, last takes the exact remainder: 100.01 in total');
  });
});
