// Phase 8 browser tests: teams, work order from approved measurements and workshop progress, cutting sheet,
// installation booking and weekly calendar, the installer's phone view (checklist, photo), client signature on the handover.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = `${ROOT}/docs/screenshots`, SAMPLES = `${ROOT}/docs/samples`;
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@exec.example.test', PM = 'pm@exec.example.test', TECH = 'tech@exec.example.test';
const day = (offset) => new Date(Date.now() + 3 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);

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
  await p.locator('.page-header h1, .job-head h1').first().waitFor();
}
const apiCall = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } })
  .then(async (r) => { assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`); return r.json(); });
const dlg = (p) => p.locator('dialog[open]');
const as = async (email, fn, opts) => { const p = await newPage(opts); await login(p, email); try { return await fn(p); } finally { await p.context().close(); } };

before(async () => {
  mkdirSync(SAMPLES, { recursive: true });
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الجزيرة', '--company', 'مؤسسة ستائر الجزيرة',
    '--email', ADMIN, '--name', 'منيرة السبيعي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  admin = await newPage({ deviceScaleFactor: 2 });
  await login(admin, ADMIN);
  const roles = await apiCall(admin, 'GET', '/roles');
  for (const [email, name, key] of [[PM, 'عبدالرحمن مدير المشاريع', 'project_manager'], [TECH, 'ياسر الفني', 'technician']]) {
    await apiCall(admin, 'POST', '/users', { email, fullName: name, initialPassword: PW, role: { roleId: roles.find((r) => r.key === key).id, scopeType: 'tenant' } });
  }
  const cat = Object.fromEntries((await apiCall(admin, 'GET', '/item-categories')).map((c) => [c.key, c.id]));
  const fabric = (await apiCall(admin, 'POST', '/items', { categoryId: cat.curtain_fabric, sku: 'LIN-501', nameAr: 'كتان طبيعي بيج', unit: 'm', salePrice: 85, costPrice: 45, fabricWidthMm: 2800, colorHex: '#D8C8A8' })).id;
  const track = (await apiCall(admin, 'POST', '/items', { categoryId: cat.track, sku: 'TRK-501', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 45, costPrice: 25 })).id;
  const client = (await apiCall(admin, 'POST', '/contacts', { kind: 'customer', name: 'نوال العنزي', phone: '+966500123456' })).id;
  const types = await apiCall(admin, 'GET', '/project-types');
  projectId = (await apiCall(admin, 'POST', '/projects', { name: 'فيلا العنزي — حي الياسمين', projectTypeId: types.find((t) => t.key === 'curtains_furnishings').id,
    branchId: (await apiCall(admin, 'GET', '/branches'))[0].id, clientContactId: client, siteAddress: 'الرياض، حي الياسمين، شارع 12', siteCity: 'الرياض' })).id;
  const site = (await apiCall(admin, 'POST', `/projects/${projectId}/sites`, { name: 'الفيلا' })).id;
  const floor = (await apiCall(admin, 'POST', `/sites/${site}/floors`, { name: 'الدور الأرضي' })).id;
  const living = (await apiCall(admin, 'POST', `/floors/${floor}/rooms`, { name: 'الصالة' })).id;
  const bedroom = (await apiCall(admin, 'POST', `/floors/${floor}/rooms`, { name: 'غرفة الضيوف' })).id;
  await apiCall(admin, 'POST', `/rooms/${living}/openings`, { label: 'الواجهة الزجاجية', product: 'curtain', widthMm: 4200, heightMm: 2400, mount: 'ceiling',
    lengthType: 'floor', trackHeightMm: 2900, fabricItemId: fabric, trackItemId: track });
  await apiCall(admin, 'POST', `/rooms/${bedroom}/openings`, { label: 'النافذة', product: 'curtain', widthMm: 1800, heightMm: 1500, mount: 'wall',
    lengthType: 'floor', trackHeightMm: 2700, fabricItemId: fabric, trackItemId: track });
  await apiCall(admin, 'POST', `/projects/${projectId}/measurements/submit`, {});
  await apiCall(admin, 'POST', `/projects/${projectId}/measurements/approve`, {});
});
after(async () => { await browser.close(); });

test('teams: an installation team with the technician, and a workshop', async () => {
  await admin.goto(`${BASE}/settings/teams`);
  for (const [name, kind] of [['فريق التركيب — الشمال', 'installation'], ['ورشة التفصيل', 'workshop']]) {
    await admin.getByRole('button', { name: 'إضافة فريق' }).click();
    const d = dlg(admin);
    await d.getByLabel('اسم الفريق').fill(name);
    await d.getByLabel('النوع').selectOption(kind);
    await d.getByRole('checkbox', { name: 'ياسر الفني' }).check();
    await d.getByRole('button', { name: 'حفظ' }).click();
    await admin.locator('.team-list li', { hasText: name }).waitFor();
  }
  await admin.locator('.template-list li').nth(6).waitFor();
  await admin.screenshot({ path: `${SHOTS}/teams-ar.png` });
});

test('work order from the approved measurements, released to the workshop', async () => {
  await as(PM, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'التنفيذ والتركيب' }).click();
    await p.getByRole('button', { name: 'أمر عمل جديد' }).click();
    const d = dlg(p);
    assert.equal(await d.locator('fieldset input[type=checkbox]:checked').count(), 2);
    await d.getByLabel('الورشة / الفريق').selectOption({ label: 'ورشة التفصيل' });
    await d.getByLabel('موعد الجاهزية').fill(day(4));
    await d.getByRole('button', { name: 'إضافة' }).click();
    await p.waitForURL(/\/work-orders\/[0-9a-f-]{36}$/);
    ids.wo = p.url().split('/').pop();
    await p.locator('.wo-line').nth(1).waitFor();
    await p.locator('.wo-line', { hasText: 'الواجهة الزجاجية' }).getByText('طول القص').waitFor();
    await p.locator('.page-header').getByRole('button', { name: 'إصدار للورشة' }).click();
    await dlg(p).getByRole('button', { name: 'إصدار للورشة' }).click();
    await p.locator('.page-header .badge', { hasText: 'صادر للورشة' }).waitFor();
  });
  assert.equal((await apiCall(admin, 'GET', `/projects/${projectId}`)).stage_key, 'tailoring');
});

test('the tailor records progress on a phone', async () => {
  await as(TECH, async (p) => {
    await p.goto(`${BASE}/work-orders/${ids.wo}`);
    for (const label of ['الواجهة الزجاجية', 'النافذة']) {
      await p.locator(`[data-line="${label}"]`).getByRole('button', { name: 'جاهز' }).click();
      await p.locator(`[data-line="${label}"] .wl-done`).waitFor();
    }
    await p.getByTestId('wo-progress').filter({ hasText: '2/2' }).waitFor();
    await p.locator('.page-header .badge', { hasText: 'مكتمل' }).waitFor();
    await p.screenshot({ path: `${SHOTS}/work-order-mobile-ar.png` });
  }, { ...devices['iPhone 13'] });
});

test('cutting sheet prints for the workshop', async () => {
  await admin.goto(`${BASE}/work-orders/${ids.wo}/print`);
  await admin.locator('.cut-block').nth(1).waitFor();
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/cutting-sheet-ar.pdf`, format: 'A4', printBackground: true });
  await admin.emulateMedia({ media: 'screen' });
});

