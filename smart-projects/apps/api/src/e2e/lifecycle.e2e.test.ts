// Phase 14: the full life of one curtain project, end to end over HTTP, through every module, by the people who do
// each step: inquiry → measurements → quotation accepted by the client in the portal → deposit invoice and receipt →
// purchase orders received → work order and materials → installation with checklist → signed handover and warranty →
// final invoice paid → supplier invoice and four-eyes payment → maintenance from the portal, rated → reports,
// advisory council, webhooks → project closed. At the end, the books and the stock must reconcile exactly.
import { after, before, test } from 'node:test';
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
async function login(email: string, password = PW) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
type C = ReturnType<typeof client>;
let admin: C, pm: C, surveyor: C, estimator: C, buyer: C, exec: C, keeper: C, tech: C, accountant: C, customer: C;
const S: Record<string, any> = {};
const day = (o: number) => new Date(Date.now() + 3 * 3600_000 + o * 86400_000).toISOString().slice(0, 10);
const riyadh = (d: string, t: string) => `${d}T${t}:00+03:00`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 1)]);
const money = (v: unknown) => Math.round(Number(v) * 100);

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', ['LIFE', 'admin@life.p14.test', 'مدير النظام']);
  await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', ['admin@life.p14.test', await hashPassword(PW)]);
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@life.p14.test');
  S.tenant = (await owner.query("SELECT tenant_id FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE u.email = 'admin@life.p14.test'")).rows[0].tenant_id;
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [S.tenant]);
});
after(async () => { await app.close(); await owner.end(); });

test('0. the organisation is set up: company, invoicing, people, catalogue, warehouse, teams', async () => {
  const company = ok(await admin.get('/companies'))[0].id;
  ok(await admin.patch(`/companies/${company}`).send({ vatNumber: '310123456700003', nameEn: 'Lifecycle Curtains Est.' }));
  ok(await admin.put('/finance-settings').send({ sellerAddress: 'الرياض، حي الملقا، طريق أنس بن مالك', crNumber: '1010999999', paymentTermsDays: 7 }));
  S.type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  S.branch = ok(await admin.get('/branches'))[0].id;
  const roles = Object.fromEntries(ok(await admin.get('/roles')).map((r: any) => [r.key, r.id]));
  const people: [string, string][] = [['pm', 'project_manager'], ['surveyor', 'surveyor'], ['estimator', 'estimator'], ['buyer', 'procurement_officer'],
    ['exec', 'executive'], ['keeper', 'storekeeper'], ['tech', 'technician'], ['accountant', 'accountant']];
  for (const [u, role] of people) ok(await admin.post('/users').send({ email: `${u}@life.p14.test`, fullName: u, initialPassword: PW, role: { roleId: roles[role], scopeType: 'tenant' } }), 201);
  [pm, surveyor, estimator, buyer, exec, keeper, tech, accountant] = await Promise.all(people.map(([u]) => login(`${u}@life.p14.test`)));
  S.supplier = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع الأقمشة الوطني', vatNumber: '300999888700003' }), 201).id;
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.fabric = ok(await admin.post('/items').send({ categoryId: cat.curtain_fabric, sku: 'VEL-L1', nameAr: 'مخمل إيطالي', unit: 'm', salePrice: 120, costPrice: 60,
    fabricWidthMm: 2800, supplierContactId: S.supplier }), 201).id;
  S.track = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-L1', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 50, costPrice: 25, supplierContactId: S.supplier }), 201).id;
  S.wh = ok(await admin.post('/warehouses').send({ branchId: S.branch, code: 'MAIN', name: 'المستودع الرئيسي' }), 201).id;
  const members = ok(await admin.get('/lookup/members'));
  const techM = members.find((m: any) => m.full_name === 'tech');
  S.team = ok(await admin.post('/teams').send({ name: 'فريق التركيب', memberIds: [techM.membership_id ?? techM.id] }), 201).id;
  S.workshop = ok(await admin.post('/teams').send({ name: 'ورشة الخياطة', kind: 'workshop', memberIds: [techM.membership_id ?? techM.id] }), 201).id;
  S.events0 = (await owner.query('SELECT count(*)::int n FROM sp.integration_events')).rows[0].n;
});

test('1. inquiry: a client and a project', async () => {
  S.client = ok(await pm.post('/contacts').send({ kind: 'customer', name: 'د. فهد الشهري', phone: '+966500123456', email: 'fahad@client.p14.test' }), 201).id;
  const p = ok(await pm.post('/projects').send({ name: 'فيلا الشهري — حي الملقا', projectTypeId: S.type, branchId: S.branch, clientContactId: S.client,
    siteAddress: 'الرياض، حي الملقا', siteCity: 'الرياض', dueDate: day(30) }), 201);
  S.project = p.id; S.code = p.code;
  assert.match(S.code, /^P-\d{4}-\d{4}$/);
});

