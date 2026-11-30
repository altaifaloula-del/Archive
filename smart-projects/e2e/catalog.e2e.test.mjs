// Phase 5 browser tests: catalogue (create, import, export, scan), cost visibility, samples and labels,
// and choosing a catalogue fabric in a measurement.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@catalog.example.test', TECH = 'tech@catalog.example.test';
const year = new Date().getFullYear();

let browser, admin, projectId, roomId;

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...opts });
  await ctx.addCookies([{ name: 'sp_locale', value: 'ar', url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));
  return p;
}
async function login(p, email) {
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(PW);
  await p.locator('form button[type=submit]').click();
  await p.locator('.page-header h1').waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const dlg = (p) => p.locator('dialog[open]');

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'معرض الستائر الحديثة', '--company', 'مؤسسة الستائر الحديثة',
    '--email', ADMIN, '--name', 'ريم العتيبي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  await apiCall(admin, 'POST', '/users', { email: TECH, fullName: 'سعد الفني', initialPassword: PW, role: { roleId: roles.find((r) => r.key === 'technician').id, scopeType: 'tenant' } });
  await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'أم فيصل' });
  const types = await apiCall(admin, 'GET', '/project-types');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'شقة أم فيصل', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: (await apiCall(admin, 'GET', '/branches'))[0].id })).id;
  const site = (await apiCall(admin, 'POST', `/projects/${projectId}/sites`, { name: 'الشقة' })).id;
  const floor = (await apiCall(admin, 'POST', `/sites/${site}/floors`, { name: 'الدور الثاني' })).id;
  roomId = (await apiCall(admin, 'POST', `/floors/${floor}/rooms`, { name: 'الصالة' })).id;
});
after(async () => { await browser.close(); });

test('add a fabric with width, repeat, colour, cost and margin', async () => {
  await admin.goto(`${BASE}/catalog`);
  await admin.locator('.cat-list button', { hasText: 'أقمشة الستائر' }).waitFor();
  await admin.getByRole('button', { name: 'إضافة صنف' }).click();
  const d = dlg(admin);
  await d.getByLabel('التصنيف').selectOption({ label: 'أقمشة الستائر (قماش ستائر)' });
  await d.getByLabel('رمز الصنف (SKU)').fill('VEL-101');
  await d.getByLabel('الاسم بالعربية').fill('مخمل ملكي');
  await d.getByLabel(/سعر البيع/).fill('95');
  await d.getByLabel(/سعر التكلفة/).fill('52');
  await d.getByLabel(/عرض القماش/).fill('140');
  await d.getByLabel(/تكرار النقشة/).fill('64');
  await d.getByLabel('اسم اللون').fill('كحلي');
  await d.locator('input[placeholder="#0B1F3A"]').fill('#0B1F3A');
  await d.getByLabel('الباركود').fill('6281000001013');
  await d.getByRole('button', { name: 'حفظ' }).click();
  const row = admin.locator('tr[data-sku="VEL-101"]');
  await row.waitFor();
  assert.match(await row.textContent(), /140 سم/);
  assert.match(await row.textContent(), /45\.3%/, 'margin (95 − 52) / 95');
  await admin.screenshot({ path: `${SHOTS}/catalog-ar.png` });
});

test('CSV import: validate, see the bad row, fix, import', async () => {
  await admin.getByRole('button', { name: 'استيراد CSV' }).click();
  const d = dlg(admin);
  const bad = 'sku,category,name_ar,unit,sale_price,fabric_width_cm,lining_type\nSHR-201,sheer_fabric,شيفون أبيض,m,45,300,\nLIN-301,lining,بطانة بلاك آوت,m,30,280,\nTRK-401,track,سكة ألمنيوم,m,40,,\n';
  await d.locator('input[type=file]').setInputFiles({ name: 'prices.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await d.getByRole('button', { name: 'تحقق' }).click();
  await d.locator('tr[data-line="3"]', { hasText: 'خطأ' }).waitFor();
  assert.match(await d.locator('tr[data-line="3"]').textContent(), /lining_type is required/);
  assert.equal(await d.getByRole('button', { name: 'استيراد', exact: true }).isDisabled(), true);
  await d.getByLabel('أو الصق المحتوى').fill(bad.replace('بطانة بلاك آوت,m,30,280,', 'بطانة بلاك آوت,m,30,280,blackout'));
  await d.getByRole('button', { name: 'تحقق' }).click();
  await d.getByText('جديد: 3').waitFor();
  await d.getByRole('button', { name: 'استيراد', exact: true }).click();
  await d.getByText('تم الاستيراد: 3 جديد، 0 تحديث').waitFor();
  await d.getByRole('button', { name: 'إغلاق' }).first().click();
  for (const sku of ['SHR-201', 'LIN-301', 'TRK-401']) await admin.locator(`tr[data-sku="${sku}"]`).waitFor();
});

test('a scanned barcode opens the item; CSV export downloads an Excel-ready file', async () => {
  await admin.getByRole('searchbox').fill('6281000001013');
  await admin.getByRole('searchbox').press('Enter');
  await dlg(admin).getByText('VEL-101 — مخمل ملكي').waitFor();
  await dlg(admin).locator('.qr svg').waitFor();
  await dlg(admin).getByRole('button', { name: 'إلغاء' }).click();
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('link', { name: 'تصدير CSV' }).click()]);
  const text = readFileSync(await download.path(), 'utf8');
  assert.ok(text.startsWith('﻿sku,category,name_ar'));
  assert.ok(text.includes('VEL-101,curtain_fabric,مخمل ملكي'));
});

