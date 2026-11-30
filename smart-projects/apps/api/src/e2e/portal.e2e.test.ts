// Phase 10 end-to-end tests over HTTP: portal access, strict isolation between clients and between suppliers,
// client decisions (measurements, quotation), messages, warranty from the signed handover, maintenance with photos and
// rating, shared project documents, requests for quotation with private quotes and award, PO acknowledgement,
// supplier invoices from the portal.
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
let admin: C, exec: C, clientA: C, clientB: C, sup1: C, sup2: C;
const S: Record<string, any> = {};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 3)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 1)]);
const day = (o: number) => new Date(Date.now() + 3 * 3600_000 + o * 86400_000).toISOString().slice(0, 10);

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', ['P10', 'admin@portal.p10.test', 'مدير']);
  await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', ['admin@portal.p10.test', await hashPassword(PW)]);
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@portal.p10.test');
  const roles = ok(await admin.get('/roles'));
  ok(await admin.post('/users').send({ email: 'exec@portal.p10.test', fullName: 'exec', initialPassword: PW, role: { roleId: roles.find((r: any) => r.key === 'executive').id, scopeType: 'tenant' } }), 201);
  exec = await login('exec@portal.p10.test');
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  S.branch = branch;
  S.cA = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'العميل أ' }), 201).id;
  S.cB = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'العميل ب' }), 201).id;
  S.s1 = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'المورد الأول' }), 201).id;
  S.s2 = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'المورد الثاني' }), 201).id;
  S.pA = ok(await admin.post('/projects').send({ name: 'مشروع أ', projectTypeId: type, branchId: branch, clientContactId: S.cA }), 201).id;
  S.pB = ok(await admin.post('/projects').send({ name: 'مشروع ب', projectTypeId: type, branchId: branch, clientContactId: S.cB }), 201).id;
  const site = ok(await admin.post(`/projects/${S.pA}/sites`).send({ name: 'الفيلا' }), 201).id;
  const floor = ok(await admin.post(`/sites/${site}/floors`).send({ name: 'الأرضي', level: 0 }), 201).id;
  const room = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'المجلس' }), 201).id;
  ok(await admin.post(`/rooms/${room}/openings`).send({ label: 'النافذة', product: 'curtain', widthMm: 2000, heightMm: 1500, mount: 'wall', lengthType: 'floor', trackHeightMm: 2700 }), 201);
  ok(await admin.post(`/projects/${S.pA}/measurements/submit`).send({}));
  ok(await admin.post(`/projects/${S.pA}/measurements/approve`).send({}));
  const q = ok(await admin.post(`/projects/${S.pA}/quotations`).send({ title: 'عرض الستائر' }), 201).id;
  S.qv = ok(await admin.get(`/quotations/${q}`)).version.id;
  ok(await admin.post(`/quotation-versions/${S.qv}/lines`).send({ kind: 'material', description: 'قماش', quantity: '10', unit: 'm', unitPrice: '100', unitCost: '50' }), 201);
  for (const a of ['submit', 'approve', 'send']) ok(await admin.post(`/quotation-versions/${S.qv}/${a}`).send({}));
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.track = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-10', nameAr: 'سكة', unit: 'm', salePrice: 45, costPrice: 25 }), 201).id;
  S.motor = ok(await admin.post('/items').send({ categoryId: cat.motor, sku: 'MOT-10', nameAr: 'محرك', unit: 'each', salePrice: 650, costPrice: 400 }), 201).id;
  S.wh = ok(await admin.post('/warehouses').send({ branchId: branch, code: 'MAIN', name: 'الرئيسي' }), 201).id;
});
after(async () => { await app.close(); await owner.end(); });

