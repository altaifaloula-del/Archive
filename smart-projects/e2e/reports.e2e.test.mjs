// Phase 12 browser tests: the reports page (same rows on screen, CSV, Excel and print), the unified print layout
// (company logo, A4/A5, export number, verification QR) with PDF samples, verification of a printed report, print
// settings, and the document center (contracts archive, versions, change history).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`, SAMPLES = `${ROOT}/docs/samples`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@reports.example.test';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

let browser, admin, ids = {};
async function newPage(opts = {}, locale = 'ar') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...opts });
  await ctx.addCookies([{ name: 'sp_locale', value: locale, url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));
  return p;
}
async function login(p, email) {
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(PW);
  await p.locator('form button[type=submit]').click();
  await p.locator('.page-header h1').first().waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const raw = (p, path, body, type) => p.request.fetch(`${BASE}/api${path}`, { method: 'POST', data: body, headers: { 'x-sp-csrf': '1', 'content-type': type } })
  .then(async (r) => { assert.ok(r.ok(), `${path}: ${r.status()} ${await r.text()}`); return r.json(); });

before(async () => {
  mkdirSync(SAMPLES, { recursive: true });
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر المدى', '--company', 'مؤسسة ستائر المدى التجارية',
    '--email', ADMIN, '--name', 'ريان الحربي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const company = (await apiCall(admin, 'GET', '/companies'))[0];
  await apiCall(admin, 'PATCH', `/companies/${company.id}`, { vatNumber: '310555555500003', nameEn: 'Al-Mada Curtains Trading' });
  await apiCall(admin, 'PUT', '/finance-settings', { sellerAddress: 'جدة، حي الروضة، شارع الأمير سلطان', crNumber: '4030000000', paymentTermsDays: 15 });
  const branch = (await apiCall(admin, 'GET', '/branches'))[0].id;
  const type = (await apiCall(admin, 'GET', '/project-types')).find((t) => t.key === 'curtains_furnishings').id;
  const clients = [['نوف الزهراني', 'فيلا الزهراني — أبحر', ['مخمل ملكي', '30', '110', '60']], ['شركة الأفق للمقاولات', 'مكاتب الأفق — التحلية', ['رول بلاك آوت', '45', '85', '48']]];
  for (const [name, project, [desc, qty, price, cost]] of clients) {
    const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name })).id;
    const pid = (await apiCall(admin, 'POST', '/projects', { name: project, projectTypeId: type, branchId: branch, clientContactId: client, siteCity: 'جدة' })).id;
    ids.project ??= pid;
    const q = (await apiCall(admin, 'POST', `/projects/${pid}/quotations`, { title: `ستائر ${project}` })).id;
    const v = (await apiCall(admin, 'GET', `/quotations/${q}`)).version.id;
    await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'material', description: desc, quantity: qty, unit: 'm', unitPrice: price, unitCost: cost });
    await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'installation', description: 'تركيب', quantity: '1', unit: 'each', unitPrice: '350', unitCost: '150' });
    for (const a of ['submit', 'approve', 'send', 'accept']) await apiCall(admin, 'POST', `/quotation-versions/${v}/${a}`, {});
    const inv = (await apiCall(admin, 'POST', `/projects/${pid}/invoices`, { mode: 'quotation', quotationVersionId: v, pct: 50 })).id;
    await apiCall(admin, 'POST', `/invoices/${inv}/issue`, {});
    ids.inv ??= inv;
    await apiCall(admin, 'POST', `/projects/${pid}/receipts`, { invoiceId: inv, amount: '1000', method: 'bank_transfer', receivedOn: today() });
  }
});
after(async () => { await browser.close(); });

test('the reports page: the table, then CSV and Excel with the very same rows', async () => {
  await admin.goto(`${BASE}/reports`);
  await admin.locator('[data-report="invoices"]').click();
  await admin.getByTestId('report-table').waitFor();
  const rows = await admin.getByTestId('report-table').locator('tbody tr').count();
  assert.equal(rows, 2);
  await admin.getByTestId('report-table').locator('tfoot').getByText('الإجمالي').waitFor();
  const screenTotal = (await admin.getByTestId('report-table').locator('tfoot th').nth(7).textContent()).trim();
  await admin.screenshot({ path: `${SHOTS}/60-reports.png`, fullPage: true });

  const [csv] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('link', { name: 'CSV' }).click()]);
  assert.match(csv.suggestedFilename(), /^invoices.*RPT-\d{4}-\d{4}\.csv$/);
  const text = readFileSync(await csv.path(), 'utf8');
  assert.ok(text.startsWith('﻿'));
  assert.equal(text.trim().split(/\r?\n/).length, 1 + 2 + 1, 'header, two rows, total');
  assert.ok(text.includes(screenTotal.replace(/,/g, '')), 'the CSV total is the screen total');

  const [xlsx] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('link', { name: 'Excel' }).click()]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(await xlsx.path());
  const ws = wb.worksheets[0];
  assert.equal(ws.views[0].rightToLeft, true);
  assert.equal(ws.getRow(9).getCell(1).value, 'الإجمالي');
  assert.equal(Number(ws.getRow(9).getCell(8).value).toLocaleString('en-US', { minimumFractionDigits: 2 }), screenTotal);
});

