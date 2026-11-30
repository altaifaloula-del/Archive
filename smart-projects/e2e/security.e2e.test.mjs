// Phase 13 browser tests: API keys (shown once, used by an external client, revoked), a webhook subscription with a
// signed test delivery, active sessions and sign-in history, the subscription page, and the integrations page on a phone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@secure.example.test';

let browser, admin, receiver, receiverUrl;
const hits = [];
async function newPage(opts = {}, locale = 'ar') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  await ctx.addCookies([{ name: 'sp_locale', value: locale, url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));
  return p;
}
async function login(p, email, password = PW) {
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(password);
  await p.locator('form button[type=submit]').click();
}
const dlg = (p) => p.locator('dialog[open]');

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الأمان', '--company', 'مؤسسة ستائر الأمان',
    '--email', ADMIN, '--name', 'نايف العمري', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  receiver = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { hits.push({ h: req.headers, b }); res.end('ok'); }); });
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  receiverUrl = `http://127.0.0.1:${receiver.address().port}/sp`;
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  await admin.locator('.page-header h1').first().waitFor();
});
after(async () => { receiver.close(); await browser.close(); });

test('an API key is shown once, works for an outside system within its scope, and stops working when revoked', async () => {
  await admin.goto(`${BASE}/settings/integrations`);
  await admin.getByRole('button', { name: 'مفتاح جديد' }).click();
  await dlg(admin).getByLabel('اسم المفتاح (لمن أو لأي نظام)').fill('نظام المحاسبة الخارجي');
  await dlg(admin).getByText('projects.view', { exact: true }).click();
  await dlg(admin).getByRole('button', { name: 'إضافة' }).click();
  const key = (await admin.getByTestId('secret-once').textContent()).trim();
  assert.match(key, /^sp_[a-z0-9]{8}_/);
  const call = (path) => fetch(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal((await call('/projects')).status, 200);
  assert.equal((await call('/contacts')).status, 403);
  await admin.reload();
  const row = admin.locator('tr[data-key="نظام المحاسبة الخارجي"]');
  await row.getByText('projects.view').waitFor();
  assert.equal(await admin.getByTestId('secret-once').count(), 0, 'not shown again');
  await admin.screenshot({ path: `${SHOTS}/70-integrations-keys.png`, fullPage: true });
  await row.getByRole('button', { name: 'إلغاء' }).click();
  await row.getByText('ملغى').waitFor();
  assert.equal((await call('/projects')).status, 401);
  await admin.getByRole('tab', { name: 'سجل الطلبات' }).click();
  await admin.getByText('GET /contacts').waitFor();
});

test('a webhook subscription: secret shown once, signed test delivery', async () => {
  await admin.goto(`${BASE}/settings/integrations`);
  await admin.getByRole('tab', { name: 'Webhooks' }).click();
  await admin.getByRole('button', { name: 'اشتراك جديد' }).click();
  await dlg(admin).getByLabel('الاسم').or(dlg(admin).getByLabel('العنوان')).first().fill('نظام ERP');
  await dlg(admin).getByLabel('الرابط (HTTPS)').fill(receiverUrl);
  await dlg(admin).getByText('إصدار فاتورة').click();
  await dlg(admin).getByText('تحصيل دفعة').click();
  await dlg(admin).getByRole('button', { name: 'إضافة' }).click();
  const secret = (await admin.getByTestId('secret-once').textContent()).trim();
  assert.match(secret, /^whsec_/);
  await admin.getByRole('button', { name: 'إرسال تجريبي' }).click();
  await admin.getByText(/نجح الإرسال التجريبي \(200\)/).waitFor();
  const hit = hits.at(-1);
  const [t, v1] = String(hit.h['x-sp-signature']).split(',').map((x) => x.split('=')[1]);
  assert.equal(v1, createHmac('sha256', secret).update(`${t}.${hit.b}`).digest('hex'));
  await admin.getByText('إرسال Webhooks متوقف على هذا الخادم').waitFor();
  await admin.screenshot({ path: `${SHOTS}/71-integrations-webhooks.png`, fullPage: true });
});

test('sessions and sign-in history: a failed attempt is visible; the user\'s own devices on the account page', async () => {
  const intruder = await newPage();
  await login(intruder, ADMIN, 'wrong-password-123');
  await intruder.getByRole('alert').waitFor();
  await intruder.context().close();
  const phone = await newPage({ ...require('playwright').devices['iPhone 13'] });
  await login(phone, ADMIN);
  await phone.locator('.page-header h1').first().waitFor();
  await admin.goto(`${BASE}/settings/security`);
  await admin.getByRole('tab', { name: 'سجل الدخول' }).click();
  await admin.getByTestId('login-history').getByText('كلمة مرور خاطئة').first().waitFor();
  await admin.screenshot({ path: `${SHOTS}/72-login-history.png`, fullPage: true });
  await admin.goto(`${BASE}/account`);
  const mine = admin.getByTestId('my-sessions');
  await mine.getByText('هذا الجهاز').waitFor();
  await mine.getByText(/iPhone/).waitFor();
  await mine.getByRole('button', { name: 'إخراج' }).click();
  await mine.getByText(/iPhone/).waitFor({ state: 'detached' });
  await phone.reload();
  await phone.waitForURL(/\/login/);
  await phone.context().close();
});

test('the subscription page: plan, usage against limits, features', async () => {
  await admin.goto(`${BASE}/settings/subscription`);
  await admin.getByText('الخطة الحالية: تجريبية').waitFor();
  await admin.getByText(/الفترة التجريبية حتى/).waitFor();
  await admin.getByText('مؤسسات').waitFor();
  await admin.screenshot({ path: `${SHOTS}/73-subscription.png`, fullPage: true });
});

test('English (LTR) on a phone', async () => {
  const p = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 'en');
  await login(p, ADMIN);
  await p.locator('.page-header h1').first().waitFor();
  await p.goto(`${BASE}/settings/integrations`);
  await p.getByRole('heading', { name: 'Integrations' }).waitFor();
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `no horizontal scroll (${overflow})`);
  await p.screenshot({ path: `${SHOTS}/74-integrations-mobile-en.png` });
  await p.context().close();
});