test('2. site survey: measurements by the surveyor, approved by the project manager', async () => {
  const site = ok(await surveyor.post(`/projects/${S.project}/sites`).send({ name: 'الفيلا' }), 201).id;
  const floor = ok(await surveyor.post(`/sites/${site}/floors`).send({ name: 'الأرضي', level: 0 }), 201).id;
  const room = ok(await surveyor.post(`/floors/${floor}/rooms`).send({ name: 'المجلس' }), 201).id;
  ok(await surveyor.post(`/rooms/${room}/openings`).send({ label: 'النافذة الرئيسية', product: 'curtain', widthMm: 3200, heightMm: 2000, mount: 'wall', lengthType: 'floor',
    trackHeightMm: 2750, fabricItemId: S.fabric, trackItemId: S.track }), 201);
  ok(await surveyor.post(`/rooms/${room}/openings`).send({ label: 'النافذة الجانبية', product: 'curtain', widthMm: 1600, heightMm: 2000, mount: 'wall', lengthType: 'floor',
    trackHeightMm: 2750, fabricItemId: S.fabric, trackItemId: S.track }), 201);
  ok(await surveyor.post(`/projects/${S.project}/measurements/submit`).send({}));
  ok(await pm.post(`/projects/${S.project}/measurements/approve`).send({}));
});

test('3. quotation from the approved measurements; approved internally; accepted by the client in the portal', async () => {
  const q = ok(await estimator.post(`/projects/${S.project}/quotations/from-measurements`).send({ title: 'ستائر فيلا الشهري' }), 201).id;
  const d = ok(await estimator.get(`/quotations/${q}`));
  S.qv = d.version.id; S.qnumber = d.quotation.number;
  assert.ok(d.lines.length >= 2, 'fabric and track lines from the measurements');
  ok(await estimator.post(`/quotation-versions/${S.qv}/submit`).send({}));
  ok(await admin.post(`/quotation-versions/${S.qv}/approve`).send({}));
  ok(await admin.post(`/quotation-versions/${S.qv}/send`).send({}));
  ok(await admin.post(`/contacts/${S.client}/portal-access`).send({ email: 'fahad@client.p14.test', fullName: 'د. فهد الشهري', initialPassword: PW }), 201);
  customer = await login('fahad@client.p14.test');
  const mine = ok(await customer.get('/portal/projects'));
  assert.deepEqual(mine.map((p: any) => p.id), [S.project]);
  ok(await customer.post(`/portal/quotation-versions/${S.qv}/accept`).send({ note: 'موافق، نرجو البدء' }));
  S.quote = ok(await admin.get(`/quotations/${q}`)).version;
  assert.equal(S.quote.status, 'accepted');
});

test('4. deposit: 50 % tax invoice with its QR, paid in full', async () => {
  const inv = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 50 }), 201).id;
  ok(await accountant.post(`/invoices/${inv}/issue`).send({}));
  const d = ok(await accountant.get(`/invoices/${inv}`)).invoice;
  assert.match(d.number, /^INV-\d{4}-0001$/);
  assert.ok(d.qr_tlv && d.qr_tlv.length > 40);
  assert.equal(money(d.total), Math.round(money(S.quote.total) / 2), 'half of the accepted total');
  ok(await accountant.post(`/projects/${S.project}/receipts`).send({ invoiceId: inv, amount: d.total, method: 'bank_transfer', reference: 'DEP-1', receivedOn: day(0) }), 201);
  S.inv1 = d;
});

test('5. purchasing: orders generated from the project needs, approved by another person, received in full', async () => {
  const g = ok(await buyer.post(`/projects/${S.project}/procurement/generate`).send({ warehouseId: S.wh }));
  assert.equal(g.created.length, 1, 'one order for the one supplier');
  const po = g.created[0].id;
  ok(await buyer.post(`/purchase-orders/${po}/submit`).send({}));
  assert.equal((await buyer.post(`/purchase-orders/${po}/approve`).send({})).status, 403, 'the buyer cannot approve');
  ok(await exec.post(`/purchase-orders/${po}/approve`).send({}));
  ok(await buyer.post(`/purchase-orders/${po}/send`).send({}));
  const lines = ok(await keeper.get(`/purchase-orders/${po}`)).lines;
  ok(await keeper.post(`/purchase-orders/${po}/receive`).send({ note: 'وصلت الشحنة كاملة', lines: lines.map((l: any) => ({ lineId: l.id, quantity: l.quantity })) }));
  const after = ok(await keeper.get(`/purchase-orders/${po}`));
  assert.equal(after.po.status, 'received');
  S.po = after.po; S.poLines = after.lines;
});

