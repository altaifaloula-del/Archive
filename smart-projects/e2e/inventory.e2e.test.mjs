// Phase 7 browser tests: warehouses, project material needs → draft purchase orders, approval by another person,
// receiving, issuing to the project, stock page (levels, count, ledger), cost comparison, printable PO, mobile.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`, SAMPLES = `${ROOT}/docs/samples`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@stock.example.test', BUYER = 'buyer@stock.example.test', KEEPER = 'keeper@stock.example.test', EXEC = 'ceo@stock.example.test';

let browser, admin, projectId, ids = {};

async function newPage(opts = {}, locale = 'ar') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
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
  await p.locator('.page-header h1').waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const dlg = (p) => p.locator('dialog[open]');
const as = async (email, fn, opts) => { const p = await newPage(opts); await login(p, email); try { return await fn(p); } finally { await p.context().close(); } };

before(async () => {
  mkdirSync(SAMPLES, { recursive: true });
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الروضة', '--company', 'مؤسسة ستائر الروضة للتجارة',
    '--email', ADMIN, '--name', 'فهد الدوسري', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  for (const [email, fullName, key] of [[BUYER, 'سلمان المشتريات', 'procurement_officer'], [KEEPER, 'ماجد أمين المستودع', 'storekeeper'], [EXEC, 'خالد المدير التنفيذي', 'executive']]) {
    await apiCall(admin, 'POST', '/users', { email, fullName, initialPassword: PW, role: { roleId: roles.find((r) => r.key === key).id, scopeType: 'tenant' } });
  }
  const cat = Object.fromEntries((await apiCall(admin, 'GET', '/item-categories')).map((c) => [c.key, c.id]));
  const supA = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'مصنع النسيج الوطني', phone: '+966112345678' })).id;
  const supB = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'مؤسسة السكك والإكسسوارات' })).id;
  const item = (b) => apiCall(admin, 'POST', '/items', b).then((r) => r.id);
  ids.fabric = await item({ categoryId: cat.curtain_fabric, sku: 'VEL-301', nameAr: 'مخمل ملكي كحلي', unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400, colorHex: '#0B1F3A', supplierContactId: supA, supplierSku: 'NT-VEL-77', leadTimeDays: 7, minOrderQty: 25 });
  ids.lining = await item({ categoryId: cat.lining, sku: 'LIN-301', nameAr: 'بطانة بلاك آوت', unit: 'm', salePrice: 30, costPrice: 14, fabricWidthMm: 2800, liningType: 'blackout', supplierContactId: supA });
  ids.track = await item({ categoryId: cat.track, sku: 'TRK-301', nameAr: 'سكة ألمنيوم مزدوجة', unit: 'm', salePrice: 45, costPrice: 25, supplierContactId: supB, leadTimeDays: 3 });
  ids.motor = await item({ categoryId: cat.motor, sku: 'MOT-301', nameAr: 'محرك ستارة ذكي', unit: 'each', salePrice: 650, costPrice: 410 });
  const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'سعود القحطاني' })).id;
  const types = await apiCall(admin, 'GET', '/project-types');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'قصر القحطاني — حي النرجس', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: (await apiCall(admin, 'GET', '/branches'))[0].id, clientContactId: client })).id;
  const q = (await apiCall(admin, 'POST', `/projects/${projectId}/quotations`, { title: 'عرض ستائر القصر' })).id;
  const v = (await apiCall(admin, 'GET', `/quotations/${q}`)).version.id;
  for (const [itemId, quantity, unitPrice, unit] of [[ids.fabric, '19.8', '95', 'm'], [ids.lining, '12.8', '30', 'm'], [ids.track, '3.5', '45', 'm'], [ids.motor, '1', '650', 'each']]) {
    await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'material', itemId, description: 'بند', quantity, unit, unitPrice });
  }
  await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'installation', description: 'تركيب', quantity: 1, unit: 'each', unitPrice: 200, unitCost: 100 });
  for (const a of ['submit', 'approve', 'send', 'accept']) await apiCall(admin, 'POST', `/quotation-versions/${v}/${a}`, {});
});
after(async () => { await browser.close(); });