test('a technician sees sale prices only', async () => {
  const p = await newPage();
  await login(p, TECH);
  await p.goto(`${BASE}/catalog`);
  await p.locator('tr[data-sku="VEL-101"]').waitFor();
  assert.equal(await p.getByRole('columnheader', { name: 'سعر التكلفة' }).count(), 0);
  assert.equal(await p.getByRole('button', { name: 'إضافة صنف' }).count(), 0);
  assert.equal(await p.getByRole('link', { name: 'تصدير CSV' }).count(), 0);
  await p.locator('tr[data-sku="VEL-101"]').click();
  await dlg(p).getByText('سعر التكلفة مخفي لدورك').waitFor();
  assert.equal(await dlg(p).getByRole('button', { name: 'حفظ' }).count(), 0);
  await p.context().close();
});

test('samples: register, check out to a client, return, history and QR labels', async () => {
  await admin.goto(`${BASE}/samples`);
  await admin.getByRole('button', { name: 'تسجيل عينة' }).click();
  await dlg(admin).getByLabel('الصنف').selectOption({ label: 'VEL-101 · مخمل ملكي' });
  await dlg(admin).getByLabel('الموقع').fill('الرف أ-3');
  await dlg(admin).getByRole('button', { name: 'حفظ' }).click();
  const code = `S-${year}-0001`;
  const row = admin.locator(`tr[data-sample="${code}"]`);
  await row.getByText('متاحة').waitFor();

  await row.getByRole('button', { name: 'تسليم' }).click();
  await dlg(admin).getByLabel('لدى').selectOption({ label: 'أم فيصل' });
  await dlg(admin).getByLabel(/ملاحظات/).fill('لمطابقة لون الكنب');
  await dlg(admin).getByRole('button', { name: 'تسليم' }).click();
  await row.getByText('خارج المعرض').waitFor();
  assert.match(await row.textContent(), /أم فيصل/);
  await admin.screenshot({ path: `${SHOTS}/samples-ar.png` });

  await row.getByRole('button', { name: 'استلام' }).click();
  await row.getByText('متاحة').waitFor();
  await row.getByRole('button', { name: 'الحركات' }).click();
  const items = dlg(admin).locator('.timeline > li');
  await items.nth(2).waitFor();
  assert.deepEqual((await items.locator('strong').allTextContents()).map((x) => x.split(' — ')[0]), ['استلام', 'تسليم', 'تسجيل']);
  assert.match(await items.nth(1).textContent(), /لمطابقة لون الكنب/);
  await dlg(admin).getByRole('button', { name: '×' }).click();

  await row.getByRole('checkbox').check();
  await admin.getByRole('link', { name: /طباعة الملصقات/ }).click();
  const label = admin.locator(`.label[data-label="${code}"]`);
  await label.locator('svg').waitFor();
  assert.match(await label.textContent(), /مخمل ملكي/);
  await admin.screenshot({ path: `${SHOTS}/labels-ar.png` });
});

test('choosing the catalogue fabric in a measurement fills width and repeat; materials are totalled', async () => {
  await admin.goto(`${BASE}/projects/${projectId}`);
  await admin.getByRole('tab', { name: 'القياسات' }).click();
  await admin.locator('.room-block', { hasText: 'الصالة' }).getByRole('button', { name: 'إضافة فتحة' }).click();
  const d = dlg(admin);
  await d.getByLabel('اسم الفتحة').fill('نافذة الصالة');
  await d.getByRole('textbox', { name: /^العرض/ }).fill('200');
  await d.getByRole('textbox', { name: /^الارتفاع/ }).fill('150');
  await d.getByLabel(/ارتفاع السكة من الأرض/).fill('270');
  await d.getByLabel('القماش من الكتالوج').selectOption({ label: 'VEL-101 · مخمل ملكي · كحلي' });
  await d.getByTestId('fabric-chip').getByText(/عرض القماش 140 سم/).waitFor();
  await d.getByLabel('البطانة من الكتالوج').selectOption({ label: 'LIN-301 · بطانة بلاك آوت' });
  await d.getByLabel('السكة من الكتالوج').selectOption({ label: 'TRK-401 · سكة ألمنيوم' });
  // Width 140 → 2 widths per panel; repeat 64 → cut 320 cm
  await d.locator('[data-result=m_widths]', { hasText: '4 (2 × 2)' }).waitFor();
  assert.match(await d.locator('[data-result=m_cut_length]').textContent(), /320 سم/);
  assert.ok(await d.locator('[data-result=m_lining_order]').count(), 'blackout lining from the lining item');
  await d.getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('tr[data-opening="نافذة الصالة"]', { hasText: 'VEL-101' }).waitFor();
  // 4 × 3200 + 640 = 13 440 mm × 1.05 = 14 112 → 14.2 m
  assert.match(await admin.locator('tr[data-material="VEL-101"]').textContent(), /14\.2 متر/);
  assert.match(await admin.locator('tr[data-material="TRK-401"]').textContent(), /2\.3 متر/);
  await admin.locator('.materials-table').scrollIntoViewIfNeeded();
  await admin.screenshot({ path: `${SHOTS}/measure-materials-ar.png` });
});

test('mobile: catalogue and samples fit the phone', async () => {
  const p = await newPage({ ...devices['iPhone 13'] });
  await p.context().addCookies([{ name: 'sp_locale', value: 'ar', url: BASE }]);
  await login(p, ADMIN);
  for (const path of ['/catalog', '/samples', '/samples/labels']) {
    await p.goto(`${BASE}${path}`);
    await p.locator(path.endsWith('labels') ? '.labels-sheet' : '.page-header h1').waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `horizontal scroll on ${path}`);
  }
  await p.context().close();
});
