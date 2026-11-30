// Phase 10 browser tests: portal access from the contact page, project documents with versions, the customer portal
// (project status, accept a quotation, a maintenance request with a photo, messages, rating), the staff inbox and the
// maintenance desk, and a request for quotation answered in the supplier portal and awarded to a draft purchase order.
// Isolation: a portal user cannot open staff pages or staff API endpoints, nor another customer's project.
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
const ADMIN = 'admin@portal.example.test', CUST = 'reem@client.example.test', SUP = 'sales@supplier.example.test';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let browser, admin, ids = {}, pass = {};

async function newPage(opts = {}, locale = 'ar') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  await ctx.addCookies([{ name: 'sp_locale', value: locale, url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('page error:', e.message));
  return p;
}
async function login(p, email, password = PW, landing = '.page-header h1') {
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(password);
  await p.locator('form button[type=submit]').click();
  await p.locator(landing).first().waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const dlg = (p) => p.locator('dialog[open]');

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر النخبة', '--company', 'مؤسسة ستائر النخبة',
    '--email', ADMIN, '--name', 'منى القحطاني', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const branch = (await apiCall(admin, 'GET', '/branches'))[0].id;
  ids.client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'ريم العنزي', phone: '+966500111222', email: CUST })).id;
  ids.other = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'عميل آخر' })).id;
  ids.sup1 = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'مصنع الأقمشة الحديثة', email: SUP })).id;
  ids.sup2 = (await apiCall(admin, 'POST', '/contacts', { kind: 'supplier', name: 'شركة السكك المتحدة' })).id;
  const type = (await apiCall(admin, 'GET', '/project-types')).find((t) => t.key === 'curtains_furnishings').id;
  ids.project = (await apiCall(admin, 'POST', '/projects', { name: 'فيلا العنزي — حي النرجس', projectTypeId: type, branchId: branch, clientContactId: ids.client, siteCity: 'الرياض' })).id;
  ids.otherProject = (await apiCall(admin, 'POST', '/projects', { name: 'مشروع عميل آخر', projectTypeId: type, branchId: branch, clientContactId: ids.other })).id;
  const q = (await apiCall(admin, 'POST', `/projects/${ids.project}/quotations`, { title: 'ستائر الفيلا' })).id;
  const v = (await apiCall(admin, 'GET', `/quotations/${q}`)).version.id;
  await apiCall(admin, 'POST', `/quotation-versions/${v}/lines`, { kind: 'material', description: 'شيفون — المجلس', quantity: '18', unit: 'm', unitPrice: '70', unitCost: '35' });
  for (const a of ['submit', 'approve', 'send']) await apiCall(admin, 'POST', `/quotation-versions/${v}/${a}`, {});
  const cat = Object.fromEntries((await apiCall(admin, 'GET', '/item-categories')).map((c) => [c.key, c.id]));
  await apiCall(admin, 'POST', '/items', { categoryId: cat.track, sku: 'TRK-20', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 45, costPrice: 25 });
  await apiCall(admin, 'POST', '/items', { categoryId: cat.motor, sku: 'MOT-20', nameAr: 'محرك سوموفي', unit: 'each', salePrice: 650, costPrice: 400 });
  await apiCall(admin, 'POST', '/warehouses', { branchId: branch, code: 'MAIN', name: 'المستودع الرئيسي' });
});
after(async () => { await browser.close(); });

test('portal access is granted from the contact page; the temporary password is shown once', async () => {
  for (const [id, key] of [[ids.client, 'cust'], [ids.sup1, 'sup']]) {
    await admin.goto(`${BASE}/contacts/${id}`);
    await admin.getByRole('button', { name: 'إنشاء حساب بوابة' }).click();
    const text = await admin.getByTestId('temp-password').textContent();
    pass[key] = text.split(':').pop().trim();
    assert.ok(pass[key].length >= 10);
    await admin.reload();
    await admin.getByText('آخر دخول').waitFor();
    assert.equal(await admin.getByTestId('temp-password').count(), 0, 'the password is not shown again');
  }
  await admin.screenshot({ path: `${SHOTS}/40-portal-access.png` });
});

