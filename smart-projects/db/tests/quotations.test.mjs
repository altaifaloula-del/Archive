// Tests for migration 008: totals in SQL (and their equality with packages/measure pricing.ts),
// version status machine, locking, uniqueness rules, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import pg from 'pg';

const require = createRequire(import.meta.url);
const { quoteTotals } = require('../../packages/measure/dist/pricing.js');

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];

async function as(tenantId, userId, fn, { commit = false } = {}) {
  await api.query('BEGIN');
  try {
    await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(api);
    await api.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await api.query('ROLLBACK').catch(() => {}); throw e; }
}
async function quotation(c, k) {
  const q = (await one(c, "INSERT INTO sp.quotations (project_id, number, title) VALUES ($1, 'Q-' || gen_random_uuid(), 'عرض') RETURNING id", [T[k].project])).id;
  const v = (await one(c, 'INSERT INTO sp.quotation_versions (quotation_id, version) VALUES ($1, 1) RETURNING id', [q])).id;
  return { q, v };
}
const line = (c, v, l) => c.query(
  `INSERT INTO sp.quotation_lines (version_id, kind, description, quantity, unit, unit_price, discount_pct, vat_rate, unit_cost)
   VALUES ($1,'material','بند',$2,'m',$3,$4,$5,$6) RETURNING id`, [v, l.quantity, l.unitPrice, l.discountPct ?? 0, l.vatRate ?? 15, l.unitCost ?? null]);
const totals = (c, v) => one(c, 'SELECT subtotal, discount_amount, taxable, vat, total, cost, cost_complete, margin_pct, vat_breakdown FROM sp.quotation_versions WHERE id = $1', [v]);

before(async () => {
  await owner.connect(); await api.connect();
  for (const k of ['q', 'r']) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Quote ${k}`, `admin@${k}.quote.test`, `Admin ${k}`]);
    T[k] = { id, admin: (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.quote.test`])).id };
    T[k].project = await as(id, T[k].admin, async (c) => (await one(c,
      "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id")).id, { commit: true });
  }
});
after(async () => { await owner.end(); await api.end(); });

test('totals follow every line change and the header discount (worked example)', async () => {
  await as(T.q.id, T.q.admin, async (c) => {
    const { v } = await quotation(c, 'q');
    const lines = [
      { quantity: '14.2', unitPrice: '95', unitCost: '52' }, { quantity: '6.9', unitPrice: '30', unitCost: '14' },
      { quantity: '2.3', unitPrice: '45', unitCost: '25' }, { quantity: '2.3', unitPrice: '35', unitCost: '20' },
      { quantity: '1', unitPrice: '150', unitCost: '90' },
    ];
    const ids = [];
    for (const l of lines) ids.push((await line(c, v, l)).rows[0].id);
    await c.query('UPDATE sp.quotation_versions SET discount_pct = 5 WHERE id = $1', [v]);
    let t = await totals(c, v);
    assert.deepEqual([t.subtotal, t.discount_amount, t.taxable, t.vat, t.total, t.cost, t.margin_pct], ['1890.00', '94.50', '1795.50', '269.33', '2064.83', '1028.50', '42.7']);
    await c.query('DELETE FROM sp.quotation_lines WHERE id = $1', [ids[4]]);
    await c.query('UPDATE sp.quotation_lines SET quantity = 15 WHERE id = $1', [ids[0]]);
    t = await totals(c, v);
    assert.equal(t.subtotal, '1816.00', '1425 + 207 + 103.50 + 80.50');
  });
});

function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

