// Phase 9 browser tests: invoicing settings, a milestone tax invoice from the accepted quotation with its ZATCA QR,
// receipt voucher, credit note issued by an approver, receivables, supplier invoice and a four-eyes supplier payment.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { parseZatcaQr } = require('../packages/measure/dist/zatca.js');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`, SAMPLES = `${ROOT}/docs/samples`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@fin.example.test', ACC = 'accountant@fin.example.test', EXEC = 'ceo@fin.example.test';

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
  await p.locator('.page-header h1').first().waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const dlg = (p) => p.locator('dialog[open]');
const as = async (email, fn, opts) => { const p = await newPage(opts); await login(p, email); try { return await fn(p); } finally { await p.context().close(); } };

before(async () => {
  mkdirSync(SAMPLES, { recursive: true });
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الأندلس', '--company', 'مؤسسة ستائر الأندلس للتجارة',
    '--email', ADMIN, '--name', 'سارة الحربي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  for (const [email, name, key] of [[ACC, 'هشام المحاسب', 'accountant'], [EXEC, 'فيصل المدير التنفيذي', 'executive']]) {
    await apiCall(admin, 'POST', '/users', { email, fullName: name, initialPassword: PW, role: { roleId: roles.find((r) => r.key === key).id, scopeType: 'tenant' } });
  }
  const company = (await apiCall(admin, 'GET', '/companies'))[0];
  await apiCall(admin, 'PATCH', `/companies/${company.id}`, { vatNumber: '310987654300003', nameEn: 'Andalus Curtains Trading Est.' });
  ids.supplier = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'مؤسسة التركيبات الفنية', vatNumber: '300123456700003' })).id;
  const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'لمى الشمري', phone: '+966555777888' })).id;
  const types = await apiCall(admin, 'GET', '/project-types');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'شقة الشمري — حي الروضة', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: (await apiCall(admin, 'GET', '/branches'))[0].id, clientContactId: client, siteAddress: 'الرياض، حي الروضة', siteCity: 'الرياض' })).id;
  const q = (await apiCall(admin, 'POST', `/projects/${projectId}/quotations`, { title: 'ستائر الشقة' })).id;
  const v = (await apiCall(admin, 'GET', `/quotations/${q}`)).version.id;
  for (const [kind, description, quantity, unit, unitPrice, unitCost] of [['material', 'مخمل ملكي — الصالة', '24', 'm', '95', '52'], ['material', 'بطانة بلاك آوت', '16', 'm', '30', '14'],
    ['service', 'تفصيل وخياطة', '9', 'm', '35', '20'], ['installation', 'تركيب', '3', 'each', '60', '30']]) {
    await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind, description, quantity, unit, unitPrice, unitCost });
  }
  for (const a of ['submit', 'approve', 'send', 'accept']) await apiCall(admin, 'POST', `/quotation-versions/${v}/${a}`, {});
  ids.qnumber = (await apiCall(admin, 'GET', `/quotations/${q}`)).quotation.number;
});
after(async () => { await browser.close(); });

test('invoicing settings: address, CR, bank', async () => {
  await admin.goto(`${BASE}/settings/finance`);
  await admin.getByLabel('عنوان المنشأة (إلزامي للفاتورة)').fill('الرياض، حي العليا، شارع التحلية، مبنى 7');
  await admin.getByLabel('رقم السجل التجاري').fill('1010777777');
  await admin.getByLabel('بيانات الحساب البنكي (IBAN)').fill('SA03 8000 0000 6080 1016 7519');
  await admin.getByLabel('مدة السداد (يوم)').fill('15');
  await admin.getByRole('button', { name: 'حفظ' }).click();
  await admin.getByText('تم الحفظ').waitFor();
});

