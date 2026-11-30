// Phase 3 browser tests: CRM, a curtains project from inquiry to closing, Kanban, Gantt, assignee rights.
// Uses its own tenant so it does not interfere with web.e2e.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@projects.example.test';
const TECH = 'tech@projects.example.test';
const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date(Date.now() + offset * 86400_000));

let browser, page, projectUrl;

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));
  return p;
}
async function login(p, email, password = PW) {
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(password);
  await p.locator('form button[type=submit]').click();
  await p.locator('.page-header h1').waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const shot = (p, name) => p.screenshot({ path: `${SHOTS}/${name}.png` });

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الفخامة', '--company', 'مؤسسة ستائر الفخامة',
    '--email', ADMIN, '--name', 'سارة المالكي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  page = await newPage({ deviceScaleFactor: 2 });
  await login(page, ADMIN);
  const roles = await apiCall(page, 'GET', '/roles');
  await apiCall(page, 'POST', '/users', { email: TECH, fullName: 'خالد الفني', initialPassword: PW,
    role: { roleId: roles.find((r) => r.key === 'technician').id, scopeType: 'tenant' } });
});
after(async () => { await browser.close(); });

test('CRM: add a customer and log a call with a follow-up', async () => {
  await page.goto(`${BASE}/contacts`);
  await page.getByRole('button', { name: 'إضافة جهة اتصال' }).click();
  const dlg = page.locator('dialog[open]');
  await dlg.getByLabel('الاسم', { exact: true }).fill('م. عبدالله الشهري');
  await dlg.getByLabel('الجوال').fill('0551234567');
  await dlg.getByLabel('المدينة').fill('الرياض');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await page.getByRole('link', { name: 'م. عبدالله الشهري' }).click();
  await page.locator('.page-header h1', { hasText: 'م. عبدالله الشهري' }).waitFor();

  await page.getByLabel('الملخص').fill('اتصل يطلب ستائر بلاك آوت لست غرف ومحركات للصالة');
  await page.getByLabel(/موعد المتابعة/).fill(`${day(1)}T10:00`);
  await page.getByRole('button', { name: 'تسجيل تواصل' }).click();
  await page.locator('.timeline li', { hasText: 'بلاك آوت لست غرف' }).getByRole('button', { name: 'تمت' }).waitFor();
  await shot(page, 'contact-ar');
});

test('create a curtains project for the customer; it starts at "inquiry"', async () => {
  await page.goto(`${BASE}/projects`);
  await page.getByRole('button', { name: 'مشروع جديد' }).click();
  const dlg = page.locator('dialog[open]');
  await dlg.getByLabel('اسم المشروع').fill('فيلا الشهري — ستائر وبلاك آوت');
  assert.match(await dlg.getByLabel('القطاع / نوع المشروع').locator('option:checked').textContent(), /الستائر والمفروشات/);
  await dlg.getByLabel('العميل').selectOption({ label: 'م. عبدالله الشهري' });
  await dlg.getByLabel('مدير المشروع').selectOption({ label: 'سارة المالكي' });
  await dlg.getByLabel('تاريخ البدء').fill(day(-3));
  await dlg.getByLabel('تاريخ التسليم').fill(day(20));
  await dlg.getByLabel(/الميزانية/).fill('48500');
  await dlg.getByRole('button', { name: 'إضافة' }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);
  projectUrl = page.url();
  assert.match(await page.locator('.page-header p').textContent(), new RegExp(`P-${new Date().getFullYear()}-0001`));
  assert.equal((await page.locator('.stepper [aria-current=step] .label').textContent()).trim(), 'استفسار');
  assert.equal(await page.locator('.stepper li').count(), 11);
});

test('move the project to "measuring" with a note; history records it', async () => {
  await page.locator('.stepper button', { hasText: 'القياسات' }).click();
  const dlg = page.locator('dialog[open]');
  await dlg.getByLabel('ملاحظة (اختياري)').fill('موعد القياس يوم الأحد');
  await dlg.getByRole('button', { name: 'تأكيد' }).click();
  await page.locator('.stepper [aria-current=step] .label', { hasText: 'القياسات' }).waitFor();
  assert.equal(await page.locator('.stepper li.done').count(), 2);
  await page.getByRole('tab', { name: 'سجل التغييرات' }).click();
  await page.locator('.timeline li', { hasText: 'موعد القياس يوم الأحد' }).getByText('المرحلة: استفسار ← القياسات').waitFor();
});