describe('portal access', () => {
  test('only customers and suppliers get portal logins', async () => {
    const eng = ok(await admin.post('/contacts').send({ kind: 'engineer', name: 'مهندس' }), 201).id;
    assert.equal((await admin.post(`/contacts/${eng}/portal-access`).send({ email: 'eng@portal.p10.test', fullName: 'مهندس' })).status, 409);
    for (const [contact, email, fullName] of [[S.cA, 'a@client.p10.test', 'عميل أ'], [S.cB, 'b@client.p10.test', 'عميل ب'], [S.s1, 's1@supplier.p10.test', 'مورد 1'], [S.s2, 's2@supplier.p10.test', 'مورد 2']]) {
      ok(await admin.post(`/contacts/${contact}/portal-access`).send({ email, fullName, initialPassword: PW }), 201);
    }
    assert.equal(ok(await admin.get(`/contacts/${S.cA}/portal-access`)).length, 1);
    clientA = await login('a@client.p10.test'); clientB = await login('b@client.p10.test');
    sup1 = await login('s1@supplier.p10.test'); sup2 = await login('s2@supplier.p10.test');
  });

  test('portal users reach no staff endpoint, and staff do not use the portal', async () => {
    for (const url of ['/projects', `/projects/${S.pA}`, '/quotations', '/invoices/' + S.qv, '/contacts', '/stock', '/dashboard/summary', '/purchase-orders']) {
      const r = await clientA.get(url);
      assert.equal(r.status, 403, url);
      assert.equal(r.body.error, 'staff_only');
    }
    assert.equal((await sup1.get('/portal/projects')).status, 403, 'suppliers have no client pages');
    assert.equal((await clientA.get('/portal/supplier')).status, 403);
    assert.equal((await admin.get('/portal/projects')).status, 403);
    assert.equal(ok(await clientA.get('/portal/me')).contact.name, 'العميل أ');
  });
});