test('warehouses: add one from settings', async () => {
  await admin.goto(`${BASE}/settings/warehouses`);
  await admin.getByRole('button', { name: 'إضافة مستودع' }).click();
  const d = dlg(admin);
  await d.getByLabel('رمز المستودع').fill('MAIN');
  await d.getByLabel('اسم المستودع').fill('المستودع الرئيسي — السلي');
  await d.getByLabel('العنوان').fill('الرياض، حي السلي');
  await d.getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('table tbody tr', { hasText: 'المستودع الرئيسي — السلي' }).waitFor();
  await apiCall(admin, 'POST', '/warehouses', { branchId: (await apiCall(admin, 'GET', '/branches'))[0].id, code: 'SHOW', name: 'مستودع المعرض' });
});

test('project needs → draft purchase orders per supplier', async () => {
  await as(BUYER, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'المشتريات والمواد' }).click();
    await p.locator('tr[data-item="VEL-301"]').waitFor();
    assert.equal(await p.locator('tr[data-item]').count(), 4);
    await p.locator('tr[data-item="MOT-301"]').getByText('بلا مورد').waitFor();
    await p.getByRole('button', { name: 'إنشاء أوامر شراء (مسودات)' }).click();
    await dlg(p).getByLabel('التسليم إلى').selectOption({ label: 'MAIN — المستودع الرئيسي — السلي' });
    await dlg(p).getByRole('button', { name: 'إنشاء أوامر شراء (مسودات)' }).click();
    await p.getByText('أُنشئت 2 أوامر شراء مسودة.').waitFor();
    await p.getByText(/لم تُطلب لعدم وجود مورد مسجّل: MOT-301/).waitFor();
    assert.equal(await p.locator('tr[data-item="VEL-301"] .badge').count(), 0, 'nothing left to order for the fabric');
    await p.screenshot({ path: `${SHOTS}/procurement-tab-ar.png`, fullPage: true });
  }, { deviceScaleFactor: 2 });
  const pos = await apiCall(admin, 'GET', `/purchase-orders?projectId=${projectId}`);
  ids.poA = pos.find((x) => x.supplier_name === 'مصنع النسيج الوطني').id;
  ids.poB = pos.find((x) => x.supplier_name === 'مؤسسة السكك والإكسسوارات').id;
});

test('buyer edits and submits; the executive approves; the buyer sends', async () => {
  await as(BUYER, async (p) => {
    await p.goto(`${BASE}/purchase-orders/${ids.poA}`);
    const row = p.locator('tr[data-sku="LIN-301"]');
    await row.getByLabel('سعر الوحدة').fill('13.50');
    await row.getByLabel('سعر الوحدة').blur();
    await p.getByTestId('po-total').filter({ hasText: '1,693.72' }).waitFor();
    await p.locator('.page-header').getByRole('button', { name: 'إرسال للاعتماد' }).click();
    await dlg(p).getByRole('button', { name: 'إرسال للاعتماد' }).click();
    await p.locator('.page-header .badge', { hasText: 'بانتظار الاعتماد' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'اعتماد الشراء' }).count(), 0, 'the buyer has no approval right');
  });
  await as(EXEC, async (p) => {
    await p.goto(`${BASE}/`);
    await p.getByText('أوامر شراء بانتظار الاعتماد').waitFor();
    await p.goto(`${BASE}/purchase-orders/${ids.poA}`);
    await p.locator('.page-header').getByRole('button', { name: 'اعتماد الشراء' }).click();
    await dlg(p).getByText(/لا يعتمده بنفسه/).waitFor();
    await dlg(p).getByRole('button', { name: 'اعتماد الشراء' }).click();
    await p.locator('.page-header .badge', { hasText: 'معتمد' }).waitFor();
  });
  await apiCall(admin, 'POST', `/purchase-orders/${ids.poB}/submit`, {});
  await as(EXEC, (p) => apiCall(p, 'POST', `/purchase-orders/${ids.poB}/approve`, {}));
  await as(BUYER, async (p) => {
    for (const id of [ids.poA, ids.poB]) await apiCall(p, 'POST', `/purchase-orders/${id}/send`, {});
    await p.goto(`${BASE}/purchase-orders/${ids.poA}`);
    await p.locator('.page-header .badge', { hasText: 'مرسل للمورد' }).waitFor();
    await p.screenshot({ path: `${SHOTS}/purchase-order-ar.png` });
  }, { deviceScaleFactor: 2 });
});