test('project documents: upload, share with the client, and a new version keeps the old one', async () => {
  await admin.goto(`${BASE}/projects/${ids.project}`);
  await admin.getByRole('tab', { name: 'المستندات' }).click();
  await admin.getByRole('button', { name: 'رفع مستند' }).click();
  await dlg(admin).locator('input[type=file]').setInputFiles({ name: 'contract.pdf', mimeType: 'application/pdf', buffer: PDF });
  await dlg(admin).getByLabel('العنوان').fill('عقد التوريد والتركيب');
  await dlg(admin).getByText('ظاهر للعميل').click();
  await dlg(admin).getByRole('button', { name: 'رفع مستند' }).click();
  await admin.getByRole('link', { name: 'عقد التوريد والتركيب' }).waitFor();
  await admin.getByRole('button', { name: 'إصدار جديد' }).click();
  await dlg(admin).locator('input[type=file]').setInputFiles({ name: 'contract-v2.pdf', mimeType: 'application/pdf', buffer: PDF });
  await dlg(admin).getByRole('button', { name: 'رفع مستند' }).click();
  await admin.getByText('v2', { exact: true }).waitFor();
  await admin.getByRole('link', { name: 'v1' }).waitFor();
  const files = await apiCall(admin, 'GET', `/projects/${ids.project}/files`);
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => f.visible_to_portal));
  await admin.screenshot({ path: `${SHOTS}/41-project-documents.png` });
});

test('customer portal: own project only, accepts the quotation, sees the document, no staff pages', async () => {
  const p = await newPage({ deviceScaleFactor: 2 });
  await login(p, CUST, pass.cust, '.portal-title');
  assert.match(p.url(), /\/portal$/);
  await p.locator('.portal-project').first().waitFor();
  assert.equal(await p.locator('.portal-project').count(), 1, 'only the client\'s own project');
  await p.screenshot({ path: `${SHOTS}/42-portal-home.png` });
  await p.locator('.portal-project').click();
  await p.getByText('عقد التوريد والتركيب').waitFor();          // one entry: only the latest version is listed
  await p.locator('[data-quote]').click();
  await dlg(p).getByRole('button', { name: 'قبول العرض' }).click();
  await dlg(p).getByRole('button', { name: 'حفظ' }).click();
  await p.locator('.link-card').getByText('مقبول').waitFor();
  await p.screenshot({ path: `${SHOTS}/43-portal-project.png`, fullPage: true });
  // the document downloads through the portal endpoint
  const portalFiles = (await apiCall(p, 'GET', `/portal/projects/${ids.project}`)).files;
  assert.deepEqual(portalFiles.map((f) => f.version), [2]);
  const fileId = portalFiles[0].id;
  const r = await p.request.get(`${BASE}/api/portal/files/${fileId}`);
  assert.equal(r.status(), 200);
  assert.equal(r.headers()['content-type'], 'application/pdf');
  // isolation
  assert.equal((await p.request.get(`${BASE}/api/projects`)).status(), 403);
  assert.equal((await p.request.get(`${BASE}/api/portal/projects/${ids.otherProject}`)).status(), 404);
  await p.goto(`${BASE}/projects/${ids.project}`);
  await p.waitForURL(/\/portal$/);
  await p.context().close();
});

test('customer: a maintenance request with a photo and a message; the staff inbox and maintenance desk', async () => {
  const p = await newPage();
  await login(p, CUST, pass.cust, '.portal-title');
  await p.goto(`${BASE}/portal/projects/${ids.project}`);
  await p.getByRole('button', { name: 'طلب صيانة جديد' }).click();
  await dlg(p).getByLabel('المشكلة').fill('المحرك لا يستجيب للريموت');
  await dlg(p).getByLabel('النوع').selectOption('motor');
  await dlg(p).locator('input[type=file]').setInputFiles({ name: 'motor.png', mimeType: 'image/png', buffer: PNG });
  await dlg(p).getByRole('button', { name: 'إرسال' }).click();
  await p.locator('[data-request]').getByText('المحرك لا يستجيب للريموت').waitFor();
  await p.goto(`${BASE}/portal/messages`);
  await p.getByPlaceholder('اكتب رسالتك…').fill('متى يمكن زيارة الفني؟');
  await p.getByRole('button', { name: 'إرسال' }).click();
  await p.locator('.bubble.mine').getByText('متى يمكن زيارة الفني؟').waitFor();

  // staff: the inbox shows the unread conversation; replying marks it read
  await admin.goto(`${BASE}/messages`);
  const row = admin.locator('.list-btn', { hasText: 'ريم العنزي' });
  await row.locator('.badge').waitFor();
  await row.click();
  await admin.locator('.bubble.theirs').getByText('متى يمكن زيارة الفني؟').waitFor();
  await admin.getByPlaceholder('اكتب رسالتك…').fill('غداً الساعة العاشرة صباحاً بإذن الله.');
  await admin.getByRole('button', { name: 'إرسال' }).click();
  await admin.locator('.bubble.mine').getByText('غداً الساعة العاشرة').waitFor();
  assert.equal(await row.locator('.badge').count(), 0);
  await admin.screenshot({ path: `${SHOTS}/44-messages.png` });

  // staff: the request from the portal, with its photo; resolve it
  await admin.goto(`${BASE}/maintenance`);
  await admin.getByText('من البوابة').first().waitFor();
  await admin.getByRole('link', { name: /^MR-/ }).first().click();
  await admin.locator('.photo-grid img').waitFor();
  await admin.getByRole('button', { name: 'تسجيل الحل' }).click();
  await dlg(admin).getByLabel('ما تم عمله').fill('تمت إعادة برمجة الريموت واختبار المحرك.');
  await dlg(admin).getByRole('button', { name: 'تسجيل الحل' }).click();
  await admin.getByRole('button', { name: 'إغلاق الطلب' }).waitFor();
  await admin.screenshot({ path: `${SHOTS}/45-maintenance.png` });

  // the customer sees the reply and rates the service
  await p.goto(`${BASE}/portal/projects/${ids.project}`);
  await p.getByText('تمت إعادة برمجة الريموت').waitFor();
  await p.getByRole('button', { name: 'قيّم الخدمة' }).click();
  await dlg(p).getByRole('radio', { name: '4' }).click();
  await dlg(p).getByRole('button', { name: 'حفظ' }).click();
  await p.locator('.stars').waitFor();
  assert.equal((await p.locator('.stars').textContent()).trim(), '★★★★☆');
  await p.context().close();
});