describe('customer portal', () => {
  test('each client sees only their own projects', async () => {
    assert.deepEqual(ok(await clientA.get('/portal/projects')).map((p: any) => p.id), [S.pA]);
    assert.deepEqual(ok(await clientB.get('/portal/projects')).map((p: any) => p.id), [S.pB]);
    assert.equal((await clientB.get(`/portal/projects/${S.pA}`)).status, 404);
    assert.equal((await clientB.get(`/portal/quotation-versions/${S.qv}`)).status, 404);
    assert.equal((await clientB.post(`/portal/quotation-versions/${S.qv}/accept`).send({})).status, 404);
    const d = ok(await clientA.get(`/portal/projects/${S.pA}`));
    assert.equal(d.measurements.openings.length, 1);
    assert.equal(d.quotations[0].status, 'sent');
    assert.ok(!JSON.stringify(d).includes('"cost"'), 'no cost fields reach the client');
    const qv = ok(await clientA.get(`/portal/quotation-versions/${S.qv}`));
    assert.ok(!('cost' in qv.version) && !('margin_pct' in qv.version));
  });

  test('the client approves the measurements and accepts the quotation', async () => {
    assert.equal((await clientA.post(`/portal/projects/${S.pA}/measurements/decision`).send({ decision: 'rejected' })).status, 400, 'a reason is needed');
    ok(await clientA.post(`/portal/projects/${S.pA}/measurements/decision`).send({ decision: 'approved' }));
    assert.equal((await clientA.post(`/portal/quotation-versions/${S.qv}/reject`).send({})).status, 400);
    ok(await clientA.post(`/portal/quotation-versions/${S.qv}/accept`).send({ note: 'موافق' }));
    assert.equal((await clientA.post(`/portal/quotation-versions/${S.qv}/accept`).send({})).status, 409);
    const p = ok(await admin.get(`/projects/${S.pA}`));
    assert.deepEqual([p.budget, p.stage_key], ['1150.00', 'client_approval']);
    assert.match(p.history[0].note, /من العميل عبر البوابة/);
    const d = ok(await clientA.get(`/portal/projects/${S.pA}`));
    assert.deepEqual(d.approvals.map((a: any) => [a.subject, a.decision]).sort(), [['measurements', 'approved'], ['quotation', 'approved']]);
  });

  test('messages both ways, with unread counts', async () => {
    ok(await clientA.post('/portal/messages').send({ body: 'متى موعد التركيب؟', projectId: S.pA }), 201);
    assert.equal((await clientA.post('/portal/messages').send({ body: 'x', projectId: S.pB })).status, 404, 'not their project');
    assert.equal(ok(await admin.get('/dashboard/summary')).messages.unread, 1);
    const threads = ok(await admin.get('/messages'));
    assert.deepEqual([threads[0].name, threads[0].unread], ['العميل أ', 1]);
    ok(await admin.get(`/contacts/${S.cA}/messages`));
    ok(await admin.post(`/contacts/${S.cA}/messages`).send({ body: 'الأحد القادم إن شاء الله', projectId: S.pA }), 201);
    assert.equal(ok(await clientA.get('/portal/me')).unread, 1);
    const mine = ok(await clientA.get('/portal/messages'));
    assert.deepEqual(mine.map((m: any) => m.direction), ['from_contact', 'to_contact']);
    assert.equal(ok(await clientA.get('/portal/me')).unread, 0);
    assert.equal(ok(await clientB.get('/portal/messages')).length, 0);
  });

  test('shared documents: only files marked for the client, only to that client', async () => {
    S.fileShared = ok(await admin.post(`/projects/${S.pA}/files?title=${encodeURIComponent('العقد الموقّع')}&category=contract&visibleToPortal=true&filename=contract.pdf`)
      .set('content-type', 'application/pdf').send(PDF), 201).id;
    S.fileHidden = ok(await admin.post(`/projects/${S.pA}/files?title=internal&filename=cost.pdf`).set('content-type', 'application/pdf').send(PDF), 201).id;
    assert.equal((await admin.post(`/projects/${S.pA}/files?filename=x.pdf`).set('content-type', 'application/pdf').send(Buffer.from('not a pdf'))).status, 400);
    const d = ok(await clientA.get(`/portal/projects/${S.pA}`));
    assert.deepEqual(d.files.map((f: any) => f.title), ['العقد الموقّع']);
    const got = await clientA.get(`/portal/files/${S.fileShared}`).buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (x: Buffer) => b.push(x)); res.on('end', () => cb(null, Buffer.concat(b))); });
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'application/pdf');
    assert.equal((await clientA.get(`/portal/files/${S.fileHidden}`)).status, 404);
    assert.equal((await clientB.get(`/portal/files/${S.fileShared}`)).status, 404);
    // A new version keeps the document together.
    const v2 = ok(await admin.post(`/projects/${S.pA}/files?replaces=${S.fileShared}&title=${encodeURIComponent('العقد الموقّع')}&visibleToPortal=true`).set('content-type', 'application/pdf').send(PDF), 201);
    assert.equal(v2.version, 2);
    const all = ok(await admin.get(`/projects/${S.pA}/files`));
    assert.equal(all.filter((f: any) => f.document_key === v2.document_key).length, 2);
    // The client sees the document once, at its latest version.
    const shared = ok(await clientA.get(`/portal/projects/${S.pA}`)).files;
    assert.deepEqual(shared.map((f: any) => [f.id, f.version]), [[v2.id, 2]]);
  });
});