test('storekeeper receives partially, then the rest', async () => {
  await as(KEEPER, async (p) => {
    await p.goto(`${BASE}/purchase-orders/${ids.poA}`);
    await p.locator('.page-header').getByRole('button', { name: 'استلام بضاعة' }).click();
    await dlg(p).getByLabel('المستلم VEL-301').fill('10');
    await dlg(p).getByLabel('المستلم LIN-301').fill('0');
    await dlg(p).getByRole('button', { name: 'استلام بضاعة' }).click();
    await p.getByText(/تم تسجيل السند GRN-/).waitFor();
    await p.locator('.page-header .badge', { hasText: 'مستلم جزئياً' }).waitFor();
    assert.equal(await p.getByTestId('received-VEL-301').innerText(), '10 / 25');
    await p.locator('.page-header').getByRole('button', { name: 'استلام بضاعة' }).click();
    assert.equal(await dlg(p).getByLabel('المستلم VEL-301').inputValue(), '15', 'defaults to what is still open');
    await dlg(p).getByRole('button', { name: 'استلام بضاعة' }).click();
    await p.locator('.page-header .badge', { hasText: 'مستلم بالكامل' }).waitFor();
    assert.equal(await p.locator('.timeline li').count(), 2);
    assert.equal(await p.getByRole('button', { name: 'إلغاء الأمر' }).count(), 0);
  });
  await as(KEEPER, (p) => apiCall(p, 'GET', `/purchase-orders/${ids.poB}`).then((b) =>
    apiCall(p, 'POST', `/purchase-orders/${ids.poB}/receive`, { lines: b.lines.map((l) => ({ lineId: l.id, quantity: l.quantity })) })));
});

