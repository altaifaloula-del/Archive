// Phase 4 browser tests: measuring a curtains project end to end (Arabic, units, live calculation,
// diagram, submit/approve/reopen, printable sheet and PDF, mobile).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`;
const SAMPLES = `${ROOT}/docs/samples`;
mkdirSync(SAMPLES, { recursive: true });
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@measure.example.test', SURVEYOR = 'surveyor@measure.example.test';

let browser, surveyor, projectId;

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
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
const openTab = async (p) => { await p.goto(`${BASE}/projects/${projectId}`); await p.getByRole('tab', { name: 'القياسات' }).click(); await p.locator('.measure-status').waitFor(); };
const dlg = (p) => p.locator('dialog[open]');

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر السالم', '--company', 'مؤسسة ستائر السالم',
    '--email', ADMIN, '--name', 'نورة السالم', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  const admin = await newPage();
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  await apiCall(admin, 'POST', '/users', { email: SURVEYOR, fullName: 'فهد المسّاح', initialPassword: PW,
    role: { roleId: roles.find((r) => r.key === 'surveyor').id, scopeType: 'tenant' } });
  const types = await apiCall(admin, 'GET', '/project-types');
  const branches = await apiCall(admin, 'GET', '/branches');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'فيلا السالم — حي النرجس', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: branches[0].id, customFields: { default_fullness_ratio: 2.5 } })).id;
  await admin.context().close();
  surveyor = await newPage({ deviceScaleFactor: 2 });
  await login(surveyor, SURVEYOR);
});
after(async () => { await browser.close(); });

test('the surveyor builds site → floor → room; the room area is calculated', async () => {
  await openTab(surveyor);
  await surveyor.getByText('لا توجد قياسات بعد').waitFor();
  await surveyor.getByRole('button', { name: 'إضافة موقع' }).click();
  await dlg(surveyor).getByLabel('الاسم').fill('فيلا السالم');
  await dlg(surveyor).getByRole('button', { name: 'حفظ' }).click();
  await surveyor.getByRole('button', { name: 'إضافة طابق' }).click();
  await dlg(surveyor).getByLabel('الاسم').fill('الدور الأرضي');
  await dlg(surveyor).getByRole('button', { name: 'حفظ' }).click();
  await surveyor.getByRole('button', { name: 'إضافة غرفة' }).click();
  await dlg(surveyor).getByLabel('الاسم').fill('المجلس');
  await dlg(surveyor).getByLabel(/ارتفاع السقف/).fill('٣٢٠');
  await dlg(surveyor).getByLabel(/طول الغرفة/).fill('500');
  await dlg(surveyor).getByLabel(/عرض الغرفة/).fill('400');
  await dlg(surveyor).getByRole('button', { name: 'حفظ' }).click();
  await surveyor.locator('.room-block', { hasText: 'المجلس' }).getByText('المساحة 20.00 م٢').waitFor();
});

test('adding a curtain: Arabic digits, live calculation with the project fullness, diagram, then saved', async () => {
  await surveyor.locator('.room-block', { hasText: 'المجلس' }).getByRole('button', { name: 'إضافة فتحة' }).click();
  const d = dlg(surveyor);
  await d.getByLabel('اسم الفتحة').fill('النافذة الرئيسية');
  await d.getByRole('textbox', { name: /^العرض/ }).fill('٢٠٠');
  await d.getByText('= 2000 مم').waitFor();
  await d.getByRole('textbox', { name: /^الارتفاع/ }).fill('150');
  await d.getByLabel('التركيب').selectOption({ label: 'جدار' });
  await d.getByLabel('طول الستارة').selectOption({ label: 'حتى الأرض' });
  await d.locator('[data-issue=track_height_required]').waitFor();
  assert.equal(await d.getByRole('button', { name: 'حفظ' }).isDisabled(), true, 'cannot save an impossible measurement');
  await d.getByLabel(/ارتفاع السكة من الأرض/).fill('270');
  // Live results from the shared engine (project fullness 2.5): track 230 cm, 4 widths, 12.16 m → order 12.8 m
  await d.locator('[data-result=m_track_width]', { hasText: '230 سم' }).waitFor();
  assert.match(await d.locator('[data-result=m_widths]').textContent(), /^4/);
  assert.match(await d.locator('[data-result=m_fabric_order]').textContent(), /12\.8/);
  assert.equal(await d.locator('svg.opening-diagram').count(), 1);
  assert.match(await d.locator('svg.opening-diagram').getAttribute('aria-label'), /العرض 200 سم/);
  await surveyor.screenshot({ path: `${SHOTS}/measure-editor-ar.png` });
  await d.getByRole('button', { name: 'حفظ' }).click();
  const row = surveyor.locator('tr[data-opening="النافذة الرئيسية"]');
  await row.waitFor();
  assert.match(await row.textContent(), /230 سم/);
  assert.match(await row.textContent(), /12\.8/);
});

