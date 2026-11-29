/* MUKTASAB Design Studio — UI test suite
   Run:  npm install && npm run test:ui   (uses the pre-installed Playwright + Chromium; axe-core from devDependencies)
   Flags: --no-shots  skip screenshots · --no-axe  skip axe-core
*/
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const http = require('http');
const PORT = 4791;
const URL_INDEX = `http://127.0.0.1:${PORT}/index.html`;
const URL_GALLERY = `http://127.0.0.1:${PORT}/design-system/gallery.html`;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
// Baseline = the pre-redesign screen, served from git so renaming parity is checked on every run
const BASE_COMMIT = '45f1a85';
let BASELINE = null;
try { BASELINE = require('child_process').execSync(`git show ${BASE_COMMIT}:index.html`, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { }
function serve() { // static server so the page runs on a real origin (as on GitHub Pages)
  return new Promise(res => { const s = http.createServer((q, r) => {
    if (q.url === '/__baseline.html' && BASELINE) { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return r.end(BASELINE); }
    const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); }).listen(PORT, '127.0.0.1', () => res(s)); });
}
function axePath() { try { return require.resolve('axe-core/axe.min.js', { paths: [ROOT] }); } catch (e) { return null; } }
const SHOTS = path.join(ROOT, 'docs/design-studio/screenshots');
const ARGS = new Set(process.argv.slice(2));
const VIEWPORTS = { phone: { width: 390, height: 844 }, tablet: { width: 768, height: 1024 }, laptop: { width: 1280, height: 900 }, desktop: { width: 1440, height: 900 } };

let pass = 0, fail = 0; const results = [];
function check(name, ok, detail = '') { ok ? pass++ : fail++; results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); }

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || VIEWPORTS.phone, colorScheme: opts.scheme || 'light', timezoneId: opts.tz || 'Asia/Riyadh', acceptDownloads: true });
  if (opts.storage) await ctx.addInitScript(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, opts.storage);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::/.test(m.text())) page.errors.push(m.text()); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort()); // offline-safe & deterministic
  return { ctx, page };
}