test('sector details: options are labelled in Arabic, invalid values are refused, valid ones saved', async () => {
  await page.getByRole('tab', { name: 'نظرة عامة' }).click();
  await page.locator('.chip-toggle', { hasText: 'ستائر' }).first().click();
  await page.locator('.chip-toggle', { hasText: 'بلاك آوت' }).first().click();
  await page.locator('.chip-toggle', { hasText: 'محركات كهربائية' }).click();
  await page.getByLabel('نوع المبنى').selectOption({ label: 'فيلا' });
  await page.getByLabel('عدد الغرف').fill('6');
  await page.getByLabel('نسبة الكشكشة الافتراضية').fill('5');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('.field-error').waitFor();
  await page.getByLabel('نسبة الكشكشة الافتراضية').fill('2.5');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('.alert-success', { hasText: 'تم الحفظ' }).waitFor();
  await page.reload();
  await page.getByRole('tab', { name: 'نظرة عامة' }).click();
  assert.equal(await page.getByLabel('نسبة الكشكشة الافتراضية').inputValue(), '2.5');
  assert.equal(await page.locator('.chip-toggle.on').count(), 3);
  await shot(page, 'project-overview-ar');
});

test('Kanban: add tasks, assign one, drag a card to "in progress"', async () => {
  await page.getByRole('tab', { name: 'لوحة المهام' }).click();
  const add = async (title, extra = {}) => {
    await page.locator('.kcol[data-status=todo] .kadd').click();
    const dlg = page.locator('dialog[open]');
    await dlg.getByLabel('العنوان').fill(title);
    if (extra.assignee) await dlg.getByLabel('المسؤول').selectOption({ label: extra.assignee });
    if (extra.stage) await dlg.getByLabel('المرحلة').selectOption({ label: extra.stage });
    if (extra.start) await dlg.getByLabel('تاريخ البدء').fill(extra.start);
    if (extra.due) await dlg.getByLabel('تاريخ التسليم').fill(extra.due);
    if (extra.hours) await dlg.getByLabel('الساعات التقديرية').fill(extra.hours);
    await dlg.getByRole('button', { name: 'حفظ' }).click();
    await page.locator('.kcard', { hasText: title }).waitFor();
  };
  await add('قياس نوافذ الفيلا', { assignee: 'خالد الفني', stage: 'القياسات', start: day(-1), due: day(1), hours: '3' });
  await add('تفصيل وخياطة الستائر', { stage: 'التفصيل والخياطة', start: day(3), due: day(9), hours: '12' });
  await add('تركيب المحركات والستائر', { assignee: 'خالد الفني', stage: 'التركيب', start: day(11), due: day(13) });
  await add('اعتماد العينات مع العميل', { stage: 'اختيار الأقمشة والعينات' });

  const card = page.locator('.kcard', { hasText: 'قياس نوافذ الفيلا' });
  await card.dragTo(page.locator('.kcol[data-status=in_progress] .kcards'));
  await page.locator('.kcol[data-status=in_progress] .kcard', { hasText: 'قياس نوافذ الفيلا' }).waitFor();
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByRole('tab', { name: 'لوحة المهام' }).click();
  await page.locator('.kcol[data-status=in_progress] .kcard', { hasText: 'قياس نوافذ الفيلا' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.kcol[data-status=todo] .kcard').count(), 3);
  await shot(page, 'project-kanban-ar');
});

test('dependencies and the Gantt timeline run right-to-left in Arabic', async () => {
  await page.locator('.kcard', { hasText: 'تفصيل وخياطة الستائر' }).getByRole('button').first().click();
  const dlg = page.locator('dialog[open]');
  await dlg.getByLabel('إضافة اعتمادية').selectOption({ label: 'قياس نوافذ الفيلا' });
  await dlg.getByRole('button', { name: 'إضافة' }).click();
  await dlg.locator('.chip', { hasText: 'قياس نوافذ الفيلا' }).waitFor();
  await dlg.getByRole('button', { name: 'إلغاء' }).click();

  await page.getByRole('tab', { name: 'الجدول الزمني' }).click();
  await page.locator('.g-bar').first().waitFor();
  assert.equal(await page.locator('.g-bar').count(), 3, 'three dated tasks');
  assert.equal(await page.locator('.chip', { hasText: 'اعتماد العينات مع العميل' }).count(), 1, 'undated task listed separately');
  const x = async (title) => (await page.locator(`.g-row:has(.g-label span:text-is("${title}")) .g-bar`).boundingBox()).x;
  const measure = await x('قياس نوافذ الفيلا'), install = await x('تركيب المحركات والستائر');
  assert.ok(install < measure, `RTL: the later task is further left (${install} < ${measure})`);
  assert.equal(await page.locator('.g-links > path').count(), 1, 'one dependency arrow');
  await shot(page, 'project-gantt-ar');
});

test('the technician updates only their own tasks', async () => {
  const p = await newPage();
  await login(p, TECH);
  await p.goto(`${BASE}/my-tasks`);
  const row = p.locator('.task-list li', { hasText: 'قياس نوافذ الفيلا' });
  await row.waitFor();
  assert.equal(await p.locator('.task-list li').count(), 2, (await p.locator('.task-list li strong').allTextContents()).join(' | '));
  await row.getByRole('combobox').selectOption({ label: 'منجزة' });
  await p.waitForTimeout(500);
  await p.reload();
  assert.equal(await p.locator('.task-list li', { hasText: 'قياس نوافذ الفيلا' }).count(), 0, 'done tasks hidden by default');

  await p.goto(projectUrl);
  await p.locator('.kcard').first().waitFor();
  assert.equal(await p.locator('.kcard', { hasText: 'تركيب المحركات والستائر' }).getAttribute('draggable'), 'true');
  assert.equal(await p.locator('.kcard', { hasText: 'تفصيل وخياطة الستائر' }).getAttribute('draggable'), 'false');
  assert.equal(await p.locator('.kadd').count(), 0, 'cannot add tasks');
  assert.equal(await p.locator('.stepper button:not([disabled])').count(), 0, 'cannot move stages');
  await p.locator('.kcard', { hasText: 'تفصيل وخياطة الستائر' }).getByRole('button').first().click();
  const dlg = p.locator('dialog[open]');
  assert.equal(await dlg.getByRole('button', { name: 'حفظ' }).count(), 0, "no save on someone else's task");
  await dlg.getByRole('button', { name: 'إلغاء' }).click();
  await p.locator('.kcard', { hasText: 'تركيب المحركات والستائر' }).getByRole('button').first().click();
  await p.locator('dialog[open] .alert-info').waitFor();
  assert.equal(await p.locator('dialog[open]').getByLabel('العنوان').isDisabled(), true);
  await p.context().close();
});

test('English: the timeline runs left-to-right', async () => {
  const p = await newPage({ deviceScaleFactor: 2 });
  await p.context().addCookies([{ name: 'sp_locale', value: 'en', url: BASE }]);
  await login(p, ADMIN);
  await p.goto(projectUrl);
  await p.getByRole('tab', { name: 'Timeline' }).click();
  await p.locator('.g-bar').first().waitFor();
  const x = async (title) => (await p.locator(`.g-row:has(.g-label span:text-is("${title}")) .g-bar`).boundingBox()).x;
  assert.ok((await x('تركيب المحركات والستائر')) > (await x('قياس نوافذ الفيلا')), 'LTR: the later task is further right');
  await shot(p, 'project-gantt-en');
  await p.context().close();
});

test('closing the project freezes stages; the dashboard counts it', async () => {
  await page.goto(projectUrl);
  await page.getByRole('button', { name: 'إغلاق المشروع' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'تأكيد' }).click();
  await page.locator('.page-header .badge', { hasText: 'مغلق' }).waitFor();
  assert.equal(await page.locator('.stepper button:not([disabled])').count(), 0);
  await page.getByRole('button', { name: 'إعادة فتح' }).waitFor();
  await page.goto(`${BASE}/`);
  assert.equal(await page.locator('.kpi', { hasText: 'المشاريع النشطة' }).locator('.kpi-value').textContent(), '0');
});

test('mobile: project page scrolls its board and timeline, not the page', async () => {
  const p = await newPage({ ...devices['iPhone 13'] });
  await p.context().addCookies([{ name: 'sp_locale', value: 'ar', url: BASE }]);
  await login(p, ADMIN);
  for (const path of ['/projects', '/contacts', '/my-tasks', new URL(projectUrl).pathname]) {
    await p.goto(`${BASE}${path}`);
    await p.locator('.page-header h1').waitFor();
    for (const tab of path.startsWith('/projects/') ? ['لوحة المهام', 'الجدول الزمني', 'نظرة عامة'] : [null]) {
      if (tab) await p.getByRole('tab', { name: tab }).click();
      const ok = await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      assert.ok(ok, `horizontal page scroll on ${path} ${tab ?? ''}`);
    }
  }
  await p.getByRole('tab', { name: 'لوحة المهام' }).click();
  await shot(p, 'mobile-project-ar');
  await p.context().close();
});