test('book an installation; a double booking is refused clearly; the calendar shows it', async () => {
  await as(PM, async (p) => {
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'التنفيذ والتركيب' }).click();
    await p.getByRole('button', { name: 'حجز موعد تركيب' }).click();
    let d = dlg(p);
    await d.getByLabel('التاريخ').fill(day(1));
    await d.getByLabel('من').fill('09:00');
    await d.getByLabel('إلى').fill('13:00');
    await d.getByRole('button', { name: 'إضافة' }).click();
    await p.waitForURL(/\/installation-jobs\/[0-9a-f-]{36}$/);
    ids.job = p.url().split('/').pop();
    await p.goto(`${BASE}/projects/${projectId}`);
    await p.getByRole('tab', { name: 'التنفيذ والتركيب' }).click();
    await p.getByRole('button', { name: 'حجز موعد تركيب' }).click();
    d = dlg(p);
    await d.getByLabel('التاريخ').fill(day(1));
    await d.getByLabel('من').fill('11:00');
    await d.getByLabel('إلى').fill('14:00');
    await d.getByRole('button', { name: 'إضافة' }).click();
    await d.getByText(/الفريق محجوز في هذا الوقت: INS-/).waitFor();
  });
  await admin.goto(`${BASE}/installations`);
  if (new Date(`${day(1)}T00:00:00Z`).getUTCDay() === 0) await admin.getByRole('button', { name: 'الأسبوع التالي' }).click();
  await admin.locator(`.week-day[data-day="${day(1)}"] .week-ev`, { hasText: 'فيلا العنزي' }).waitFor();
  assert.match(await admin.locator(`.week-day[data-day="${day(1)}"] .week-ev`).innerText(), /09:00–13:00/);
  await admin.screenshot({ path: `${SHOTS}/installations-week-ar.png` });
});

