// Phase 12 end-to-end tests over HTTP: the report engine (13 reports over real records), permissions per report and
// per project, the same rows on screen / CSV / Excel / print, the export log and QR verification, print settings and
// the company logo, and the document center (contracts archive, versions, change history), with tenant isolation.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../app';
import { parseCsv } from '../common/csv';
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
const binary = (req: any) => req.buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (x: Buffer) => b.push(x)); res.on('end', () => cb(null, Buffer.concat(b))); });
type C = ReturnType<typeof client>;
let admin: C, store: C, pmB: C, sup: C, exec: C, other: C;
const S: Record<string, any> = {};
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 1)]);

async function user(email: string, roleKey: string, scope: { scopeType: string; scopeId?: string } = { scopeType: 'tenant' }) {
  const roles = ok(await admin.get('/roles'));
  ok(await admin.post('/users').send({ email, fullName: email.split('@')[0], initialPassword: PW, role: { roleId: roles.find((r: any) => r.key === roleKey).id, ...scope } }), 201);
  return login(email);
}

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [t, e] of [['RPT', 'admin@rpt.p12.test'], ['RPT2', 'admin@other.p12.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [t, e, 'مدير']);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [e, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@rpt.p12.test');
  other = await login('admin@other.p12.test');
  const tenant = (await owner.query("SELECT tenant_id FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE u.email = 'admin@rpt.p12.test'")).rows[0].tenant_id;
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  const company = ok(await admin.get('/companies'))[0].id;
  ok(await admin.patch(`/companies/${company}`).send({ vatNumber: '300000000000003' }));
  ok(await admin.put('/finance-settings').send({ sellerAddress: 'الرياض، طريق الملك فهد', crNumber: '1010000000', paymentTermsDays: 15 }));
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'سلمى العتيبي' }), 201).id;
  S.supplier = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع النسيج' }), 201).id;
  S.pA = ok(await admin.post('/projects').send({ name: 'فيلا العتيبي', projectTypeId: type, branchId: branch, clientContactId: S.client }), 201).id;
  S.pB = ok(await admin.post('/projects').send({ name: 'مكتب العليا', projectTypeId: type, branchId: branch, clientContactId: S.client }), 201).id;
  const q = ok(await admin.post(`/projects/${S.pA}/quotations`).send({ title: 'ستائر الفيلا' }), 201).id;
  const qv = ok(await admin.get(`/quotations/${q}`)).version.id;
  ok(await admin.post(`/quotation-versions/${qv}/lines`).send({ kind: 'material', description: 'مخمل', quantity: '20', unit: 'm', unitPrice: '100', unitCost: '55' }), 201);
  for (const a of ['submit', 'approve', 'send', 'accept']) ok(await admin.post(`/quotation-versions/${qv}/${a}`).send({}));
  S.inv = ok(await admin.post(`/projects/${S.pA}/invoices`).send({ mode: 'quotation', quotationVersionId: qv, pct: 50 }), 201).id;
  ok(await admin.post(`/invoices/${S.inv}/issue`).send({}));
  ok(await admin.post(`/projects/${S.pA}/receipts`).send({ invoiceId: S.inv, amount: '400', method: 'bank_transfer', receivedOn: today() }), 201);
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.item = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-RP', nameAr: 'سكة', unit: 'm', salePrice: 45, costPrice: 25, supplierContactId: S.supplier }), 201).id;
  S.wh = ok(await admin.post('/warehouses').send({ branchId: branch, code: 'MAIN', name: 'الرئيسي' }), 201).id;
  ok(await admin.post('/stock/count').send({ warehouseId: S.wh, note: 'رصيد افتتاحي', lines: [{ itemId: S.item, countedQty: '12', unitCost: '25' }] }));
  store = await user('store@rpt.p12.test', 'storekeeper');
  pmB = await user('pmb@rpt.p12.test', 'project_manager', { scopeType: 'project', scopeId: S.pB });
  sup = await user('sup@rpt.p12.test', 'site_supervisor');
  exec = await user('exec@rpt.p12.test', 'executive');
});
after(async () => { await app.close(); await owner.end(); });