test('printable purchase order', async () => {
  await admin.goto(`${BASE}/purchase-orders/${ids.poA}/print`);
  await admin.locator('.quote-print-table tbody tr').first().waitFor();
  assert.ok(await admin.getByText('NT-VEL-77').isVisible(), 'supplier code on the order');
  assert.equal(await admin.locator('.watermark').count(), 0);
  await admin.getByText(/فقط .* ريال سعودي/).waitFor();
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/purchase-order-ar-en.pdf`, format: 'A4', printBackground: true });
  await admin.emulateMedia({ media: 'screen' });
});

test('issue the project\'s materials from the project tab (pre-filled with what is in stock)', async () => {
  await as(KEEPER, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'المشتريات والمواد' }).click();
    await p.getByRole('button', { name: 'صرف مواد للمشروع' }).click();
    const d = dlg(p);
    await d.locator('tbody tr').nth(2).waitFor();
    assert.equal(await d.locator('tbody tr').count(), 3, 'the motor has no stock and is left out');
    assert.deepEqual(await d.getByLabel('الكمية').evaluateAll((els) => els.map((e) => e.value)), ['19.8', '12.8', '3.5']);
    await d.getByLabel('ملاحظة').fill('صرف لقسم التفصيل');
    await d.getByRole('button', { name: 'حفظ' }).click();
    await p.getByText(/تم تسجيل السند ISS-/).waitFor();
    await p.locator('tr[data-item="VEL-301"] td').nth(5).filter({ hasText: '19.8' }).waitFor();
    // Returning more than was issued is refused with a clear message.
    await p.getByRole('button', { name: 'إرجاع مواد للمستودع' }).click();
    await dlg(p).getByLabel('الصنف').first().selectOption({ label: 'VEL-301 — مخمل ملكي كحلي' });
    await dlg(p).getByLabel('الكمية').fill('25');
    await dlg(p).getByRole('button', { name: 'حفظ' }).click();
    await dlg(p).getByText('لا يمكن إرجاع أكثر مما صُرف للمشروع.').waitFor();
    await dlg(p).getByLabel('الكمية').fill('1.8');
    await dlg(p).getByRole('button', { name: 'حفظ' }).click();
    await p.getByText(/تم تسجيل السند RET-/).waitFor();
  });
});

test('cost comparison on the project (people who see costs)', async () => {
  await admin.goto(`${BASE}/projects/${projectId}`);
  await admin.getByRole('tab', { name: 'المشتريات والمواد' }).click();
  await admin.getByRole('heading', { name: 'مقارنة التكلفة' }).waitFor();
  const actual = 18 * 52 + 12.8 * 13.5 + 3.5 * 25;
  await admin.getByTestId('actual-cost').filter({ hasText: actual.toLocaleString('en-US', { minimumFractionDigits: 2 }) }).waitFor();
  await admin.getByRole('heading', { name: 'مقارنة التكلفة' }).scrollIntoViewIfNeeded();
  await admin.screenshot({ path: `${SHOTS}/cost-comparison-ar.png` });
  await as(KEEPER, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'المشتريات والمواد' }).click();
    await p.locator('tr[data-item="VEL-301"]').waitFor();
    assert.equal(await p.getByRole('heading', { name: 'مقارنة التكلفة' }).count(), 0);
  });
});

test('stock page: value for the admin, quantities only for the storekeeper; count and ledger', async () => {
  await admin.goto(`${BASE}/stock`);
  await admin.locator('tr[data-row="VEL-301@MAIN"]').waitFor();
  assert.match(await admin.locator('tr[data-row="VEL-301@MAIN"]').innerText(), /7/);
  await admin.getByTestId('stock-value').waitFor();
  await admin.getByRole('button', { name: 'جرد / تسوية' }).click();
  const d = dlg(admin);
  await d.getByLabel('المستودع').selectOption({ label: 'MAIN — المستودع الرئيسي — السلي' });
  await d.getByLabel('الصنف').first().selectOption({ label: 'VEL-301 — مخمل ملكي كحلي' });
  await d.getByLabel('المعدود').fill('6.5');
  await d.getByLabel('السبب (إلزامي)').fill('جرد نهاية الشهر — نصف متر تالف');
  await d.getByRole('button', { name: 'حفظ' }).click();
  await admin.getByText(/تم تسجيل السند ADJ-/).waitFor();
  await admin.locator('tr[data-row="VEL-301@MAIN"]').getByRole('button', { name: /تعديل حد إعادة الطلب/ }).click();
  await dlg(admin).getByLabel('حد إعادة الطلب').fill('10');
  await dlg(admin).getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('tr[data-row="VEL-301@MAIN"] .badge', { hasText: 'منخفض' }).waitFor();
  await admin.screenshot({ path: `${SHOTS}/stock-ar.png` });
  await admin.getByRole('tab', { name: 'سجل الحركات' }).click();
  await admin.locator('table tbody tr', { hasText: 'تسوية جرد' }).first().waitFor();
  for (const k of ['استلام', 'صرف', 'إرجاع']) await admin.locator('table tbody tr .badge', { hasText: k }).first().waitFor();
  await admin.screenshot({ path: `${SHOTS}/stock-ledger-ar.png` });

  await as(KEEPER, async (p) => {
    await p.goto(`${BASE}/stock`);
    await p.locator('tr[data-row="VEL-301@MAIN"]').waitFor();
    assert.equal(await p.getByTestId('stock-value').count(), 0);
    assert.equal(await p.getByText('متوسط التكلفة').count(), 0);
    assert.equal(await p.getByRole('button', { name: 'جرد / تسوية' }).count(), 0, 'counts need the approve right');
  });
});

test('English and mobile', async () => {
  const p = await newPage({ deviceScaleFactor: 2 }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/purchase-orders`);
  await p.locator('table tbody tr').first().waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  await p.locator('table .badge', { hasText: 'Received' }).first().waitFor();
  await p.screenshot({ path: `${SHOTS}/purchase-orders-en.png` });
  await p.context().close();

  const m = await newPage({ ...devices['iPhone 13'] });
  await login(m, KEEPER);
  await m.goto(`${BASE}/stock`);
  await m.locator('tr[data-row="VEL-301@MAIN"]').waitFor();
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - screen.width);
  assert.ok(overflow <= 1, `no horizontal page scroll (${overflow}px)`);
  await m.screenshot({ path: `${SHOTS}/stock-mobile-ar.png` });
  await m.context().close();
});