test('a 50 % milestone tax invoice from the accepted quotation, with the ZATCA QR', async () => {
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'المالية' }).click();
    await p.getByRole('button', { name: `فاتورة من عرض السعر ${ids.qnumber}` }).click();
    await dlg(p).getByLabel('نسبة الدفعة %').fill('50');
    await dlg(p).getByRole('button', { name: 'إضافة' }).click();
    await p.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
    ids.inv = p.url().split('/').pop();
    await p.locator('.watermark').waitFor();
    await p.getByRole('button', { name: 'إصدار الفاتورة' }).click();
    await dlg(p).getByText(/تصبح الفاتورة نهائية/).waitFor();
    await dlg(p).getByRole('button', { name: 'إصدار الفاتورة' }).click();
    await p.getByTestId('invoice-number').waitFor();
    assert.match(await p.getByTestId('invoice-number').innerText(), /^INV-\d{4}-0001$/);
    assert.match(await p.getByTestId('invoice-title').innerText(), /فاتورة ضريبية مبسطة/);
    await p.getByTestId('zatca-qr').locator('svg').waitFor();
    assert.equal(await p.locator('.watermark').count(), 0);
    assert.equal(await p.getByRole('button', { name: 'إصدار الفاتورة' }).count(), 0);
    await p.getByText('الرياض، حي العليا، شارع التحلية، مبنى 7').waitFor();
  });
  const inv = await apiCall(admin, 'GET', `/invoices/${ids.inv}`);
  const f = parseZatcaQr(inv.invoice.qr_tlv);
  // Quotation: 2280 + 480 + 315 + 180 = 3255 → 50 % = 1627.50 + VAT 244.13 = 1871.63
  assert.deepEqual([f[1], f[2], f[4], f[5]], ['مؤسسة ستائر الأندلس للتجارة', '310987654300003', '1871.63', '244.13']);
  await admin.goto(`${BASE}/invoices/${ids.inv}`);
  await admin.getByTestId('zatca-qr').locator('svg').waitFor();
  await admin.screenshot({ path: `${SHOTS}/tax-invoice-ar.png`, fullPage: true });
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/tax-invoice-ar-en.pdf`, format: 'A4', printBackground: true });
  await admin.emulateMedia({ media: 'screen' });
});

test('record the client payment from the invoice; the receipt voucher prints', async () => {
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/invoices/${ids.inv}`);
    await p.getByRole('button', { name: 'تسجيل دفعة من العميل' }).click();
    const d = dlg(p);
    assert.equal(await d.getByLabel('المبلغ').inputValue(), '1871.63');
    await d.getByLabel('المبلغ').fill('1000');
    await d.getByLabel('المرجع').fill('TRX-55871');
    await d.getByRole('button', { name: 'حفظ' }).click();
    await p.waitForURL(/\/receipts\//);
    await p.getByTestId('receipt-amount').filter({ hasText: '1,000.00' }).waitFor();
    await p.getByText('فقط ألف ريال سعودي لا غير').waitFor();
    assert.equal(await p.getByRole('button', { name: 'إلغاء السند' }).count(), 0, 'voiding needs payments.approve');
    await p.emulateMedia({ media: 'print' });
    await p.pdf({ path: `${SAMPLES}/receipt-voucher-ar.pdf`, format: 'A5', printBackground: true });
  });
  await admin.goto(`${BASE}/invoices/${ids.inv}`);
  await admin.getByTestId('invoice-balance').filter({ hasText: '871.63' }).waitFor();
});