describe('reports', () => {
  test('catalogue: 13 reports for the administrator; each other role sees only those its data permissions allow', async () => {
    const a = ok(await admin.get('/reports'));
    assert.equal(a.reports.length, 13);
    assert.equal(a.canExport, true);
    const s = ok(await store.get('/reports')).reports.map((r: any) => r.key);
    assert.ok(s.includes('inventory'));
    for (const k of ['invoices', 'profitability', 'vat_summary', 'customers']) assert.ok(!s.includes(k), k);
    assert.equal((await store.get('/reports/invoices')).status, 403);
  });

  test('every report runs, with and without a period and a project, and exports to Excel', async () => {
    for (const r of ok(await admin.get('/reports')).reports) {
      for (const qs of ['', `?from=2026-01-01&to=${today()}`, `?projectId=${S.pA}`]) {
        const d = ok(await admin.get(`/reports/${r.key}${qs}`));
        assert.ok(Array.isArray(d.rows) && d.cols.length >= 3, `${r.key}${qs}`);
        for (const row of d.rows) assert.deepEqual(Object.keys(row), d.cols.map((c: any) => c.key), r.key);
      }
      const x = await binary(admin.get(`/reports/${r.key}/export?format=xlsx&locale=en`));
      assert.equal(x.status, 200, `${r.key} xlsx`);
    }
  });

  test('the figures match the records: invoices, VAT, profitability, customers', async () => {
    const inv = ok(await admin.get(`/invoices/${S.inv}`)).invoice;
    const r = ok(await admin.get('/reports/invoices'));
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].number, inv.number);
    assert.equal(r.rows[0].total, inv.total);
    assert.equal(r.rows[0].collected, '400.00');
    assert.equal(r.rows[0].balance, (Number(inv.total) - 400).toFixed(2));
    assert.equal(r.totals.vat, inv.vat);
    const vat = ok(await admin.get('/reports/vat_summary'));
    assert.equal(vat.rows[0].output_vat, inv.vat);
    assert.equal(vat.totals.net_vat, inv.vat);
    const prof = ok(await admin.get('/reports/profitability'));
    const row = prof.rows.find((x: any) => x.project.includes('فيلا العتيبي'));
    assert.equal(row.revenue, inv.subtotal);
    assert.equal(row.contract, '2000.00');
    assert.equal(row.quoted_cost, '1100.00');
    const cust = ok(await admin.get('/reports/customers')).rows[0];
    assert.deepEqual([cust.customer, cust.projects, cust.collected], ['سلمى العتيبي', 2, '400.00']);
    const projects = ok(await admin.get('/reports/projects'));
    assert.equal(projects.rows.length, 2);
  });

  test('project-scoped users see only their projects; costs are hidden from those who may not see them', async () => {
    const r = ok(await pmB.get('/reports/projects'));
    assert.deepEqual(r.rows.map((x: any) => x.name), ['مكتب العليا']);
    assert.equal(ok(await pmB.get('/reports/invoices')).rows.length, 0);
    assert.equal((await pmB.get(`/reports/projects?projectId=${S.pA}`)).status, 404);
    const st = ok(await store.get('/reports/inventory'));
    assert.ok(!st.cols.some((c: any) => c.key === 'value' || c.key === 'avg_cost'));
    assert.ok(st.rows.every((x: any) => !('value' in x)));
    const ad = ok(await admin.get('/reports/inventory'));
    assert.equal(ad.rows[0].value, '300.00');
  });

  test('periods are validated', async () => {
    assert.equal((await admin.get('/reports/projects?from=2026-12-31&to=2026-01-01')).status, 400);
    assert.equal((await admin.get('/reports/projects?from=31-12-2026')).status, 400);
    assert.equal(ok(await admin.get('/reports/invoices?from=2000-01-01&to=2000-12-31')).rows.length, 0);
  });

  test('screen, CSV and Excel carry the same rows; every export is logged', async () => {
    const screen = ok(await admin.get('/reports/invoices'));
    const csvRes = await admin.get('/reports/invoices/export?format=csv');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.match(csvRes.headers['x-report-export'], /^RPT-\d{4}-\d{4}$/);
    assert.ok(csvRes.text.startsWith('﻿'));
    const csv = parseCsv(csvRes.text);
    assert.deepEqual(csv[0], screen.cols.map((c: any) => c.ar));
    assert.deepEqual(csv[1], screen.cols.map((c: any) => String(screen.rows[0][c.key] ?? '')));
    assert.equal(csv[2][0], 'الإجمالي');

    const x = await binary(admin.get('/reports/invoices/export?format=xlsx&locale=en'));
    assert.equal(x.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    const ws = wb.worksheets[0];
    assert.equal(ws.views[0].rightToLeft, false);
    const screenEn = ok(await admin.get('/reports/invoices?locale=en'));
    assert.equal(screenEn.rows[0].kind, 'Invoice');
    assert.equal(screen.rows[0].kind, 'فاتورة', 'stored codes are shown as words in the reader\'s language');
    assert.deepEqual((ws.getRow(6).values as any[]).slice(1), screenEn.cols.map((c: any) => c.en));
    screenEn.cols.forEach((c: any, i: number) => {
      const v = ws.getRow(7).getCell(i + 1).value as any;
      const want = screenEn.rows[0][c.key];
      if (['money', 'number', 'int', 'pct'].includes(c.type)) assert.equal(v == null ? null : Number(v), want == null ? null : Number(want), c.key);
      else if (c.type === 'date') assert.equal(v?.toISOString().slice(0, 10) ?? null, want, c.key);
      else assert.equal(v ?? null, want, c.key);
    });
    assert.equal(ws.getRow(8).getCell(1).value, 'Total');
    const xa = await binary(admin.get('/reports/invoices/export?format=xlsx'));
    const wba = new ExcelJS.Workbook(); await wba.xlsx.load(xa.body);
    assert.equal(wba.worksheets[0].views[0].rightToLeft, true, 'Arabic workbook opens right-to-left');
    const log = ok(await admin.get('/reports/exports'));
    assert.deepEqual(log.slice(0, 3).map((e: any) => e.format), ['xlsx', 'xlsx', 'csv']);
    assert.ok(log.every((e: any) => /^[0-9a-f]{64}$/.test(e.sha256)));
  });

  test('a printed report is verifiable from its QR: unchanged, then changed when the data moves', async () => {
    const p = ok(await admin.post('/reports/invoices/print').send({}));
    assert.equal(p.settings.paper, 'A4');
    assert.equal(p.rows.length, 1);
    let v = ok(await admin.get(`/reports/exports/${p.export.id}/verify`));
    assert.equal(v.unchanged, true);
    assert.equal(v.export.sha256, p.export.sha256);
    ok(await admin.post(`/projects/${S.pA}/receipts`).send({ invoiceId: S.inv, amount: '100', method: 'cash', receivedOn: today() }), 201);
    v = ok(await admin.get(`/reports/exports/${p.export.id}/verify`));
    assert.equal(v.unchanged, false, 'a receipt after printing changes the data');
    assert.equal((await other.get(`/reports/exports/${p.export.id}/verify`)).status, 404, 'other tenants cannot see it');
  });

  test('export needs the export permission; the log cannot be altered', async () => {
    assert.equal(ok(await sup.get('/reports')).canExport, false);
    assert.equal((await sup.get('/reports/projects/export?format=csv')).status, 403);
    assert.equal((await sup.post('/reports/projects/print').send({})).status, 403);
    assert.equal((await admin.get('/reports/projects/export?format=pdf')).status, 400);
    await assert.rejects(owner.query("UPDATE sp.report_exports SET row_count = 0"), /append-only/);
    await assert.rejects(owner.query('DELETE FROM sp.report_exports'), /append-only/);
  });
});