test('6. production: work order released, materials issued from stock, lines completed', async () => {
  const w = ok(await pm.post(`/projects/${S.project}/work-orders`).send({ teamId: S.workshop, dueDate: day(5) }), 201).id;
  S.wo = w;
  ok(await tech.post(`/work-orders/${w}/release`).send({}));
  const d = ok(await keeper.get(`/work-orders/${w}`));
  ok(await keeper.post(`/work-orders/${w}/issue`).send({ warehouseId: S.wh, lines: d.materials.map((m: any) => ({ itemId: m.itemId, quantity: String(m.quantity) })) }));
  for (const l of d.lines) ok(await tech.patch(`/work-order-lines/${l.id}`).send({ status: 'done' }));
  assert.equal(ok(await pm.get(`/work-orders/${w}`)).workOrder.status, 'completed');
  S.issued = d.materials;
});

test('7. installation: booked, started, checklist, completed; handover signed by the client; warranty begins', async () => {
  const job = ok(await pm.post(`/projects/${S.project}/installation-jobs`).send({ teamId: S.team, startsAt: riyadh(day(1), '09:00'), endsAt: riyadh(day(1), '13:00'), workOrderId: S.wo }), 201).id;
  ok(await tech.post(`/installation-jobs/${job}/start`).send({}));
  const j = ok(await tech.get(`/installation-jobs/${job}`));
  for (const k of j.checklist.filter((x: any) => x.required)) ok(await tech.patch(`/installation-checklist/${k.id}`).send({ done: true }));
  ok(await tech.post(`/installation-jobs/${job}/complete`).send({ note: 'تم التركيب والتجربة' }));
  const h = ok(await tech.post(`/projects/${S.project}/handovers`).send({ jobId: job }), 201).id;
  ok(await tech.post(`/handovers/${h}/sign`).send({ clientName: 'د. فهد الشهري', clientMobile: '+966500123456', remarks: 'استلام ممتاز', signature: `data:image/png;base64,${PNG.toString('base64')}` }));
  const svc = ok(await pm.get(`/projects/${S.project}/service`));
  assert.ok(svc.warranty && svc.warranty.active, 'warranty started at the signed handover');
  assert.equal(svc.warranty.starts_on, day(0));
});

test('8. final invoice for the balance, paid; nothing is owed', async () => {
  const inv = ok(await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 50 }), 201).id;
  ok(await accountant.post(`/invoices/${inv}/issue`).send({}));
  const d = ok(await accountant.get(`/invoices/${inv}`)).invoice;
  assert.match(d.number, /^INV-\d{4}-0002$/, 'gapless numbering');
  assert.equal(money(S.inv1.subtotal) + money(d.subtotal), money(S.quote.taxable), 'the amounts before VAT add up to the quotation, to the halala');
  // each tax invoice computes VAT on its own amount: at most 0.01 per invoice from the quotation's VAT
  assert.ok(Math.abs(money(S.inv1.vat) + money(d.vat) - money(S.quote.vat)) <= 2, 'VAT within one halala per invoice');
  assert.equal((await accountant.post(`/projects/${S.project}/invoices`).send({ mode: 'quotation', quotationVersionId: S.qv, pct: 1 })).status >= 400, true, 'no more than 100 %');
  ok(await accountant.post(`/projects/${S.project}/receipts`).send({ invoiceId: inv, amount: d.total, method: 'bank_transfer', reference: 'FIN-1', receivedOn: day(0) }), 201);
  const f = ok(await accountant.get(`/projects/${S.project}/finance`));
  assert.equal(f.totals.balance, '0.00');
  assert.equal(money(f.totals.collected), money(S.inv1.total) + money(d.total), 'collected = invoiced');
  S.inv2 = d;
});

test('9. the supplier\'s invoice matched to what was received, paid with four eyes', async () => {
  const si = ok(await accountant.post('/supplier-invoices').send({ supplierId: S.supplier, supplierRef: 'NF-2026-771', poId: S.po.id, invoiceDate: day(0), subtotal: S.po.subtotal, vat: S.po.vat }), 201);
  assert.equal(si.variance, '0.00', 'invoice equals the value received');
  ok(await exec.post(`/supplier-invoices/${si.id}/approve`).send({}));
  const p = ok(await accountant.post(`/supplier-invoices/${si.id}/payments`).send({ amount: si.total, method: 'bank_transfer' }), 201);
  assert.equal((await accountant.post(`/supplier-payments/${p.id}/approve`).send({})).status, 403);
  ok(await exec.post(`/supplier-payments/${p.id}/approve`).send({}));
  ok(await accountant.post(`/supplier-payments/${p.id}/paid`).send({ reference: 'SUP-PAY-1' }));
  assert.equal(ok(await accountant.get(`/supplier-invoices/${si.id}`)).paid, si.total);
});