describe('warranty and maintenance', () => {
  test('signing the handover starts the warranty', async () => {
    const h = ok(await admin.post(`/projects/${S.pA}/handovers`).send({}), 201).id;
    ok(await admin.post(`/handovers/${h}/sign`).send({ clientName: 'العميل أ', signature: `data:image/png;base64,${PNG.toString('base64')}` }));
    const w = ok(await clientA.get(`/portal/projects/${S.pA}`)).warranty;
    assert.equal(w.starts_on, day(0));
    assert.equal(w.active, true);
    assert.equal(Number(w.ends_on.slice(0, 4)) - Number(w.starts_on.slice(0, 4)), 2, '24 months');
  });

  test('a request from the portal, under warranty, with a photo; visit, resolution, one rating', async () => {
    const r = ok(await clientA.post(`/portal/projects/${S.pA}/maintenance`).send({ title: 'المحرك لا يستجيب', category: 'motor', priority: 'urgent' }), 201);
    assert.equal(r.under_warranty, true);
    S.mr = r.id;
    ok(await clientA.post(`/portal/maintenance/${S.mr}/photos?filename=motor.jpg`).set('content-type', 'image/jpeg').send(JPEG), 201);
    assert.equal((await clientA.post(`/portal/maintenance/${S.mr}/photos`).set('content-type', 'application/pdf').send(PDF)).status, 400);
    assert.equal((await clientB.post(`/portal/maintenance/${S.mr}/photos`).set('content-type', 'image/jpeg').send(JPEG)).status, 404);
    assert.equal(ok(await admin.get('/dashboard/summary')).service.urgent, 1);
    const team = ok(await admin.post('/teams').send({ name: 'فريق الصيانة' }), 201).id;
    const job = ok(await admin.post(`/maintenance/${S.mr}/schedule`).send({ teamId: team, startsAt: `${day(1)}T09:00:00+03:00`, endsAt: `${day(1)}T11:00:00+03:00` }));
    const j = ok(await admin.get(`/installation-jobs/${job.id}`));
    assert.equal(j.checklist[0].label, 'معاينة العطل وتوثيقه بالصور', 'maintenance checklist');
    assert.equal((await admin.post(`/maintenance/${S.mr}/invoice`).send({})).status, 409, 'under warranty: no invoice');
    assert.equal((await clientA.post(`/portal/maintenance/${S.mr}/rate`).send({ rating: 5 })).status, 409, 'not resolved yet');
    ok(await admin.post(`/maintenance/${S.mr}/resolve`).send({ resolution: 'استبدال المحرك ضمن الضمان', itemId: S.motor }));
    ok(await clientA.post(`/portal/maintenance/${S.mr}/rate`).send({ rating: 5, comment: 'خدمة سريعة' }));
    assert.equal((await clientA.post(`/portal/maintenance/${S.mr}/rate`).send({ rating: 1 })).status, 409);
    const st = ok(await admin.get('/maintenance/stats'));
    assert.deepEqual([st.totals.total, Number(st.totals.avg_rating), st.byItem[0].sku], [1, 5, 'MOT-10']);
    const d = ok(await admin.get(`/maintenance/${S.mr}`));
    assert.equal(d.files.length, 1);
  });

  test('out of warranty: a draft service invoice', async () => {
    const r = ok(await clientB.post(`/portal/projects/${S.pB}/maintenance`).send({ title: 'تنظيف الستائر' }), 201);
    assert.equal(r.under_warranty, false);
    const inv = ok(await admin.post(`/maintenance/${r.id}/invoice`).send({}));
    assert.equal(ok(await admin.get(`/invoices/${inv.id}`)).invoice.status, 'draft');
    assert.deepEqual(ok(await admin.post(`/maintenance/${r.id}/invoice`).send({})), inv, 'one invoice per request');
  });
});

