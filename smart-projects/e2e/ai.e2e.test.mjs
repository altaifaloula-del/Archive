// Phase 11 browser tests: the AI advisory council. A consultation over real records, findings with evidence,
// the registry of 15 advisors, the approval inbox (a reorder becomes a DRAFT purchase order only when a person
// approves; a person without the needed permission cannot), the project's Advisor tab with memory, the dashboard.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@council.example.test', EXEC = 'ceo@council.example.test';
const day = (o) => new Date(Date.now() + 3 * 3600_000 + o * 86400_000).toISOString().slice(0, 10);

let browser, admin, ids = {};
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

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الريادة', '--company', 'مؤسسة ستائر الريادة',
    '--email', ADMIN, '--name', 'خالد الدوسري', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  await apiCall(admin, 'POST', '/users', { email: EXEC, fullName: 'فهد المدير التنفيذي', initialPassword: PW, role: { roleId: roles.find((r) => r.key === 'executive').id, scopeType: 'tenant' } });
  const branch = (await apiCall(admin, 'GET', '/branches'))[0].id;
  const type = (await apiCall(admin, 'GET', '/project-types')).find((t) => t.key === 'curtains_furnishings').id;
  const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'هيا القحطاني' })).id;
  const supplier = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'مصنع السكك الوطني' })).id;
  ids.project = (await apiCall(admin, 'POST', '/projects', { name: 'قصر القحطاني — حي الملقا', projectTypeId: type, branchId: branch, clientContactId: client, dueDate: day(-20) })).id;
  const q = (await apiCall(admin, 'POST', `/projects/${ids.project}/quotations`, { title: 'ستائر القصر' })).id;
  const v = (await apiCall(admin, 'GET', `/quotations/${q}`)).version.id;
  await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'material', description: 'مخمل إيطالي', quantity: '40', unit: 'm', unitPrice: '120', unitCost: '108' });
  await apiCall(admin, 'POST', `/quotation-versions/${v}/submit`, {});
  const cat = Object.fromEntries((await apiCall(admin, 'GET', '/item-categories')).map((c) => [c.key, c.id]));
  const item = (await apiCall(admin, 'POST', '/items', { categoryId: cat.track, sku: 'TRK-R1', nameAr: 'سكة ألمنيوم ثقيلة', unit: 'm', salePrice: 55, costPrice: 30, supplierContactId: supplier })).id;
  const wh = (await apiCall(admin, 'POST', '/warehouses', { branchId: branch, code: 'MAIN', name: 'المستودع الرئيسي' })).id;
  await apiCall(admin, 'POST', '/stock/count', { warehouseId: wh, note: 'رصيد افتتاحي', lines: [{ itemId: item, countedQty: '4', unitCost: '30' }] });
  await apiCall(admin, 'PUT', '/stock/min-qty', { itemId: item, warehouseId: wh, minQty: '20' });
});
after(async () => { await browser.close(); });

test('consulting the council: an executive summary and findings with their evidence', async () => {
  await admin.goto(`${BASE}/ai`);
  await admin.getByText('لم تُطلب استشارة بعد.').waitFor();
  await admin.getByRole('button', { name: 'استشارة المجلس' }).click();
  await admin.getByTestId('run-summary').waitFor();
  assert.match(await admin.getByTestId('run-summary').textContent(), /مستشارين البيانات المتاحة لك فوجدوا \d+ ملاحظة/);
  assert.equal(await admin.getByTestId('run-summary').locator('[role=alert], .alert').count(), 0, 'no rule failed');
  for (const rule of ['pm_project_overdue', 'ep_low_margin', 'inv_low_stock']) await admin.locator(`.finding[data-rule="${rule}"]`).waitFor();
  const overdue = admin.locator('.finding[data-rule="pm_project_overdue"]');
  await overdue.getByText('حرجة').waitFor();
  await overdue.getByText('الأدلة').click();
  await overdue.getByText('days late').waitFor();
  assert.equal((await overdue.locator('dd').first().textContent()).trim(), day(-20));
  await admin.locator('.finding[data-rule="inv_low_stock"]').getByText('أمر شراء مسودة لإعادة الطلب').waitFor();
  await admin.screenshot({ path: `${SHOTS}/50-ai-council.png`, fullPage: true });
});

