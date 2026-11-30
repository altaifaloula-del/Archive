// Browser end-to-end tests against the real stack (web → API → PostgreSQL).
// Run through: db/scripts/test-db.sh -- e2e/run.sh
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { totp, base32Decode } = require('../apps/api/dist/common/totp.js');

const BASE = process.env.E2E_BASE;
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const PW = process.env.E2E_PASSWORD;
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), '../docs/screenshots');
mkdirSync(SHOTS, { recursive: true });

let browser, admin, mfaSecret = null, techPassword;

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw new Error(`page error: ${e.message}`); });
  return page;
}

async function login(page, email, password) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('form button[type=submit]').click();
  const otp = page.locator('input[autocomplete=one-time-code]');
  const dash = page.locator('.page-header h1');
  await Promise.race([otp.waitFor(), dash.waitFor()]);
  if (await otp.isVisible()) {
    await otp.fill(totp(base32Decode(mfaSecret)));
    await page.locator('form button[type=submit]').click();
  }
  await dash.waitFor();
}

const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });

before(async () => {
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
});
after(async () => { await browser.close(); });

test('Arabic is the default: right-to-left login page', async () => {
  const p = await newPage();
  await p.goto(`${BASE}/login`);
  assert.equal(await p.getAttribute('html', 'dir'), 'rtl');
  assert.equal(await p.getAttribute('html', 'lang'), 'ar');
  assert.equal((await p.locator('h1').textContent()).trim(), 'تسجيل الدخول');
  await p.locator('input[type=email]').fill(ADMIN);
  await p.locator('input[type=password]').fill('Wrong-Pass-0000');
  await p.locator('form button[type=submit]').click();
  await p.locator('.alert').waitFor();
  assert.match(await p.locator('.alert').textContent(), /غير صحيحة/);
  await p.context().close();
});

test('admin signs in to the Arabic dashboard; sidebar sits on the right', async () => {
  await login(admin, ADMIN, PW);
  assert.match(await admin.locator('.page-header h1').textContent(), /مرحباً/);
  const box = await admin.locator('.sidebar').boundingBox();
  assert.ok(box.x > 1000, `sidebar x=${box.x}`);
  const kpi = (label) => admin.locator('.kpi', { hasText: label }).locator('.kpi-value').textContent();
  assert.equal(await kpi('الشركات'), '1', 'one company from provisioning');
  assert.equal(await kpi('الفروع'), '1', 'one branch from provisioning');
  await admin.getByText('خطوات الإعداد').waitFor();
  await shot(admin, 'dashboard-ar');
});

test('enable the curtains & furnishings sector', async () => {
  await admin.goto(`${BASE}/settings/sectors`);
  const card = admin.locator('.sector', { hasText: 'الستائر والمفروشات' });
  await card.getByRole('button', { name: 'تفعيل القطاع' }).click();
  await card.getByText('مفعّل').waitFor();
  assert.equal(await card.locator('.stages li').count(), 11);
  const row = admin.locator('table tr', { hasText: 'الستائر والمفروشات' });
  assert.deepEqual((await row.locator('td.num').allTextContents()), ['11', '0']);
  await shot(admin, 'sectors-ar');
});

test('company: an invalid VAT number is rejected, a valid one is saved', async () => {
  await admin.goto(`${BASE}/settings/companies`);
  await admin.getByRole('button', { name: 'إضافة شركة' }).click();
  const dlg = admin.locator('dialog[open]');
  await dlg.getByLabel('الاسم بالعربية').fill('شركة الستائر الذهبية - جدة');
  await dlg.getByLabel('الرقم الضريبي').fill('123');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await dlg.locator('.field-error').waitFor();
  await dlg.getByLabel('الرقم الضريبي').fill('310123456700003');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('table tr', { hasText: 'شركة الستائر الذهبية - جدة' }).waitFor();
  assert.equal(await admin.locator('dialog[open]').count(), 0);
});