test('request for quotation: drafted by staff, priced in the supplier portal, compared and awarded', async () => {
  await admin.goto(`${BASE}/rfqs`);
  await admin.getByRole('button', { name: 'طلب تسعير جديد' }).click();
  await dlg(admin).getByLabel('العنوان').fill('سكك ومحركات — فيلا العنزي');
  await dlg(admin).getByLabel('الصنف 1').selectOption({ label: 'TRK-20 — سكة ألمنيوم (متر)' });
  await dlg(admin).getByLabel('الكمية').first().fill('30');
  await dlg(admin).getByRole('button', { name: 'إضافة صنف' }).click();
  await dlg(admin).getByLabel('الصنف 2').selectOption({ label: 'MOT-20 — محرك سوموفي (قطعة)' });
  await dlg(admin).getByLabel('الكمية').nth(1).fill('4');
  await dlg(admin).getByText('مصنع الأقمشة الحديثة').click();
  await dlg(admin).getByText('شركة السكك المتحدة').click();
  await dlg(admin).getByRole('button', { name: 'إضافة', exact: true }).click();
  await admin.getByRole('button', { name: 'إرسال للموردين' }).click();
  await admin.getByText('مفتوح للموردين').waitFor();
  const rfqUrl = admin.url();

  const s = await newPage();
  await login(s, SUP, pass.sup, '.portal-title');
  await s.locator('.work-list a', { hasText: 'سكك ومحركات' }).click();
  await s.getByLabel('سعر الوحدة سكة ألمنيوم (TRK-20)').fill('22.5');
  await s.getByLabel('مدة التوريد (يوم) سكة ألمنيوم (TRK-20)').fill('7');
  await s.getByLabel('سعر الوحدة محرك سوموفي (MOT-20)').fill('380');
  await s.getByLabel('مدة التوريد (يوم) محرك سوموفي (MOT-20)').fill('10');
  await s.getByRole('button', { name: 'تقديم عرض' }).click();
  await s.getByText('تم إرسال عرضك').waitFor();
  await s.context().close();

  await admin.goto(rfqUrl);
  await admin.getByText('قدّم عرضاً').waitFor();
  await admin.getByText('عرض ناقص').waitFor();                     // the second supplier has not answered
  await admin.screenshot({ path: `${SHOTS}/46-rfq-compare.png` });
  await admin.getByRole('button', { name: 'ترسية وإنشاء أمر شراء' }).click();
  await dlg(admin).getByRole('button', { name: 'ترسية وإنشاء أمر شراء' }).click();
  await admin.waitForURL(/\/purchase-orders\//);
  const po = await apiCall(admin, 'GET', `/purchase-orders/${admin.url().split('/').pop()}`);
  assert.equal(po.po.status, 'draft', 'the award never approves the order');
  assert.equal(Number(po.po.subtotal), 30 * 22.5 + 4 * 380);
});

test('the portal in English (LTR) on a phone', async () => {
  const p = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 'en');
  await login(p, CUST, pass.cust, '.portal-title');
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  await p.getByText('My projects').first().waitFor();
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `no horizontal scroll (${overflow})`);
  await p.screenshot({ path: `${SHOTS}/47-portal-mobile-en.png` });
  await p.context().close();
});