describe('supplier portal', () => {
  test('requests for quotation: invited suppliers quote privately; the award makes a draft PO', async () => {
    S.rfq = ok(await admin.post('/rfqs').send({ title: 'سكك ومحركات', dueDate: day(5), lines: [{ itemId: S.track, quantity: 40 }, { itemId: S.motor, quantity: 2 }],
      supplierIds: [S.s1, S.s2] }), 201).id;
    assert.equal((await sup1.get(`/portal/rfqs/${S.rfq}`)).status, 404, 'not visible before it is sent');
    ok(await admin.post(`/rfqs/${S.rfq}/send`).send({}));
    const r1 = ok(await sup1.get(`/portal/rfqs/${S.rfq}`));
    assert.equal(r1.lines.length, 2);
    ok(await sup1.post(`/portal/rfqs/${S.rfq}/quote`).send({ lines: r1.lines.map((l: any, i: number) => ({ lineId: l.id, unitPrice: i === 0 ? '23.50' : '380', leadTimeDays: 7 })) }));
    ok(await sup2.post(`/portal/rfqs/${S.rfq}/quote`).send({ lines: [{ lineId: r1.lines[0].id, unitPrice: '22' }] }));
    const r2 = ok(await sup2.get(`/portal/rfqs/${S.rfq}`));
    assert.equal(r2.quotes.length, 1, 'a supplier sees only their own prices');
    assert.ok(!JSON.stringify(r2).includes('23.50'));
    const cmp = ok(await admin.get(`/rfqs/${S.rfq}`));
    assert.deepEqual(cmp.totals.map((x: any) => [x.contact_id === S.s1 ? 's1' : 's2', x.total, x.complete]).sort(), [['s1', '1700.00', true], ['s2', '880.00', false]]);
    assert.equal(cmp.best[r1.lines[0].id], S.s2, 'cheapest track');
    assert.equal((await admin.post(`/rfqs/${S.rfq}/award`).send({ contactId: S.s2, warehouseId: S.wh })).status, 409, 'incomplete quote');
    const po = ok(await admin.post(`/rfqs/${S.rfq}/award`).send({ contactId: S.s1, warehouseId: S.wh }));
    const d = ok(await admin.get(`/purchase-orders/${po.id}`));
    assert.deepEqual([d.po.status, d.lines.map((l: any) => l.unit_cost)], ['draft', ['23.50', '380.00']]);
    assert.equal((await sup2.post(`/portal/rfqs/${S.rfq}/quote`).send({ lines: [{ lineId: r1.lines[0].id, unitPrice: '1' }] })).status, 409, 'closed');
    S.po = po.id;
  });

  test('purchase orders: only the supplier\'s own, only once sent; acknowledgement', async () => {
    assert.equal((await sup1.get(`/portal/purchase-orders/${S.po}`)).status, 404, 'draft orders are not shown');
    ok(await admin.post(`/purchase-orders/${S.po}/submit`).send({}));
    ok(await exec.post(`/purchase-orders/${S.po}/approve`).send({}));
    ok(await admin.post(`/purchase-orders/${S.po}/send`).send({}));
    const p = ok(await sup1.get(`/portal/purchase-orders/${S.po}`));
    assert.equal(p.lines.length, 2);
    assert.equal((await sup2.get(`/portal/purchase-orders/${S.po}`)).status, 404);
    ok(await sup1.post(`/portal/purchase-orders/${S.po}/acknowledge`).send({ confirmedDate: day(6), note: 'سيتم التوريد صباحاً' }));
    assert.equal(ok(await sup1.get('/portal/supplier')).orders[0].acknowledged_at != null, true);
  });

  test('supplier invoice from the portal: matched, needs approval, never twice', async () => {
    const line = ok(await admin.get(`/purchase-orders/${S.po}`)).lines[0];
    ok(await admin.post(`/purchase-orders/${S.po}/receive`).send({ lines: [{ lineId: line.id, quantity: 40 }] }));
    const si = ok(await sup1.post('/portal/supplier-invoices').send({ poId: S.po, supplierRef: 'S1-2026-77', invoiceDate: day(0), subtotal: '940', vat: '141' }), 201);
    assert.deepEqual([si.status, si.received_value, si.variance], ['draft', '940.00', '0.00']);
    assert.equal((await sup1.post('/portal/supplier-invoices').send({ supplierRef: 'S1-2026-77', invoiceDate: day(0), subtotal: '1', vat: '0' })).status, 409);
    assert.equal((await sup2.post('/portal/supplier-invoices').send({ poId: S.po, supplierRef: 'X', invoiceDate: day(0), subtotal: '1', vat: '0' })).status, 404);
    ok(await sup1.post(`/portal/supplier-invoices/${si.id}/file?filename=inv.pdf`).set('content-type', 'application/pdf').send(PDF), 201);
    ok(await exec.post(`/supplier-invoices/${si.id}/approve`).send({}));
    const perf = ok(await sup1.get('/portal/supplier')).performance;
    assert.deepEqual([perf.orders, perf.rfqs_invited, perf.rfqs_answered], [1, 1, 1]);
    const prof = ok(await sup1.patch('/portal/supplier/profile').send({ phone: '+966500000001', vatNumber: '300000000000003' }));
    assert.equal(prof.vat_number, '300000000000003');
    assert.equal((await sup1.patch('/portal/supplier/profile').send({ vatNumber: '123' })).status, 400);
  });
});