test('branch is created under a company', async () => {
  await admin.goto(`${BASE}/settings/branches`);
  await admin.getByRole('button', { name: 'إضافة فرع' }).click();
  const dlg = admin.locator('dialog[open]');
  await dlg.getByLabel('الرمز').fill('jed-01');
  await dlg.getByLabel('الاسم بالعربية').fill('فرع جدة');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await admin.locator('table tr', { hasText: 'فرع جدة' }).getByText('JED-01').waitFor();
});

test('invite a technician; the temporary password is shown once', async () => {
  await admin.goto(`${BASE}/settings/users`);
  await admin.getByRole('button', { name: 'دعوة مستخدم' }).first().click();
  const dlg = admin.locator('dialog[open]');
  await dlg.getByLabel('البريد الإلكتروني').fill('tech@curtains.example.test');
  await dlg.getByLabel('الاسم الكامل').fill('فني التركيب');
  await dlg.getByLabel('الدور').selectOption({ label: 'فني' });
  await dlg.locator('button[type=submit]').click();
  techPassword = (await admin.getByTestId('temp-password').textContent()).trim();
  assert.match(techPassword, /^[A-Za-z]{6}-[A-Za-z]{6}-\d{2}$/);
  await admin.locator('dialog[open]').getByRole('button', { name: 'إغلاق' }).first().click();
  await admin.locator('table tr', { hasText: 'tech@curtains.example.test' }).getByText('فني').first().waitFor();
});

test('the technician only sees what the role allows', async () => {
  const p = await newPage();
  await login(p, 'tech@curtains.example.test', techPassword);
  assert.equal(await p.locator('a[href^="/settings"]').count(), 0, 'no settings links');
  await p.locator('.nav-link[href="/my-tasks"]').waitFor();
  assert.equal(await p.locator('a[href="/settings/users"]').count(), 0);
  await p.goto(`${BASE}/settings/users`);
  await p.locator('.alert-danger').waitFor();
  assert.match(await p.locator('.alert-danger').textContent(), /ليست لديك صلاحية/);
  await p.context().close();
});

test('switching to English flips to left-to-right and is remembered', async () => {
  await admin.goto(`${BASE}/`);
  await admin.locator('.topbar').getByRole('button', { name: 'English' }).click();
  await admin.waitForFunction(() => document.documentElement.dir === 'ltr');
  await admin.getByRole('heading', { name: /^Welcome,/ }).waitFor();
  assert.ok((await admin.locator('.sidebar').boundingBox()).x < 10, 'sidebar on the left');
  await admin.reload();
  await admin.getByRole('heading', { name: /^Welcome,/ }).waitFor();
  assert.equal(await admin.getAttribute('html', 'lang'), 'en');
  await admin.goto(`${BASE}/settings/users`);
  await admin.locator('table tr', { hasText: 'tech@curtains.example.test' }).waitFor();
  await shot(admin, 'users-en');
});

test('roles: system roles are read-only, a custom role can be edited', async () => {
  await admin.goto(`${BASE}/settings/roles`);
  await admin.getByRole('option', { name: /Technician/ }).click();
  assert.equal(await admin.locator('.matrix input:not([disabled])').count(), 0);
  await admin.getByRole('button', { name: 'New role' }).click();
  const dlg = admin.locator('dialog[open]');
  await dlg.getByLabel('Arabic name').fill('خياط ستائر');
  await dlg.getByLabel('English name').fill('Curtain tailor');
  await dlg.getByLabel('Identifier').fill('curtain_tailor');
  await dlg.locator('select').selectOption({ label: 'Technician' });
  await dlg.locator('button[type=submit]').click();
  await admin.getByRole('heading', { name: 'Curtain tailor' }).waitFor();
  const approve = admin.getByLabel('Execution — Approve');
  assert.equal(await approve.isChecked(), false);
  await approve.check();
  await admin.getByRole('button', { name: 'Save' }).click();
  await admin.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
  await admin.reload();
  await admin.getByRole('option', { name: /Curtain tailor/ }).click();
  assert.equal(await admin.getByLabel('Execution — Approve').isChecked(), true);
  await shot(admin, 'roles-en');
});