async function functional(browser) {
  const { ctx, page } = await newPage(browser);
  await page.goto(URL_INDEX);

  // Contract: every element the original script used still exists
  const ids = ['branches', 'types', 'docDate', 'docNote', 'fileIn', 'list', 'empty', 'path', 'copyPath', 'msg', 'log', 'send', 'clear'];
  const missing = await page.evaluate(ids => ids.filter(i => !document.getElementById(i)), ids);
  check('contract: all original element IDs present', missing.length === 0, missing.join(','));

  check('initial: status message is hidden (not rendered as an empty bar)', !(await page.isVisible('#msg')));
  check('initial: send disabled, empty state shown', await page.$eval('#send', b => b.disabled) && await page.isVisible('#empty'));
  check('chips: branch group is a radiogroup with 5 radios', (await page.$$('#branches [role=radio]')).length === 5);
  check('chips: type group has 8 radios', (await page.$$('#types [role=radio]')).length === 8);

  // Select branch "كيلو 14" and type "كشف بنك"
  await page.click('#branches >> text=كيلو 14');
  await page.click('#types >> text=كشف بنك');
  check('chips: selection reflected in aria-checked', await page.$eval('#branches [aria-checked=true]', b => b.textContent) === 'كيلو 14');

  // Keyboard: arrow moves selection in RTL (ArrowLeft = next)
  await page.focus('#types [aria-checked=true]');
  await page.keyboard.press('ArrowLeft');
  check('chips: arrow-key navigation selects next type', await page.$eval('#types [aria-checked=true]', b => b.textContent) === 'ضريبة');
  await page.keyboard.press('ArrowRight');

  await page.fill('#docDate', '2026-11-15');
  await page.fill('#docNote', 'المراعي / 1045');
  await page.setInputFiles('#fileIn', [
    { name: 'IMG_001.PDF', mimeType: 'application/pdf', buffer: Buffer.from('a') },
    { name: 'scan.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('b') }]);
  const names = await page.$$eval('#list .file-new', n => n.map(x => x.textContent));
  check('rename: two files with sequence numbers', names[0] === 'كيلو14_كشف-بنك_2026-11-15_المراعي-1045_01.pdf' && names[1] === 'كيلو14_كشف-بنك_2026-11-15_المراعي-1045_02.jpg', names.join(' | '));
  const segs = await page.$$eval('#list li:first-child .file-new bdi', b => b.map(x => x.textContent));
  check('rename display: segments isolated so date keeps its order', segs.includes('2026-11-15') && segs[segs.length - 1] === '.pdf', segs.join(' | '));
  check('folder path computed', (await page.textContent('#path')) === 'كيلو 14 / 2026-11 / كشف بنك');
  check('send button shows count', (await page.textContent('#send')).includes('2'));

  await page.click('#list .rm >> nth=0');
  const after = await page.$$eval('#list .file-new', n => n.map(x => x.textContent));
  check('remove: one file left, sequence dropped', after.length === 1 && after[0] === 'كيلو14_كشف-بنك_2026-11-15_المراعي-1045.jpg', after.join());

  await page.click('#copyPath');
  await page.waitForSelector('#msg:not([hidden])');
  check('copy: feedback message shown', (await page.textContent('#msg')).length > 0);

  // Send: headless Chromium has no file share → fallback downloads renamed copy + log entry
  const canShare = await page.evaluate(() => !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt')] })));
  if (!canShare) {
    // Record the filename the page requests (headless Chromium on Linux rewrites non-ASCII
    // download names to "download", so suggestedFilename() is not a reliable oracle here).
    await page.evaluate(() => { window.__dl = []; const c = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.download) window.__dl.push(this.download); return c.call(this); }; });
    const dl = page.waitForEvent('download');
    await page.click('#send');
    await dl;
    const requested = await page.evaluate(() => window.__dl);
    check('send fallback: download triggered with renamed file', requested.length === 1 && requested[0] === 'كيلو14_كشف-بنك_2026-11-15_المراعي-1045.jpg', requested.join());
    check('send fallback: warning message explains next step', (await page.getAttribute('#msg', 'class')).includes('warning'));
  } else check('send: share API path available (not exercised headless)', true);
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('arch-log') || '[]'));
  check('log: entry stored under original key arch-log', log.length === 1 && log[0].c === 1 && log[0].p === 'كيلو 14 / 2026-11 / كشف بنك');

  await page.click('#clear');
  check('clear: files and note reset', (await page.$$('#list li')).length === 0 && (await page.inputValue('#docNote')) === '' && await page.isVisible('#empty'));

  // Persistence of branch (original storage key arch-branch, JSON string)
  await page.reload();
  check('storage: branch persists across reload', await page.$eval('#branches [aria-checked=true]', b => b.textContent) === 'كيلو 14');

  // Language toggle
  await page.click('#langToggle');
  check('i18n: English switches dir to ltr', await page.evaluate(() => document.documentElement.dir === 'ltr' && document.documentElement.lang === 'en'));
  check('i18n: chips translated', await page.$eval('#branches [aria-checked=true]', b => b.textContent) === 'Kilo 14');
  await page.setInputFiles('#fileIn', [{ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('a') }]);
  check('i18n: WorkDrive names stay Arabic in English UI', (await page.textContent('#list .file-new')).startsWith('كيلو14_'));
  const arabicLeak = await page.evaluate(() => [...document.querySelectorAll('h1,h2,label,.mk-label,.mk-hint,button,summary,.mk-empty')].filter(e => !e.closest('#branches,#types,#list,.mk-path') && /[؀-ۿ]/.test(e.textContent) && e.id !== 'langToggle').map(e => e.textContent.trim()));
  check('i18n: no untranslated Arabic UI strings in English', arabicLeak.length === 0, arabicLeak.join(' | '));
  await page.reload();
  check('i18n: language persists across reload', await page.evaluate(() => document.documentElement.lang) === 'en');
  await page.click('#langToggle');

  // Theme toggle
  const bg1 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.click('#themeToggle');
  const bg2 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.reload();
  const bg3 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('theme: toggle changes background and persists', bg1 !== bg2 && bg2 === bg3, `${bg1} → ${bg2} → ${bg3}`);

  check('console: no runtime errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  // Local-date bug regression: 01:30 in Riyadh must still be "today" locally
  const { ctx: c2, page: p2 } = await newPage(browser, { tz: 'Asia/Riyadh' });
  await p2.clock.setFixedTime(new Date('2026-11-28T22:30:00Z')); // = 2026-11-29 01:30 Riyadh
  await p2.goto(URL_INDEX);
  check('date: defaults to local (Riyadh) date, not UTC', (await p2.inputValue('#docDate')) === '2026-11-29', await p2.inputValue('#docDate'));
  await c2.close();
}

async function parity(browser) {
  if (!BASELINE) { results.push(`SKIP  parity with ${BASE_COMMIT} (commit not available — shallow clone?)`); return; }
  const out = {};
  for (const u of [`http://127.0.0.1:${PORT}/__baseline.html`, URL_INDEX]) {
    const { ctx, page } = await newPage(browser);
    await page.goto(u);
    await page.click('#branches >> text=الحمدانية'); await page.click('#types >> text=رواتب');
    await page.fill('#docDate', '2026-02-03'); await page.fill('#docNote', '  دفعة  يناير*?  ');
    await page.setInputFiles('#fileIn', [{ name: 'X.Y.PDF', mimeType: 'application/pdf', buffer: Buffer.from('a') }, { name: 'noext', mimeType: 'text/plain', buffer: Buffer.from('b') }, { name: 'c.xlsx', mimeType: 'x/y', buffer: Buffer.from('c') }]);
    out[u] = JSON.stringify({ names: await page.$$eval('#list li', l => l.map(li => li.querySelector('.new,.file-new').textContent)), path: await page.textContent('#path') });
    await ctx.close();
  }
  const [a, b] = Object.values(out);
  check(`parity: file names + folder identical to original screen (${BASE_COMMIT})`, a === b, a === b ? '' : `${a} ≠ ${b}`);
}

async function matrix(browser) {
  for (const [url, screen] of [[URL_INDEX, 'archive'], [URL_GALLERY, 'gallery']]) {
    for (const [vpName, vp] of Object.entries(VIEWPORTS)) for (const lang of ['ar', 'en']) for (const scheme of ['light', 'dark']) {
      const { ctx, page } = await newPage(browser, { viewport: vp, scheme, storage: { 'mk-lang': lang } });
      await page.goto(url);
      if (screen === 'archive') await page.setInputFiles('#fileIn', [{ name: 'Very-Long-Original-Supplier-Invoice-Name-2026-11-0001.pdf', mimeType: 'application/pdf', buffer: Buffer.from('a') }]);
      const tag = `${screen} ${vpName} ${lang} ${scheme}`;
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`overflow: ${tag}`, ov <= 1, `excess ${ov}px`);
      if (screen === 'archive') {
        const small = await page.$$eval('button:not(.mk-skip), .mk-input, .mk-chip', els => els.filter(e => e.offsetParent && e.getBoundingClientRect().height < 44).map(e => e.id || e.textContent.trim()));
        check(`targets ≥44px: ${tag}`, small.length === 0, small.join(','));
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const overlap = await page.evaluate(() => { const last = [...document.querySelectorAll('main .mk-card')].pop().getBoundingClientRect().bottom; const bar = document.querySelector('.mk-actionbar').getBoundingClientRect().top; return last - bar; });
        check(`action bar does not cover content: ${tag}`, overlap <= 0, `overlap ${overlap}px`);
        check(`dir matches lang: ${tag}`, await page.evaluate(l => document.dir === (l === 'en' ? 'ltr' : 'rtl'), lang));
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      check(`no errors: ${tag}`, page.errors.length === 0, page.errors.join('|'));
      if (!ARGS.has('--no-shots') && (vpName === 'phone' || vpName === 'laptop'))
        await page.screenshot({ path: path.join(SHOTS, `after-${screen}-${vpName}-${lang}-${scheme}.png`), fullPage: true });
      await ctx.close();
    }
  }
}

async function axe(browser) {
  if (ARGS.has('--no-axe')) { results.push('SKIP  axe (flag)'); return; }
  for (const [url, screen] of [[URL_INDEX, 'archive'], [URL_GALLERY, 'gallery']]) for (const lang of ['ar', 'en']) for (const scheme of ['light', 'dark']) {
    const { ctx, page } = await newPage(browser, { scheme, storage: { 'mk-lang': lang } });
    await page.goto(url);
    try { const local = axePath(); await page.addScriptTag(local ? { path: local } : { url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js' }); }
    catch (e) { results.push(`SKIP  axe ${screen} ${lang} ${scheme} — could not load axe-core (${e.message.split('\n')[0]})`); await ctx.close(); continue; }
    const v = await page.evaluate(async () => (await axe.run(document, { resultTypes: ['violations'] })).violations.map(x => ({ id: x.id, impact: x.impact, n: x.nodes.length })));
    const serious = v.filter(x => x.impact === 'serious' || x.impact === 'critical');
    check(`axe ${screen} ${lang} ${scheme}: 0 serious/critical`, serious.length === 0, v.map(x => `${x.id}(${x.impact}×${x.n})`).join(', '));
    await ctx.close();
  }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();
  try { await functional(browser); await parity(browser); await matrix(browser); await axe(browser); }
  finally { await browser.close(); server.close(); }
  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