describe('print settings', () => {
  test('paper size and notes; the company logo (PNG/JPEG, up to 300 KB); administrators only', async () => {
    assert.equal((await exec.put('/print-settings').send({ paper: 'A5' })).status, 403);
    const s = ok(await admin.put('/print-settings').send({ paper: 'A5', footerNote: 'شكراً لتعاملكم معنا' }));
    assert.deepEqual([s.paper, s.footer_note, s.has_logo], ['A5', 'شكراً لتعاملكم معنا', false]);
    assert.equal((await admin.put('/print-settings/logo').set('content-type', 'image/png').send(Buffer.from('not an image'))).status, 400);
    assert.equal((await admin.put('/print-settings/logo').set('content-type', 'image/png').send(Buffer.concat([PNG, Buffer.alloc(320 * 1024)]))).status, 400);
    assert.equal(ok(await admin.put('/print-settings/logo').set('content-type', 'image/png').send(PNG)).has_logo, true);
    const logo = await binary(exec.get('/print-settings/logo'));
    assert.equal(logo.status, 200);
    assert.equal(logo.headers['content-type'], 'image/png');
    assert.equal(logo.body.length, PNG.length);
    assert.equal(ok(await exec.post('/reports/projects/print').send({})).settings.paper, 'A5');
    const audit = (await owner.query("SELECT after FROM sp.audit_log WHERE entity = 'print_settings' ORDER BY occurred_at DESC LIMIT 1")).rows[0].after;
    assert.equal(audit.has_logo, true);
    assert.ok(!('logo' in audit), 'the image is not copied into the audit log');
    ok(await admin.delete('/print-settings/logo'));
    assert.equal((await admin.get('/print-settings/logo')).status, 404);
  });
});