test('SQL and TypeScript give identical totals on 300 random quotations', async () => {
  const r = rng(6062026);
  const dec = (max, places) => (Math.floor(r() * max * 10 ** places) / 10 ** places).toFixed(places);
  await as(T.q.id, T.q.admin, async (c) => {
    for (let k = 0; k < 300; k++) {
      const { v } = await quotation(c, 'q');
      const n = 1 + Math.floor(r() * 8);
      const lines = Array.from({ length: n }, () => ({
        quantity: dec(50, 3), unitPrice: dec(2000, 2), discountPct: r() < 0.3 ? dec(30, 2) : '0',
        vatRate: [0, 5, 15, 15, 15][Math.floor(r() * 5)].toString(), unitCost: r() < 0.7 ? dec(1500, 2) : null,
      }));
      for (const l of lines) await line(c, v, l);
      const h = r() < 0.5 ? dec(20, 2) : '0';
      await c.query('UPDATE sp.quotation_versions SET discount_pct = $2 WHERE id = $1', [v, h]);
      const db = await totals(c, v), ts = quoteTotals(lines, h);
      const ctx = JSON.stringify({ lines, h });
      assert.deepEqual([db.subtotal, db.discount_amount, db.taxable, db.vat, db.total], [ts.subtotal, ts.discount, ts.taxable, ts.vat, ts.total], ctx);
      assert.equal(db.cost, ts.cost, ctx);
      assert.equal(db.cost_complete, ts.costComplete, ctx);
      assert.equal(db.margin_pct == null ? null : Number(db.margin_pct), ts.marginPct, ctx);
      assert.deepEqual(db.vat_breakdown.map((x) => [Number(x.rate), Number(x.vat)]), ts.vatByRate.map((x) => [Number(x.rate), Number(x.vat)]), ctx);
    }
  });
});

test('status machine and locking', async () => {
  await as(T.q.id, T.q.admin, async (c) => {
    const { q, v } = await quotation(c, 'q');
    const set = (s) => c.query('UPDATE sp.quotation_versions SET status = $2 WHERE id = $1', [v, s]);
    const fails = async (fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };
    await fails(() => set('pending_approval'), /at least one line/);
    const l = (await line(c, v, { quantity: '1', unitPrice: '100' })).rows[0].id;
    await fails(() => set('sent'), /invalid quotation transition draft → sent/);
    await set('pending_approval');
    const s1 = await one(c, 'SELECT submitted_by FROM sp.quotation_versions WHERE id = $1', [v]);
    assert.equal(s1.submitted_by, T.q.admin);
    await fails(() => c.query('UPDATE sp.quotation_lines SET unit_price = 1 WHERE id = $1', [l]), /locked \(pending_approval\)/);
    await fails(() => line(c, v, { quantity: '1', unitPrice: '1' }), /locked/);
    await fails(() => c.query('UPDATE sp.quotation_versions SET discount_pct = 10 WHERE id = $1', [v]), /locked/);
    await set('approved');
    await set('sent');
    await fails(() => set('draft'), /invalid quotation transition sent → draft/);
    await set('accepted');
    await fails(() => set('superseded'), /invalid quotation transition accepted → superseded/);
    // Only one open and one accepted version per quotation.
    await c.query('INSERT INTO sp.quotation_versions (quotation_id, version) VALUES ($1, 2)', [q]);
    await fails(() => c.query('INSERT INTO sp.quotation_versions (quotation_id, version) VALUES ($1, 3)', [q]), /duplicate key/);
    await fails(() => c.query("INSERT INTO sp.quotation_versions (quotation_id, version, status) VALUES ($1, 9, 'approved')", [q]), /starts as draft/);
  });
});

test('versions are history: the API role cannot delete them', async () => {
  await assert.rejects(as(T.q.id, T.q.admin, (c) => c.query('DELETE FROM sp.quotation_versions')), /permission denied/);
  // A quotation still in draft can be removed as a whole.
  await as(T.q.id, T.q.admin, async (c) => {
    const { q, v } = await quotation(c, 'q');
    await line(c, v, { quantity: '1', unitPrice: '5' });
    await c.query('DELETE FROM sp.quotations WHERE id = $1', [q]);
    assert.equal((await c.query('SELECT 1 FROM sp.quotation_lines WHERE version_id = $1', [v])).rowCount, 0);
  });
});

test('another tenant sees nothing', async () => {
  const ids = await as(T.q.id, T.q.admin, async (c) => { const x = await quotation(c, 'q'); await line(c, x.v, { quantity: '1', unitPrice: '9' }); return x; }, { commit: true });
  await as(T.r.id, T.r.admin, async (c) => {
    assert.equal((await c.query('SELECT 1 FROM sp.quotations WHERE id = $1', [ids.q])).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.quotation_lines WHERE version_id = $1', [ids.v])).rowCount, 0);
    assert.equal((await c.query("UPDATE sp.quotation_versions SET notes = 'x' WHERE id = $1", [ids.v])).rowCount, 0);
  });
});
