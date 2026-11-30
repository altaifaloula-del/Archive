// Phase 6 browser tests: quotation built from approved measurements, live totals, lines, approval workflow,
// cost visibility, the bilingual printable quotation (PDF sample), acceptance, pricing settings, English + mobile.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { quoteTotals } = require('../packages/measure/dist/pricing.js');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`, SAMPLES = `${ROOT}/docs/samples`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@quotes.example.test', DESIGNER = 'designer@quotes.example.test';

let browser, admin, projectId, quoteId;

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
const money = (s) => Number(s.match(/\d[\d,]*(\.\d+)?/)[0].replace(/,/g, ''));

before(async () => {
  mkdirSync(SAMPLES, { recursive: true });
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'دار الستائر الفاخرة', '--company', 'مؤسسة دار الستائر الفاخرة',
    '--email', ADMIN, '--name', 'نورة القحطاني', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  await apiCall(admin, 'POST', '/users', { email: DESIGNER, fullName: 'هند المصممة', initialPassword: PW, role: { roleId: roles.find((r) => r.key === 'designer').id, scopeType: 'tenant' } });
  const cat = Object.fromEntries((await apiCall(admin, 'GET', '/item-categories')).map((c) => [c.key, c.id]));
  const item = (b) => apiCall(admin, 'POST', '/items', b).then((r) => r.id);
  const velvet = await item({ categoryId: cat.curtain_fabric, sku: 'VEL-201', nameAr: 'مخمل ملكي كحلي', unit: 'm', salePrice: 95, costPrice: 52, fabricWidthMm: 1400 });
  const lining = await item({ categoryId: cat.lining, sku: 'LIN-201', nameAr: 'بطانة بلاك آوت', unit: 'm', salePrice: 30, costPrice: 14, fabricWidthMm: 2800, liningType: 'blackout' });
  const track = await item({ categoryId: cat.track, sku: 'TRK-201', nameAr: 'سكة ألمنيوم مزدوجة', unit: 'm', salePrice: 45, costPrice: 25 });
  const blind = await item({ categoryId: cat.blind_fabric, sku: 'RB-201', nameAr: 'رول عازل رمادي', unit: 'm2', salePrice: 120, costPrice: 70, fabricWidthMm: 2500 });
  await item({ categoryId: cat.motor, sku: 'MOT-201', nameAr: 'محرك ستارة ذكي', unit: 'each', salePrice: 650, costPrice: 410 });
  const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'عبدالله الشهري', phone: '+966551234567', vatNumber: '310123456700003' })).id;
  const types = await apiCall(admin, 'GET', '/project-types');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'فيلا الشهري — حي الملقا', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: (await apiCall(admin, 'GET', '/branches'))[0].id, clientContactId: client, siteCity: 'الرياض' })).id;
  const site = (await apiCall(admin, 'POST', `/projects/${projectId}/sites`, { name: 'الفيلا' })).id;
  const floor = (await apiCall(admin, 'POST', `/sites/${site}/floors`, { name: 'الدور الأرضي' })).id;
  const majlis = (await apiCall(admin, 'POST', `/floors/${floor}/rooms`, { name: 'مجلس الرجال' })).id;
  const bedroom = (await apiCall(admin, 'POST', `/floors/${floor}/rooms`, { name: 'غرفة النوم الرئيسية' })).id;
  await apiCall(admin, 'POST', `/rooms/${majlis}/openings`, { label: 'النافذة الرئيسية', product: 'curtain', widthMm: 3200, heightMm: 1800, mount: 'wall',
    lengthType: 'floor', trackHeightMm: 2800, fabricItemId: velvet, liningItemId: lining, trackItemId: track });
  await apiCall(admin, 'POST', `/rooms/${bedroom}/openings`, { label: 'نوافذ الغرفة', product: 'roller_blind', widthMm: 1200, heightMm: 1600, mount: 'recess', quantity: 2, fabricItemId: blind });
  await apiCall(admin, 'POST', `/projects/${projectId}/measurements/submit`, {});
  await apiCall(admin, 'POST', `/projects/${projectId}/measurements/approve`, {});
});
after(async () => { await browser.close(); });

test('build a quotation from the approved measurements', async () => {
  await admin.goto(`${BASE}/projects/${projectId}`);
  await admin.getByRole('tab', { name: 'عروض الأسعار' }).click();
  await admin.getByText('لا توجد عروض أسعار بعد.').waitFor();
  await admin.getByRole('button', { name: 'عرض من القياسات المعتمدة' }).click();
  await admin.waitForURL(/\/quotations\/[0-9a-f-]{36}$/);
  quoteId = admin.url().split('/').pop();
  await admin.locator('.quote-group', { hasText: 'الدور الأرضي — مجلس الرجال' }).waitFor();
  await admin.locator('.quote-group', { hasText: 'الدور الأرضي — غرفة النوم الرئيسية' }).waitFor();
  assert.equal(await admin.locator('tr[data-line]').count(), 9);
  const q = await apiCall(admin, 'GET', `/quotations/${quoteId}`);
  assert.equal(money(await admin.getByTestId('grand-total').innerText()), Number(q.version.total));
  assert.equal(await admin.getByTestId('margin').innerText(), `${Number(q.version.margin_pct)}%`);
  await admin.screenshot({ path: `${SHOTS}/quote-editor-ar.png` });
});