describe('document center', () => {
  test('contracts archive, versions and change history; scoped to visible projects', async () => {
    const f1 = ok(await admin.post(`/projects/${S.pA}/files?title=${encodeURIComponent('عقد التوريد')}&category=contract&filename=c.pdf`).set('content-type', 'application/pdf').send(PDF), 201);
    ok(await admin.patch(`/files/${f1.id}`).send({ visibleToPortal: true }));
    const f2 = ok(await admin.post(`/projects/${S.pA}/files?replaces=${f1.id}&title=${encodeURIComponent('عقد التوريد')}&category=contract&filename=c2.pdf`).set('content-type', 'application/pdf').send(PDF), 201);
    ok(await admin.post(`/projects/${S.pB}/files?title=${encodeURIComponent('مخطط المكتب')}&category=drawing&filename=d.pdf`).set('content-type', 'application/pdf').send(PDF), 201);
    const contracts = ok(await admin.get('/documents?category=contract'));
    assert.equal(contracts.length, 1);
    assert.deepEqual([contracts[0].id, contracts[0].version, contracts[0].versions, contracts[0].latest], [f2.id, 2, 2, true]);
    assert.equal(ok(await admin.get('/documents?category=contract&all=true')).length, 2);
    assert.equal(ok(await admin.get(`/documents?q=${encodeURIComponent('العتيبي')}`)).length, 1);
    const h = ok(await admin.get(`/files/${f2.id}/history`));
    assert.deepEqual(h.versions.map((v: any) => v.version), [2, 1]);
    assert.ok(h.events.some((e: any) => e.action === 'update' && e.shared_before === false && e.shared_after === true), 'sharing with the client is in the history');
    assert.equal(h.events.filter((e: any) => e.action === 'insert').length, 2);
    // a manager of project B sees only B's documents and cannot open A's history
    assert.deepEqual(ok(await pmB.get('/documents')).map((d: any) => d.title), ['مخطط المكتب']);
    assert.equal((await pmB.get(`/files/${f2.id}/history`)).status, 404);
    assert.equal(ok(await other.get('/documents')).length, 0);
  });
});