test('the registry: 15 advisors with role, skills, read tools and rules; what they may never do', async () => {
  await admin.goto(`${BASE}/ai`);
  await admin.getByRole('tab', { name: 'المستشارون' }).click();
  await admin.locator('.agent').first().waitFor();
  assert.equal(await admin.locator('.agent').count(), 15);
  await admin.getByText('كبير المستشارين (المنسّق)').waitFor();
  await admin.getByText('close_project').waitFor();
  await admin.getByText('execute_payment').waitFor();
  await admin.screenshot({ path: `${SHOTS}/51-ai-agents.png`, fullPage: true });
});

test('approvals: a person without the permission cannot execute; the approver gets a DRAFT purchase order', async () => {
  const e = await newPage();
  await login(e, EXEC);
  await e.goto(`${BASE}/approvals`);
  const task = e.locator('.finding', { hasText: 'إنشاء مهمة متابعة' });
  await task.getByText('لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء').waitFor();
  await e.context().close();

  await admin.goto(`${BASE}/approvals`);
  const po = admin.locator('.finding', { hasText: 'أمر شراء مسودة لإعادة الطلب' });
  await po.getByRole('button', { name: 'اعتماد وتنفيذ' }).click();
  await dlg(admin).getByRole('button', { name: 'اعتماد وتنفيذ' }).click();
  await admin.getByRole('tab', { name: 'نُفّذ' }).click();
  await admin.locator('.finding', { hasText: 'أمر شراء مسودة لإعادة الطلب' }).getByRole('link', { name: /النتيجة/ }).click();
  await admin.waitForURL(/\/purchase-orders\//);
  await admin.getByText('مسودة').first().waitFor();
  const poId = admin.url().split('/').pop();
  const d = await apiCall(admin, 'GET', `/purchase-orders/${poId}`);
  assert.equal(d.po.status, 'draft');
  assert.equal(Number(d.lines[0].quantity), 36);                     // 2 × 20 − 4

  await admin.goto(`${BASE}/approvals`);
  const t = admin.locator('.finding', { hasText: 'إنشاء مهمة متابعة' });
  await t.getByRole('button', { name: 'رفض' }).click();
  await dlg(admin).getByLabel('سبب الرفض').fill('الموعد الجديد متفق عليه مع العميلة');
  await dlg(admin).getByRole('button', { name: 'رفض' }).click();
  await admin.getByText('لا توجد طلبات.').waitFor();
  await admin.getByRole('tab', { name: 'مرفوض' }).click();
  await admin.getByText(/الموعد الجديد متفق عليه/).waitFor();
  await admin.screenshot({ path: `${SHOTS}/52-approvals.png`, fullPage: true });
});

test('the project Advisor tab: dismiss with memory, leave a note, consult on the project', async () => {
  await admin.goto(`${BASE}/projects/${ids.project}`);
  await admin.getByRole('tab', { name: 'المستشار' }).click();
  const margin = admin.locator('.finding[data-rule="ep_low_margin"]');
  await margin.getByRole('button', { name: 'تجاهل' }).click();
  await dlg(admin).getByLabel('السبب (اختياري)').fill('سعر خاص متفق عليه مع الإدارة');
  await dlg(admin).getByRole('button', { name: 'تجاهل' }).click();
  await margin.waitFor({ state: 'detached' });
  await admin.getByLabel('إضافة ملاحظة').fill('العميلة تفضّل التواصل بعد العصر');
  await admin.getByRole('button', { name: 'إضافة ملاحظة' }).click();
  await admin.getByText('العميلة تفضّل التواصل بعد العصر').waitFor();
  await admin.getByRole('button', { name: 'استشارة المجلس لهذا المشروع' }).click();
  await admin.getByTestId('run-summary').waitFor();
  await admin.locator('.finding[data-rule="pm_project_overdue"]').waitFor();
  assert.equal(await admin.locator('.finding[data-rule="ep_low_margin"]').count(), 0, 'a dismissed finding stays dismissed');
  await admin.screenshot({ path: `${SHOTS}/53-project-advisor.png`, fullPage: true });
});

test('dashboard card; English (LTR) on a phone', async () => {
  await admin.goto(`${BASE}/`);
  await admin.getByText('ملاحظات حرجة من المجلس').waitFor();
  const p = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/ai`);
  await p.getByRole('heading', { name: 'AI advisory council' }).waitFor();
  await p.locator('.finding').first().waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `no horizontal scroll (${overflow})`);
  await p.screenshot({ path: `${SHOTS}/54-ai-mobile-en.png` });
  await p.context().close();
});