test('totals update while typing and are saved on blur', async () => {
  const disc = admin.getByLabel('خصم إجمالي %');
  await disc.fill('10');
  const lines = (await apiCall(admin, 'GET', `/quotations/${quoteId}`)).lines
    .map((l) => ({ quantity: l.quantity, unitPrice: l.unit_price, discountPct: l.discount_pct, vatRate: l.vat_rate, unitCost: l.unit_cost }));
  const expect = quoteTotals(lines, '10');
  assert.equal(money(await admin.getByTestId('grand-total').innerText()), Number(expect.total), 'live, before saving');
  await disc.blur();
  await admin.getByText('تم الحفظ').first().waitFor();
  assert.equal((await apiCall(admin, 'GET', `/quotations/${quoteId}`)).version.total, expect.total, 'server agrees');

  // Edit the installation price of the curtain on its line.
  const row = admin.locator('tr[data-desc="النافذة الرئيسية — تركيب"]');
  await row.getByLabel('سعر الوحدة').fill('80');
  await row.getByLabel('سعر الوحدة').blur();
  await row.locator('td strong', { hasText: '80' }).waitFor();
});

test('add a catalogue line (motor) from the search', async () => {
  await admin.getByRole('button', { name: 'إضافة بند' }).click();
  const d = dlg(admin);
  await d.getByLabel('صنف من الكتالوج (اختياري)').pressSequentially('MOT');
  await d.locator('datalist#item-hits option[value="MOT-201"]').waitFor({ state: 'attached' });
  await d.getByLabel('صنف من الكتالوج (اختياري)').fill('MOT-201');
  await assert.doesNotReject(async () => { if ((await d.getByLabel('البيان').inputValue()) !== 'محرك ستارة ذكي (MOT-201)') throw new Error('not filled'); });
  assert.equal(await d.getByLabel('سعر الوحدة').inputValue(), '650.00');
  await d.getByLabel('المجموعة').fill('الدور الأرضي — مجلس الرجال');
  await d.getByRole('button', { name: 'إضافة', exact: true }).click();
  await admin.locator('tr[data-desc="محرك ستارة ذكي (MOT-201)"]').waitFor();
  assert.equal(await admin.locator('tr[data-line]').count(), 10);
});

test('a designer sees prices without cost or margin', async () => {
  const p = await newPage();
  await login(p, DESIGNER);
  await p.goto(`${BASE}/quotations/${quoteId}`);
  await p.getByTestId('grand-total').waitFor();
  assert.equal(await p.getByText('تكلفة الوحدة').count(), 0);
  assert.equal(await p.getByTestId('margin').count(), 0);
  assert.equal(await p.getByRole('button', { name: 'إضافة بند' }).count(), 0, 'view only');
  assert.equal(await p.locator('tr[data-line] input').count(), 0);
  await p.context().close();
});