test('audit log records the session’s actions', async () => {
  await admin.goto(`${BASE}/settings/audit`);
  for (const text of ['Signed in', 'Invited', 'Created']) await admin.locator('table').getByText(text).first().waitFor();
});

test('two-step verification can be turned on from the UI and is then required', async () => {
  await admin.goto(`${BASE}/account`);
  await admin.getByRole('button', { name: 'Set up' }).click();
  mfaSecret = (await admin.getByTestId('mfa-secret').textContent()).trim();
  await admin.getByLabel('Verification code').fill(totp(base32Decode(mfaSecret)));
  await admin.getByRole('button', { name: 'Turn on' }).click();
  await admin.getByText('Two-step verification is on for your account.').waitFor();

  await admin.getByRole('button', { name: 'Sign out' }).click();
  await admin.waitForURL(/\/login$/);
  await admin.locator('input[type=email]').fill(ADMIN);
  await admin.locator('input[type=password]').fill(PW);
  await admin.locator('form button[type=submit]').click();
  const otp = admin.locator('input[autocomplete=one-time-code]');
  await otp.waitFor();
  await otp.fill('000000');
  await admin.locator('form button[type=submit]').click();
  await admin.locator('.alert').waitFor();
  await otp.fill(totp(base32Decode(mfaSecret)));
  await admin.locator('form button[type=submit]').click();
  await admin.getByRole('heading', { name: /^Welcome,/ }).waitFor();
});

test('sidebar collapse is remembered across reloads', async () => {
  await admin.locator('.collapse-btn').click();
  await admin.reload();
  await admin.getByRole('heading', { name: /^Welcome,/ }).waitFor();
  await admin.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width < 100, null, { timeout: 2000 });
  await admin.locator('.collapse-btn').click();
});

test('the profile language follows the user to a new device', async () => {
  const p = await newPage();
  await login(p, ADMIN, PW); // admin chose English earlier; this browser has no language cookie
  await p.waitForFunction(() => document.documentElement.dir === 'ltr');
  await p.getByRole('heading', { name: /^Welcome,/ }).waitFor();
  await p.context().close();
});

test('mobile (Arabic): no horizontal scrolling and a working drawer menu', async () => {
  const p = await newPage({ ...devices['iPhone 13'] });
  await p.context().addCookies([{ name: 'sp_locale', value: 'ar', url: BASE }]);
  await login(p, ADMIN, PW);
  assert.equal(await p.getAttribute('html', 'dir'), 'rtl');
  for (const path of ['/', '/settings/users', '/settings/roles', '/settings/companies', '/settings/sectors', '/account']) {
    await p.goto(`${BASE}${path}`);
    await p.locator('.page-header h1').waitFor();
    assert.ok(await noHorizontalScroll(p), `horizontal scroll on ${path}`);
  }
  await p.goto(`${BASE}/`);
  await p.locator('.page-header h1').waitFor();
  await shot(p, 'mobile-dashboard-ar');
  const sb = p.locator('.sidebar');
  const vw = p.viewportSize().width;
  const closed = await sb.boundingBox();
  assert.ok(closed.x >= vw - 1, `drawer hidden off-screen to the right in RTL: x=${closed.x} w=${closed.width} vw=${vw}`);
  await p.getByRole('button', { name: 'القائمة' }).click();
  await p.waitForTimeout(300);
  const open = await sb.boundingBox();
  assert.ok(open.x + open.width <= vw + 1 && open.x >= 0, 'drawer visible');
  await shot(p, 'mobile-menu-ar');
  await p.context().close();
});