test('print settings: company logo and A5', async () => {
  await admin.goto(`${BASE}/settings/print`);
  await admin.getByLabel('شعار المنشأة').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await admin.locator('img.logo-preview').waitFor();
  await admin.getByLabel('ملاحظة أسفل المستند').fill('هذا التقرير صادر آلياً من نظام SMART PROJECTS');
  await admin.getByRole('button', { name: 'حفظ' }).click();
  await admin.getByText('تم الحفظ').waitFor();
});

test('the printed report: brand, company logo, export number and verification QR; PDF in A4 landscape and A5', async () => {
  await admin.goto(`${BASE}/reports?r=invoices`);
  await admin.getByRole('link', { name: 'طباعة / PDF' }).click();
  await admin.getByTestId('report-qr').waitFor();
  await admin.locator('.sheet-head img.company-logo').waitFor();
  const number = (await admin.getByTestId('export-number').textContent()).trim();
  assert.match(number, /^RPT-\d{4}-\d{4}$/);
  await admin.getByText('هذا التقرير صادر آلياً').waitFor();
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/report-invoices-a4-ar.pdf`, preferCSSPageSize: true, printBackground: true });
  const a4 = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(readFileSync(`${SAMPLES}/report-invoices-a4-ar.pdf`, 'latin1'));
  assert.ok(a4 && Math.abs(Number(a4[1]) - 841.9) < 2 && Math.abs(Number(a4[2]) - 595.3) < 2, `A4 landscape page: ${a4?.[0]}`);
  await admin.emulateMedia({ media: 'screen' });
  await admin.getByLabel('الورق').selectOption('A5');
  await admin.getByLabel('الاتجاه').selectOption('portrait');
  assert.equal(await admin.locator('.report-sheet').getAttribute('data-paper'), 'A5');
  await admin.pdf({ path: `${SAMPLES}/report-invoices-a5-ar.pdf`, preferCSSPageSize: true, printBackground: true });
  const a5 = readFileSync(`${SAMPLES}/report-invoices-a5-ar.pdf`, 'latin1');
  const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(a5);
  assert.ok(box && Math.abs(Number(box[1]) - 419.5) < 2 && Math.abs(Number(box[2]) - 595.3) < 2, `A5 page: ${box?.[0]}`);
  await admin.screenshot({ path: `${SHOTS}/61-report-print.png`, fullPage: true });
  ids.number = number;
});

test('scanning the QR: unchanged, then changed after a new receipt', async () => {
  const exp = (await apiCall(admin, 'GET', '/reports/exports')).find((e) => e.number === ids.number);
  await admin.goto(`${BASE}/reports/verify/${exp.id}`);
  await admin.getByTestId('verify-result').getByText('البيانات مطابقة تماماً لما طُبع.').waitFor();
  await apiCall(admin, 'POST', `/projects/${ids.project}/receipts`, { invoiceId: ids.inv, amount: '50', method: 'cash', receivedOn: today() });
  await admin.reload();
  await admin.getByTestId('verify-result').getByText(/تغيّرت البيانات منذ الطباعة/).waitFor();
  await admin.screenshot({ path: `${SHOTS}/62-report-verify.png` });
});

test('the document center: contracts archive, versions and change history', async () => {
  const v1 = await raw(admin, `/projects/${ids.project}/files?title=${encodeURIComponent('عقد توريد وتركيب الستائر')}&category=contract&filename=contract.pdf`, PDF, 'application/pdf');
  await apiCall(admin, 'PATCH', `/files/${v1.id}`, { visibleToPortal: true });
  await raw(admin, `/projects/${ids.project}/files?replaces=${v1.id}&title=${encodeURIComponent('عقد توريد وتركيب الستائر')}&category=contract&filename=contract-signed.pdf`, PDF, 'application/pdf');
  await raw(admin, `/projects/${ids.project}/files?title=${encodeURIComponent('مخطط الصالة')}&category=drawing&filename=hall.pdf`, PDF, 'application/pdf');
  await admin.goto(`${BASE}/documents`);
  await admin.getByRole('tab', { name: 'أرشيف العقود' }).click();
  const row = admin.locator('tr[data-doc="عقد توريد وتركيب الستائر"]');
  await row.getByText('2 إصدارات').waitFor();
  assert.equal(await admin.locator('tbody tr').count(), 1);
  await row.getByRole('button', { name: 'السجل' }).click();
  await admin.getByTestId('doc-events').getByText(/أصبح ظاهراً للعميل/).waitFor();
  assert.equal(await admin.locator('dialog[open] .history-list').first().locator('li').count(), 2);
  await admin.screenshot({ path: `${SHOTS}/63-documents.png`, fullPage: true });
});

test('English (LTR) on a phone', async () => {
  const p = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/reports?r=profitability`);
  await p.getByTestId('report-table').waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `no horizontal scroll (${overflow})`);
  await p.screenshot({ path: `${SHOTS}/64-reports-mobile-en.png` });
  await p.context().close();
});