test('10. after-sales: the client reports a fault in the portal; resolved under warranty; rated', async () => {
  const mr = ok(await customer.post(`/portal/projects/${S.project}/maintenance`).send({ title: 'الستارة لا تنزلق بسهولة', category: 'track', priority: 'normal' }), 201);
  const d = ok(await pm.get(`/maintenance/${mr.id}`));
  assert.equal(d.request.under_warranty, true);
  ok(await pm.post(`/maintenance/${mr.id}/resolve`).send({ resolution: 'تشحيم السكة وضبط البكرات' }));
  ok(await customer.post(`/portal/maintenance/${mr.id}/rate`).send({ rating: 5, comment: 'خدمة ممتازة' }));
});

test('11. the books and the stock reconcile', async () => {
  // Stock: everything received was issued to the project; nothing is left and nothing is negative.
  const levels = (await owner.query('SELECT item_id, quantity FROM sp.stock_levels WHERE warehouse_id = $1', [S.wh])).rows;
  const received = Object.fromEntries(S.poLines.map((l: any) => [l.item_id, Number(l.quantity)]));
  for (const m of S.issued) {
    const left = Number(levels.find((l: any) => l.item_id === m.itemId)?.quantity ?? 0);
    assert.equal(left, (received[m.itemId] ?? 0) - Number(m.quantity), `stock of ${m.sku}`);
    assert.ok(left >= 0);
  }
  // Ledger: the sum of movements equals the level, per item.
  const ledger = (await owner.query('SELECT item_id, sum(quantity)::numeric q FROM sp.stock_movements WHERE warehouse_id = $1 GROUP BY 1', [S.wh])).rows;
  for (const l of levels) assert.equal(Number(ledger.find((x: any) => x.item_id === l.item_id).q), Number(l.quantity));
  // Reports agree with the records.
  const prof = ok(await admin.get(`/reports/profitability?projectId=${S.project}`)).rows[0];
  assert.equal(money(prof.revenue), money(S.inv1.subtotal) + money(S.inv2.subtotal));
  const issuedValue = (await owner.query('SELECT -sum(quantity * unit_cost) v FROM sp.stock_movements WHERE project_id = $1', [S.project])).rows[0].v;
  assert.equal(money(prof.materials), money(issuedValue));
  assert.equal(money(prof.profit), money(prof.revenue) - money(prof.materials) - money(prof.direct));
  const vat = ok(await admin.get('/reports/vat_summary')).totals;
  assert.equal(money(vat.output_vat), money(S.inv1.vat) + money(S.inv2.vat));
  assert.equal(money(vat.input_vat), money(S.po.vat));
  const cust = ok(await admin.get('/reports/customers')).rows.find((r: any) => r.customer === 'د. فهد الشهري');
  assert.deepEqual([money(cust.balance), cust.rating], [0, '5.0']);
});

test('12. the advisory council finds nothing critical on a healthy project; events were recorded for integrations', async () => {
  const run = ok(await pm.post('/ai/runs').send({ projectId: S.project }), 201);
  assert.deepEqual(run.skipped.filter((s: any) => s.reason.startsWith('error')), []);
  const critical = ok(await pm.get(`/ai/findings?projectId=${S.project}&severity=critical`));
  assert.deepEqual(critical.map((f: any) => f.rule), [], 'no critical finding');
  const events = (await owner.query('SELECT event FROM sp.integration_events WHERE (payload->>\'project_id\' = $1::text OR entity_id = $1::uuid) ORDER BY id', [S.project])).rows.map((r) => r.event);
  for (const e of ['quotation.accepted', 'invoice.issued', 'payment.received', 'handover.signed', 'maintenance.created']) assert.ok(events.includes(e), e);
});

test('13. the project is closed; it stays readable and its history is complete', async () => {
  ok(await admin.post(`/projects/${S.project}/status`).send({ status: 'closed', note: 'اكتمل المشروع وسُلّم' }));
  const p = ok(await pm.get(`/projects/${S.project}`));
  assert.equal(p.status, 'closed');
  const audit = (await owner.query(`SELECT DISTINCT entity FROM sp.audit_log WHERE tenant_id = $1`, [S.tenant])).rows.map((r) => r.entity);
  for (const e of ['projects', 'quotation_versions', 'invoices', 'receipts', 'purchase_orders', 'handovers', 'maintenance_requests']) assert.ok(audit.includes(e), `audited: ${e}`);
  assert.equal(ok(await customer.get('/portal/projects'))[0].status, 'closed', 'the client still sees the project');
});
