// Phase 14 accessibility check (axe-core, WCAG 2.1 A/AA rules) on the main screens, in Arabic (RTL) and English (LTR).
// Fails on any "critical" or "serious" violation; lists the others in docs/screenshots/a11y-report.json.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const BASE = process.env.E2E_BASE;
const PW = process.env.E2E_PASSWORD;
const ADMIN = 'admin@a11y.example.test';
const report = [];
let browser, ids = {};

async function page(locale) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: 'sp_locale', value: locale, url: BASE }]);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.locator('input[type=email]').fill(ADMIN);
  await p.locator('input[type=password]').fill(PW);
  await p.locator('form button[type=submit]').click();
  await p.locator('.page-header h1').first().waitFor();
  return p;
}
const api = (p, method, path, data) => p.request.fetch(`${BASE}/api${path}`, { method, data, headers: { 'x-sp-csrf': '1' } }).then((r) => r.json());

before(async () => {
  execFileSync('node', [`${ROOT}/apps/api/dist/cli/provision.js`, '--tenant', 'ستائر الوصول', '--company', 'مؤسسة ستائر الوصول',
    '--email', ADMIN, '--name', 'سلمان الغامدي', '--password', PW, '--sector', 'curtains_furnishings'], { env: process.env });
  browser = await chromium.launch();
  const p = await page('ar');
  const branch = (await api(p, 'GET', '/branches'))[0].id;
  const type = (await api(p, 'GET', '/project-types')).find((t) => t.key === 'curtains_furnishings').id;
  const client = (await api(p, 'POST', '/contacts', { kind: 'customer', name: 'عميل الاختبار' })).id;
  ids.project = (await api(p, 'POST', '/projects', { name: 'مشروع الوصول', projectTypeId: type, branchId: branch, clientContactId: client })).id;
  await p.context().close();
});
after(async () => {
  writeFileSync(`${ROOT}/docs/screenshots/a11y-report.json`, JSON.stringify(report, null, 2));
  await browser.close();
});

const SCREENS = ['/', '/projects', '/contacts', '/quotations', '/catalog', '/stock', '/receivables', '/reports', '/documents', '/ai', '/approvals',
  '/settings/users', '/settings/integrations', '/settings/subscription', '/account', `/projects/${'{project}'}`];

for (const locale of ['ar', 'en']) {
  test(`no critical or serious accessibility violations (${locale})`, async () => {
    const p = await page(locale);
    const serious = [];
    for (const s of SCREENS) {
      const url = s.replace('{project}', ids.project);
      await p.goto(`${BASE}${url}`);
      await p.locator('.page-header h1, .project-head h1, h1').first().waitFor();
      await p.waitForLoadState('networkidle');
      await p.addScriptTag({ content: AXE });
      const r = await p.evaluate(async () => (window).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }));
      for (const v of r.violations) {
        report.push({ locale, url, id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: v.nodes[0]?.target });
        if (['critical', 'serious'].includes(v.impact)) serious.push(`${url} — ${v.id} (${v.impact}): ${v.help} × ${v.nodes.length} ${JSON.stringify(v.nodes[0]?.target)}`);
      }
    }
    await p.context().close();
    assert.deepEqual(serious, []);
  });
}