test('the installer on a phone: start, checklist, photo, finish', async () => {
  const jpg = `${tmpdir()}/sp-site-photo-${process.pid}.jpg`;
  await as(TECH, async (p) => {
    await p.goto(`${BASE}/my-work`);
    await p.locator('.work-list a', { hasText: 'فيلا العنزي' }).first().click();
    await p.waitForURL(/\/installation-jobs\//);
    await p.getByRole('link', { name: 'فتح في الخرائط' }).waitFor();
    assert.equal(await p.locator('.checklist input:disabled').count(), 7, 'locked until started');
    await p.getByRole('button', { name: 'بدء التركيب' }).click();
    await dlg(p).getByRole('button', { name: 'بدء التركيب' }).click();
    await p.locator('.job-head .badge', { hasText: 'جارٍ التركيب' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'إنهاء التركيب' }).isDisabled(), true, 'required items open');
    // A real photo: a JPEG rendered by the browser itself.
    writeFileSync(jpg, await p.screenshot({ type: 'jpeg', quality: 70 }));
    await p.getByTestId('photo-input').setInputFiles(jpg);
    await p.locator('.photo-grid img').first().waitFor();
    assert.ok(await p.locator('.photo-grid img').first().evaluate((img) => img.complete && img.naturalWidth > 0), 'the uploaded photo is served back');
    const boxes = p.locator('.checklist li', { has: p.locator('.badge', { hasText: 'إلزامي' }) }).locator('input');
    for (let i = 0; i < await boxes.count(); i++) { await boxes.nth(i).check(); await p.waitForTimeout(150); }
    await p.locator('.card-title, h2', { hasText: 'قائمة التحقق · 6/7' }).first().waitFor();
    await p.getByRole('button', { name: 'إنهاء التركيب' }).click();
    await dlg(p).getByRole('button', { name: 'إنهاء التركيب' }).click();
    await p.locator('.job-head .badge', { hasText: 'منجز' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'إضافة صورة' }).count(), 0, 'closed work keeps its photos');
    await p.screenshot({ path: `${SHOTS}/installation-job-mobile-ar.png`, fullPage: true });
  }, { ...devices['iPhone 13'] });
  assert.equal((await apiCall(admin, 'GET', `/projects/${projectId}`)).stage_key, 'installation');
});

test('the client signs the handover on the installer\'s phone', async () => {
  await as(TECH, async (p) => {
    await p.goto(`${BASE}/installation-jobs/${ids.job}`);
    await p.getByRole('button', { name: 'إعداد محضر تسليم' }).click();
    await p.waitForURL(/\/handovers\//);
    ids.ho = p.url().split('/').pop();
    await p.locator('.quote-print-table tbody tr').nth(1).waitFor();
    assert.equal(await p.getByLabel('اسم المستلم').inputValue(), 'نوال العنزي');
    await p.getByRole('button', { name: 'اعتماد المحضر بالتوقيع' }).click();
    await p.getByText('ارسم التوقيع في المربع أولاً.').waitFor();
    await p.getByLabel('ملاحظات العميل').fill('تم الاستلام، والتركيب نظيف');
    const pad = await p.locator('canvas.signature-pad').boundingBox();
    await p.mouse.move(pad.x + 30, pad.y + 120);
    await p.mouse.down();
    for (const [dx, dy] of [[60, -70], [100, 10], [140, -60], [190, 20], [250, -40]]) await p.mouse.move(pad.x + dx, pad.y + 120 + dy, { steps: 6 });
    await p.mouse.up();
    await p.getByRole('button', { name: 'اعتماد المحضر بالتوقيع' }).click();
    await p.getByTestId('signature-img').waitFor();
    assert.equal(await p.getByTestId('signed-name').innerText(), 'نوال العنزي');
    assert.equal(await p.locator('.watermark').count(), 0);
    await p.screenshot({ path: `${SHOTS}/handover-signed-mobile-ar.png`, fullPage: true });
  }, { ...devices['iPhone 13'] });
  await admin.goto(`${BASE}/handovers/${ids.ho}`);
  await admin.getByTestId('signature-img').waitFor();
  await admin.emulateMedia({ media: 'print' });
  await admin.pdf({ path: `${SAMPLES}/handover-ar-en.pdf`, format: 'A4', printBackground: true });
  await admin.emulateMedia({ media: 'screen' });
  assert.equal((await apiCall(admin, 'GET', `/projects/${projectId}`)).stage_key, 'handover');
});

test('English calendar', async () => {
  const p = await newPage({ deviceScaleFactor: 2 }, 'en');
  await login(p, ADMIN);
  await p.goto(`${BASE}/installations`);
  await p.getByText('Installation schedule').first().waitFor();
  assert.equal(await p.locator('html').getAttribute('dir'), 'ltr');
  await p.screenshot({ path: `${SHOTS}/installations-week-en.png` });
  await p.context().close();
});