test('submit, approve, send — then the bilingual printable quotation', async () => {
  for (const [label, confirm] of [['إرسال للاعتماد', 'إرسال للاعتماد'], ['اعتماد داخلي', 'اعتماد داخلي'], ['تسجيل الإرسال للعميل', 'تسجيل الإرسال للعميل']]) {
    await admin.locator('.page-header').getByRole('button', { name: label }).click();
    await dlg(admin).getByRole('button', { name: confirm }).click();
    await dlg(admin).waitFor({ state: 'detached' });
  }
  await admin.locator('.page-header .badge', { hasText: 'مرسل للعميل' }).waitFor();
  await admin.getByText(/هذا الإصدار مقفل/).waitFor();
  assert.equal(await admin.locator('tr[data-line] input').count(), 0, 'locked');

  await admin.getByRole('link', { name: 'طباعة / PDF' }).click();
  await admin.getByTestId('print-total').waitFor();
  const q = await apiCall(admin, 'GET', `/quotations/${quoteId}`);
  assert.equal(money(await admin.getByTestId('print-total').innerText()), Number(q.version.total));
  const words = await admin.getByTestId('words-ar').innerText();
  assert.match(words, /^فقط .+ ريال سعودي .* لا غير$/);
  assert.match(await admin.getByTestId('words-en').innerText(), /^[A-Z][a-z].+ Saudi riyals? .*only$/);
  await admin.locator('.quote-qr svg').waitFor();
  assert.equal(await admin.locator('.watermark').count(), 0, 'approved quotations print without the draft mark');
  assert.ok(await admin.getByText('310123456700003').isVisible(), 'client VAT number');
  await admin.screenshot({ path: `${SHOTS}/quote-print-ar.png`, fullPage: true });
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/quotation-ar-en.pdf`, format: 'A4', printBackground: true });
  await admin.emulateMedia({ media: 'screen' });
});

test('client acceptance sets the budget and moves the stage', async () => {
  await admin.goto(`${BASE}/quotations/${quoteId}`);
  await admin.locator('.page-header').getByRole('button', { name: 'قبول العميل' }).click();
  await dlg(admin).getByText(/ميزانية المشروع/).waitFor();
  await dlg(admin).getByLabel('ملاحظة').fill('وافق العميل وسدّد الدفعة المقدمة');
  await dlg(admin).getByRole('button', { name: 'قبول العميل' }).click();
  await admin.locator('.page-header .badge', { hasText: 'مقبول' }).waitFor();
  const total = (await apiCall(admin, 'GET', `/quotations/${quoteId}`)).version.total;
  const p = await apiCall(admin, 'GET', `/projects/${projectId}`);
  assert.equal(p.budget, total);
  assert.equal(p.stage_key, 'client_approval');
  assert.equal(await admin.getByRole('button', { name: 'إصدار جديد' }).count(), 0, 'accepted is final');
});

test('revise: a new version from a sent quotation, old one superseded', async () => {
  const other = (await apiCall(admin, 'POST', `/projects/${projectId}/quotations`, { title: 'عرض تجديد الستائر' })).id;
  const v = (await apiCall(admin, 'GET', `/quotations/${other}`)).version.id;
  await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'service', description: 'غسيل وكي الستائر', quantity: 12, unit: 'm', unitPrice: 15 });
  for (const a of ['submit', 'approve', 'send']) await apiCall(admin, 'POST', `/quotation-versions/${v}/${a}`, {});
  await admin.goto(`${BASE}/quotations/${other}`);
  await admin.getByRole('button', { name: 'إصدار جديد' }).click();
  await admin.locator('.version-list li', { hasText: 'مستبدل بإصدار أحدث' }).waitFor();
  await admin.locator('.page-header .badge', { hasText: 'مسودة' }).waitFor();
  assert.equal(await admin.locator('tr[data-line] input').count() > 0, true, 'the new draft is editable');
  await admin.locator('.version-list').getByRole('button', { name: 'الإصدار 1' }).click();
  await admin.getByText(/هذا الإصدار مقفل/).waitFor();
});

test('quotation list across projects and dashboard counters', async () => {
  await admin.goto(`${BASE}/quotations`);
  await admin.locator('table tbody tr').first().waitFor();
  assert.equal(await admin.locator('table tbody tr').count(), 2);
  await admin.getByLabel('الحالة').selectOption('accepted');
  await admin.waitForURL(/status=accepted/);
  // Wait for the filtered list (the unfiltered rows disappear while it loads).
  for (let i = 0; i < 50 && (await admin.locator('table tbody tr').count()) !== 1; i++) await admin.waitForTimeout(100);
  assert.equal(await admin.locator('table tbody tr').count(), 1);
  await admin.locator('table tbody tr .badge', { hasText: 'مقبول' }).waitFor();
  await admin.screenshot({ path: `${SHOTS}/quotes-list-ar.png` });
  await admin.goto(`${BASE}/`);
  await admin.getByText('عروض بانتظار الاعتماد').waitFor();
});

test('pricing settings change the next quotation', async () => {
  await admin.goto(`${BASE}/settings/pricing`);
  await admin.getByLabel('تفصيل وخياطة الستائر (لكل متر سكة) — السعر').fill('42');
  await admin.getByLabel('النقل (مرة لكل عرض، 0 = بدون) — السعر').fill('0');
  await admin.getByRole('button', { name: 'حفظ' }).click();
  await admin.getByText('تم الحفظ').waitFor();
  await admin.screenshot({ path: `${SHOTS}/pricing-settings-ar.png` });
  const s = await apiCall(admin, 'GET', '/pricing-settings');
  assert.deepEqual([s.tailoringPricePerMetre, s.transportPrice], [42, 0]);
  const q = await apiCall(admin, 'POST', `/projects/${projectId}/quotations/from-measurements`, {});
  const d = await apiCall(admin, 'GET', `/quotations/${q.id}`);
  assert.equal(d.lines.find((l) => /تفصيل/.test(l.description)).unit_price, '42.00');
  assert.ok(!d.lines.some((l) => l.kind === 'transport'));
});

test('English and mobile', async () => {
  const p = await newPage({ deviceScaleFactor: 2 }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/quotations/${quoteId}`);
  await p.locator('dt.grand', { hasText: 'Total incl. VAT' }).waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  await p.locator('.page-header .badge', { hasText: 'Accepted' }).waitFor();
  await p.screenshot({ path: `${SHOTS}/quote-editor-en.png` });
  await p.context().close();

  const m = await newPage({ ...devices['iPhone 13'] });
  await login(m, ADMIN);
  await m.goto(`${BASE}/quotations/${quoteId}`);
  await m.getByTestId('grand-total').waitFor();
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - screen.width);
  assert.ok(overflow <= 1, `no horizontal page scroll (${overflow}px)`);
  await m.screenshot({ path: `${SHOTS}/quote-mobile-ar.png` });
  await m.context().close();
});