test('a roller blind measured in inches (fractions) is converted to millimetres', async () => {
  await surveyor.locator('.room-block', { hasText: 'المجلس' }).getByRole('button', { name: 'إضافة فتحة' }).click();
  const d = dlg(surveyor);
  await d.getByLabel('اسم الفتحة').fill('نوافذ جانبية');
  await d.getByLabel('وحدة الإدخال').selectOption({ label: 'إنش' });
  await d.getByLabel('المنتج').selectOption({ label: 'ستارة رول' });
  await d.getByRole('textbox', { name: /^العرض/ }).fill('39 3/8');
  await d.getByText('= 1000 مم').waitFor();
  await d.getByRole('textbox', { name: /^الارتفاع/ }).fill('59 1/16');
  await d.getByText('= 1500 مم').waitFor();
  await d.getByLabel('التركيب').selectOption({ label: 'داخل الفتحة' });
  await d.getByLabel(/العدد/).fill('2');
  await d.getByRole('button', { name: 'حفظ' }).click();
  await surveyor.locator('tr[data-opening="نوافذ جانبية"]').waitFor();
  // Back to centimetres for the rest of the run.
  await surveyor.evaluate(() => localStorage.setItem('sp.measure.unit', 'cm'));
  await openTab(surveyor);
  assert.match(await surveyor.locator('tr[data-opening="نوافذ جانبية"]').textContent(), /100 × 150/);
  assert.match(await surveyor.locator('.kpi', { hasText: 'مساحة الرول' }).textContent(), /2\.97/, '2 × 0.99 m × 1.5 m');
});

test('submitting locks the measurements; the surveyor cannot approve', async () => {
  await surveyor.getByRole('button', { name: 'إرسال للاعتماد' }).click();
  await dlg(surveyor).getByLabel(/ملاحظة/).fill('تم القياس بحضور العميل');
  await dlg(surveyor).getByRole('button', { name: 'تأكيد' }).click();
  await surveyor.locator('.measure-status .badge', { hasText: 'بانتظار الاعتماد' }).waitFor();
  assert.equal(await surveyor.getByRole('button', { name: 'إضافة فتحة' }).count(), 0);
  assert.equal(await surveyor.getByRole('button', { name: 'اعتماد القياسات' }).count(), 0);
  // Opening an opening is read-only now.
  await surveyor.locator('tr[data-opening="النافذة الرئيسية"]').getByRole('button', { name: 'التفاصيل' }).click();
  assert.equal(await dlg(surveyor).getByLabel('اسم الفتحة').isDisabled(), true);
  assert.equal(await dlg(surveyor).getByRole('button', { name: 'حفظ' }).count(), 0);
  await dlg(surveyor).getByRole('button', { name: 'إلغاء' }).click();
  await surveyor.screenshot({ path: `${SHOTS}/measure-tab-ar.png` });
});

