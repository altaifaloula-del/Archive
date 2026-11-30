// Builds docs/23-test-report.md: every test of every suite, by file, with the results of a full run (npm test log).
//   node scripts/test-inventory.mjs <npm-test.log> [perf.log]
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const log = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : '';
const perf = process.argv[3] && existsSync(process.argv[3]) ? readFileSync(process.argv[3], 'utf8') : '';
const suites = [
  ['محرك القياس والتسعير وZATCA', 'packages/measure/src', /\.test\.ts$/],
  ['قاعدة البيانات', 'db/tests', /\.test\.mjs$/],
  ['واجهة API (وحدات + HTTP)', 'apps/api/src', /\.test\.ts$/],
  ['المتصفح (Chromium)', 'e2e', /\.e2e\.test\.mjs$/],
];
const walk = (d) => readdirSync(join(ROOT, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === 'node_modules' || e.name === 'dist' ? [] : walk(join(d, e.name))) : [join(d, e.name)]);
const totals = [...log.matchAll(/^# tests (\d+)\n# suites \d+\n# pass (\d+)\n# fail (\d+)/gm)].map((m) => ({ tests: +m[1], pass: +m[2], fail: +m[3] }));
const totals2 = totals.length ? totals : [...log.matchAll(/^# tests (\d+)[\s\S]*?^# pass (\d+)\n# fail (\d+)/gm)].map((m) => ({ tests: +m[1], pass: +m[2], fail: +m[3] }));
const checks = [...log.matchAll(/^✓ (.+)$/gm)].map((m) => m[1]);
let out = `# SMART PROJECTS — قائمة الاختبارات ونتائجها\n\n- مولَّد آلياً بـ \`node scripts/test-inventory.mjs\` من سجل التشغيل الكامل (\`npm test\`).\n- التاريخ: ${new Date().toISOString().slice(0, 10)}\n\n## النتائج\n| المجموعة | الاختبارات | نجح | فشل |\n|---|---|---|---|\n`;
suites.forEach(([name], i) => { const t = totals2[i]; out += `| ${name} | ${t?.tests ?? '—'} | ${t?.pass ?? '—'} | ${t?.fail ?? '—'} |\n`; });
const sum = totals2.reduce((a, t) => ({ tests: a.tests + t.tests, pass: a.pass + t.pass, fail: a.fail + t.fail }), { tests: 0, pass: 0, fail: 0 });
out += `| **المجموع** | **${sum.tests}** | **${sum.pass}** | **${sum.fail}** |\n\n`;
if (checks.length) out += `### فحوص قاعدة البيانات الإضافية (test-db.sh)\n${checks.map((c) => `- ✓ ${c}`).join('\n')}\n\n`;
const table = perf.match(/┌[\s\S]*┘/);
if (table) out += `### اختبار الأداء (\`npm run test:perf\`)\n\`\`\`\n${table[0]}\n\`\`\`\n${(perf.match(/"concurrency": \{[\s\S]*?\}/) ?? [''])[0].replace(/\s+/g, ' ')}\n\n`;
out += `## القائمة الكاملة\n`;
for (const [name, dir, re] of suites) {
  const files = walk(dir).filter((f) => re.test(f)).sort();
  out += `\n### ${name}\n`;
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    const names = [...src.matchAll(/^\s*(?:describe|test)\(\s*(['`])((?:\\.|(?!\1).)*)\1/gm)].map((m) => m[2].replace(/\\'/g, "'"));
    const dyn = [...src.matchAll(/^\s*test\(`([^`]*)\$\{/gm)].length;
    out += `\n**\`${f}\`** (${names.length}${dyn ? ` + ${dyn} لكل لغة` : ''})\n${names.map((n) => `- ${n}`).join('\n')}\n`;
  }
}
writeFileSync(join(ROOT, 'docs/23-test-report.md'), out);
console.log(`docs/23-test-report.md: ${sum.tests} tests`);