test('credit note: drafted by the accountant, issued by the executive', async () => {
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/invoices/${ids.inv}`);
    await p.getByRole('button', { name: 'إشعار دائن' }).click();
    await dlg(p).getByLabel('سبب الإشعار الدائن').fill('خصم بسبب تأخر التركيب يومين');
    await dlg(p).getByRole('button', { name: 'إضافة' }).click();
    await p.waitForURL((u) => !u.pathname.endsWith(ids.inv));
    ids.cn = p.url().split('/').pop();
    await p.getByTestId('invoice-title').filter({ hasText: 'إشعار دائن' }).waitFor();
    const price = p.locator('tbody tr').first().getByLabel('سعر الوحدة');
    await price.fill('100');
    await price.blur();
    await p.getByTestId('invoice-total').filter({ hasText: '115.00' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'إصدار الإشعار الدائن' }).count(), 0, 'the accountant cannot issue credit notes');
  });
  await as(EXEC, async (p) => {
    await p.goto(`${BASE}/invoices/${ids.cn}`);
    await p.getByRole('button', { name: 'إصدار الإشعار الدائن' }).click();
    await dlg(p).getByRole('button', { name: 'إصدار الإشعار الدائن' }).click();
    await p.getByTestId('invoice-number').filter({ hasText: /^CN-/ }).waitFor();
  });
  await admin.goto(`${BASE}/projects/${projectId}`);
  await admin.getByRole('tab', { name: 'المالية' }).click();
  await admin.getByTestId('fin-balance').filter({ hasText: '756.63' }).waitFor();         // 871.63 − 115
  await admin.getByTestId('gross-profit').waitFor();
  await admin.screenshot({ path: `${SHOTS}/project-finance-ar.png`, fullPage: true });
});

test('receivables page', async () => {
  await admin.goto(`${BASE}/receivables`);
  await admin.locator('table tbody tr').first().waitFor();
  assert.match(await admin.locator('table tbody tr').first().innerText(), /756\.63/);
  await admin.screenshot({ path: `${SHOTS}/receivables-ar.png` });
});

test('supplier invoice and a payment approved by a second person', async () => {
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/supplier-invoices`);
    await p.getByRole('button', { name: 'تسجيل فاتورة مورد' }).click();
    const d = dlg(p);
    await d.getByLabel('رقم فاتورة المورد').fill('TF-2026-0412');
    await d.getByLabel('المجموع قبل الخصم').fill('600');
    assert.equal(await d.getByLabel('ضريبة القيمة المضافة').inputValue(), '90.00');
    await d.getByRole('button', { name: 'حفظ' }).click();
    await p.waitForURL(/\/supplier-invoices\/[0-9a-f-]{36}$/);
    ids.si = p.url().split('/').pop();
    assert.equal(await p.getByRole('button', { name: 'اعتماد للدفع' }).count(), 0);
  });
  await as(EXEC, async (p) => {
    await p.goto(`${BASE}/supplier-invoices/${ids.si}`);
    await p.getByRole('button', { name: 'اعتماد للدفع' }).click();
    await dlg(p).getByRole('button', { name: 'اعتماد للدفع' }).click();
    await p.locator('.page-header .badge', { hasText: 'معتمدة' }).waitFor();
  });
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/supplier-invoices/${ids.si}`);
    await p.getByRole('button', { name: 'طلب دفعة' }).click();
    await dlg(p).getByRole('button', { name: 'طلب دفعة' }).click();
    await p.locator('tr[data-payment] .badge', { hasText: 'بانتظار الاعتماد' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'اعتماد الدفعة' }).count(), 0);
  });
  await as(EXEC, async (p) => {
    await p.goto(`${BASE}/`);
    await p.getByText('دفعات موردين بانتظار اعتمادك').waitFor();
    await p.goto(`${BASE}/supplier-invoices/${ids.si}`);
    await p.getByRole('button', { name: 'اعتماد الدفعة' }).click();
    await dlg(p).getByRole('button', { name: 'اعتماد الدفعة' }).click();
    await p.locator('tr[data-payment] .badge', { hasText: 'معتمدة' }).waitFor();
  });
  await as(ACC, async (p) => {
    await p.goto(`${BASE}/supplier-invoices/${ids.si}`);
    await p.getByRole('button', { name: 'تسجيل التنفيذ' }).click();
    await dlg(p).getByLabel('المرجع').fill('TRX-90031');
    await dlg(p).getByRole('button', { name: 'تسجيل التنفيذ' }).click();
    await p.locator('tr[data-payment] .badge', { hasText: 'مدفوعة' }).waitFor();
    await p.screenshot({ path: `${SHOTS}/supplier-invoice-ar.png` });
  }, { deviceScaleFactor: 2 });
});

test('English receivables', async () => {
  const p = await newPage({ deviceScaleFactor: 2 }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/receivables`);
  await p.getByText('Not overdue').waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  await p.context().close();
});