test('the manager approves; the printable sheet and a PDF are produced', async () => {
  const admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  await openTab(admin);
  await admin.getByRole('button', { name: 'اعتماد القياسات' }).click();
  await dlg(admin).getByRole('button', { name: 'تأكيد' }).click();
  await admin.locator('.measure-status .badge', { hasText: 'معتمدة' }).waitFor();
  await admin.getByText('اعتمدها: نورة السالم').waitFor();

  await admin.getByRole('link', { name: 'تقرير القياسات' }).click();
  await admin.locator('.sheet-opening').first().waitFor();
  assert.equal(await admin.locator('.sheet-opening').count(), 2);
  assert.equal(await admin.locator('.sheet-opening svg.opening-diagram').count(), 2);
  assert.match(await admin.locator('.sheet-facts').textContent(), /معتمدة/);
  await admin.setViewportSize({ width: 900, height: 1270 });
  await admin.screenshot({ path: `${SHOTS}/measure-sheet-ar.png`, fullPage: true });
  await admin.emulateMedia({ media: 'print' });
  assert.equal(await admin.locator('.sidebar').isVisible(), false, 'shell hidden when printing');
  await admin.pdf({ path: `${SAMPLES}/measurement-sheet-ar.pdf`, format: 'A4', printBackground: true });
  assert.ok(statSync(`${SAMPLES}/measurement-sheet-ar.pdf`).size > 20_000);
  await admin.context().close();
});

test('reopening starts version 2 and the opening history shows every change', async () => {
  const admin = await newPage();
  await login(admin, ADMIN);
  await openTab(admin);
  await admin.getByRole('button', { name: 'إعادة فتح القياسات' }).click();
  await dlg(admin).getByRole('button', { name: 'تأكيد' }).click();
  await admin.locator('.measure-status', { hasText: 'الإصدار 2' }).waitFor();
  await admin.locator('.measure-status .badge', { hasText: 'مسودة' }).waitFor();
  await admin.getByText('الاعتمادات السابقة').waitFor();

  await admin.locator('tr[data-opening="النافذة الرئيسية"]').getByRole('button', { name: 'تعديل', exact: true }).click();
  await dlg(admin).getByRole('textbox', { name: /^العرض/ }).fill('210');
  await dlg(admin).getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('tr[data-opening="النافذة الرئيسية"]', { hasText: '210 × 150' }).waitFor();
  await admin.locator('tr[data-opening="النافذة الرئيسية"]').getByRole('button', { name: 'سجل التعديلات' }).click();
  const items = dlg(admin).locator('.timeline > li');
  await items.first().waitFor();
  assert.equal(await items.count(), 2);
  assert.match(await items.first().textContent(), /width_mm: 2000 → 2100/);
  assert.match(await items.first().textContent(), /نورة السالم/);
  assert.match(await items.last().textContent(), /فهد المسّاح/);
  await admin.context().close();
});

test('mobile: the measurements tab and the editor fit the phone', async () => {
  const p = await newPage({ ...devices['iPhone 13'] });
  await p.context().addCookies([{ name: 'sp_locale', value: 'ar', url: BASE }]);
  await login(p, SURVEYOR);
  await openTab(p);
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  assert.ok(await fits(), 'tab');
  await p.locator('.room-block', { hasText: 'المجلس' }).getByRole('button', { name: 'إضافة فتحة' }).click();
  await dlg(p).getByRole('textbox', { name: /^العرض/ }).fill('180');
  await dlg(p).getByRole('textbox', { name: /^الارتفاع/ }).fill('140');
  await dlg(p).getByLabel(/ارتفاع السكة من الأرض/).fill('270');
  await dlg(p).locator('svg.opening-diagram').waitFor();
  assert.match(await dlg(p).getByTestId('calc-sticky').textContent(), /كمية الطلب/);
  const box = await dlg(p).boundingBox();
  assert.ok(box.width <= p.viewportSize().width, 'dialog within the screen');
  await p.screenshot({ path: `${SHOTS}/mobile-measure-ar.png` });
  await p.context().close();
});
