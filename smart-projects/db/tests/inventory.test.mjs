// Tests for migration 009: purchase order totals and status machine, receiving through the ledger,
// moving average cost, impossibility of negative stock (also under concurrency), append-only history, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const api2 = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
let seq = 0;
const no = (p) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;

async function as(tenantId, userId, fn, { commit = false, client = api } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };

async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Inv ${k}`, `admin@${k}.inv.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.inv.test`])).id;
  const x = { id, admin };
  await as(id, admin, async (c) => {
    x.branch = (await one(c, 'SELECT id FROM sp.branches LIMIT 1')).id;
    x.supplier = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('supplier','مصنع') RETURNING id")).id;
    x.customer = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('customer','عميل') RETURNING id")).id;
    x.project = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id")).id;
    const cat = async (kind) => (await one(c, "INSERT INTO sp.item_categories (key, kind, name_ar, name_en) VALUES ($1,$1,$1,$1) RETURNING id", [kind])).id;
    const catFabric = await cat('fabric'), catTrack = await cat('track'), catService = await cat('service');
    x.fabric = (await one(c, "INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price, fabric_width_mm) VALUES ($1,'fabric','F1','قماش','m',95,1400) RETURNING id", [catFabric])).id;
    x.track = (await one(c, "INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','T1','سكة','m',45) RETURNING id", [catTrack])).id;
    x.service = (await one(c, "INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'service','S1','تركيب','each',50) RETURNING id", [catService])).id;
    x.w1 = (await one(c, "INSERT INTO sp.warehouses (branch_id, code, name) VALUES ($1,'MAIN','الرئيسي') RETURNING id", [x.branch])).id;
    x.w2 = (await one(c, "INSERT INTO sp.warehouses (branch_id, code, name) VALUES ($1,'SHOW','المعرض') RETURNING id", [x.branch])).id;
  }, { commit: true });
  return x;
}
const po = async (c, x, lines, extra = {}) => {
  const id = (await one(c, 'INSERT INTO sp.purchase_orders (number, supplier_contact_id, warehouse_id, project_id) VALUES ($1,$2,$3,$4) RETURNING id',
    [no('PO'), extra.supplier ?? x.supplier, x.w1, extra.project ?? null])).id;
  const ids = [];
  for (const l of lines) ids.push((await one(c, `INSERT INTO sp.purchase_order_lines (po_id, item_id, description, quantity, unit, unit_cost, vat_rate)
    VALUES ($1,$2,'بند',$3,'m',$4,$5) RETURNING id`, [id, l.item, l.qty, l.cost, l.vat ?? 15])).id);
  return { id, lines: ids };
};
const setStatus = (c, id, s) => c.query('UPDATE sp.purchase_orders SET status = $2 WHERE id = $1', [id, s]);
const approve = async (c, id) => { for (const s of ['pending_approval', 'approved', 'sent']) await setStatus(c, id, s); };
const doc = async (c, kind, x, extra = {}) => (await one(c,
  'INSERT INTO sp.stock_documents (number, kind, warehouse_id, to_warehouse_id, project_id, po_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
  [no(kind), kind, extra.warehouse ?? x.w1, extra.to ?? null, extra.project ?? null, extra.po ?? null, extra.note ?? null])).id;
const move = (c, d, item, wh, qty, extra = {}) => c.query(
  'INSERT INTO sp.stock_movements (document_id, item_id, warehouse_id, quantity, unit_cost, po_line_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
  [d, item, wh, qty, extra.cost ?? null, extra.poLine ?? null]).then((r) => r.rows[0]);
const level = (c, item, wh) => one(c, 'SELECT quantity, avg_cost FROM sp.stock_levels WHERE item_id = $1 AND warehouse_id = $2', [item, wh]);

before(async () => {
  await owner.connect(); await api.connect(); await api2.connect();
  T.a = await setup('a'); T.b = await setup('b');
});
after(async () => { await owner.end(); await api.end(); await api2.end(); });

test('purchase order totals, supplier rule, status machine and locking', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const p = await po(c, x, [{ item: x.fabric, qty: '12.5', cost: '52' }, { item: x.track, qty: '7', cost: '25.35', vat: 0 }]);
    const t = await one(c, 'SELECT subtotal, vat, total FROM sp.purchase_orders WHERE id = $1', [p.id]);
    assert.deepEqual([t.subtotal, t.vat, t.total], ['827.45', '97.50', '924.95'], '650 + 177.45; VAT 15% of 650 only');
    await fails(c, () => po(c, x, [], { supplier: x.customer }), /must be a supplier/);
    await fails(c, () => setStatus(c, p.id, 'sent'), /invalid purchase order transition draft → sent/);
    await fails(c, () => setStatus(c, p.id, 'received'), /invalid purchase order transition/);
    await setStatus(c, p.id, 'pending_approval');
    await fails(c, () => c.query('UPDATE sp.purchase_order_lines SET quantity = 1 WHERE id = $1', [p.lines[0]]), /locked \(pending_approval\)/);
    await fails(c, () => c.query("UPDATE sp.purchase_orders SET notes = 'x' WHERE id = $1", [p.id]), /locked/);
    await setStatus(c, p.id, 'approved');
    await fails(c, () => setStatus(c, p.id, 'partially_received'), /invalid purchase order transition approved → partially_received/, 'only receiving does that');
    const empty = await po(c, x, []);
    await fails(c, () => setStatus(c, empty.id, 'pending_approval'), /at least one line/);
  });
});

test('receiving: partial then full, through the ledger only; over-receipt refused', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const p = await po(c, x, [{ item: x.fabric, qty: '20', cost: '50' }, { item: x.track, qty: '6', cost: '25' }]);
    const early = await doc(c, 'receipt', x, { po: p.id });
    await fails(c, () => move(c, early, x.fabric, x.w1, 5, { poLine: p.lines[0] }), /cannot receive against a draft/);
    await approve(c, p.id);
    const r1 = await doc(c, 'receipt', x, { po: p.id });
    const m = await move(c, r1, x.fabric, x.w1, '12.5', { poLine: p.lines[0], cost: '1' });
    assert.equal(m.unit_cost, '50.0000', 'receipts are valued at the order cost, whatever is sent');
    assert.equal((await one(c, 'SELECT status FROM sp.purchase_orders WHERE id = $1', [p.id])).status, 'partially_received');
    assert.equal((await one(c, 'SELECT received_qty FROM sp.purchase_order_lines WHERE id = $1', [p.lines[0]])).received_qty, '12.500');
    await fails(c, () => move(c, r1, x.fabric, x.w1, 8, { poLine: p.lines[0] }), /exceeds the open quantity 7.500/);
    await fails(c, () => move(c, r1, x.track, x.w1, 1, { poLine: p.lines[0] }), /does not belong/);
    await fails(c, () => move(c, r1, x.fabric, x.w2, 1, { poLine: p.lines[0] }), /does not match its receipt document/);
    await fails(c, () => setStatus(c, p.id, 'cancelled'), /invalid purchase order transition|close the order/);
    const r2 = await doc(c, 'receipt', x, { po: p.id });
    await move(c, r2, x.fabric, x.w1, '7.5', { poLine: p.lines[0] });
    await move(c, r2, x.track, x.w1, 6, { poLine: p.lines[1] });
    assert.equal((await one(c, 'SELECT status FROM sp.purchase_orders WHERE id = $1', [p.id])).status, 'received');
    assert.deepEqual(await level(c, x.fabric, x.w1), { quantity: '20.000', avg_cost: '50.0000' });
    // The application cannot write receiving results itself.
    await fails(c, () => c.query('UPDATE sp.purchase_order_lines SET received_qty = 0 WHERE id = $1', [p.lines[0]]), /permission denied/);
    await fails(c, () => c.query('UPDATE sp.stock_levels SET quantity = 999'), /permission denied/);
    // Short-close a partially received order.
    const q = await po(c, x, [{ item: x.track, qty: 10, cost: 25 }]);
    await approve(c, q.id);
    await move(c, await doc(c, 'receipt', x, { po: q.id }), x.track, x.w1, 4, { poLine: q.lines[0] });
    await setStatus(c, q.id, 'closed');
    await fails(c, async () => move(c, await doc(c, 'receipt', x, { po: q.id }), x.track, x.w1, 1, { poLine: q.lines[0] }), /closed purchase order/);
  });
});

test('moving average cost, issues at average, returns, transfers, adjustments', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const a = await doc(c, 'adjustment', x, { warehouse: x.w2, note: 'رصيد افتتاحي' });
    await move(c, a, x.track, x.w2, 10, { cost: 50 });
    await move(c, a, x.track, x.w2, 10, { cost: 60 });
    assert.deepEqual(await level(c, x.track, x.w2), { quantity: '20.000', avg_cost: '55.0000' });
    const i = await doc(c, 'issue', x, { warehouse: x.w2, project: x.project });
    const out = await move(c, i, x.track, x.w2, -5);
    assert.deepEqual([out.unit_cost, out.project_id], ['55.0000', x.project], 'issued at the average cost, tagged with the project');
    await fails(c, () => move(c, i, x.track, x.w2, 5), /does not match its issue document/);
    const r = await doc(c, 'return', x, { warehouse: x.w2, project: x.project });
    await move(c, r, x.track, x.w2, 2, { cost: 55 });
    assert.deepEqual(await level(c, x.track, x.w2), { quantity: '17.000', avg_cost: '55.0000' });
    // Transfer: out at average, in at the same cost.
    const t = await doc(c, 'transfer', x, { warehouse: x.w2, to: x.w1 });
    const o = await move(c, t, x.track, x.w2, -7);
    await move(c, t, x.track, x.w1, 7, { cost: o.unit_cost });
    assert.equal((await level(c, x.track, x.w2)).quantity, '10.000');
    await fails(c, () => move(c, t, x.track, x.w1, -1), /does not match its transfer document/);
    // Adjustments need a reason; services are not stocked.
    await fails(c, () => doc(c, 'adjustment', x), /stock_documents_check/);
    await fails(c, () => move(c, a, x.service, x.w2, 1, { cost: 1 }), /services are not stocked/);
    await fails(c, () => doc(c, 'issue', x), /stock_documents_check/, 'issues need a project');
  });
});

test('negative stock is impossible, including two concurrent issues', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const d = await doc(c, 'adjustment', x, { warehouse: x.w2, note: 'جرد' });
    await move(c, d, x.fabric, x.w2, 15, { cost: 40 });
  }, { commit: true });
  await as(x.id, x.admin, async (c) => {
    const d = await doc(c, 'issue', x, { warehouse: x.w2, project: x.project });
    await fails(c, () => move(c, d, x.fabric, x.w2, '-15.001'), /stock_not_negative/);
  });
  // Two sessions each issue 10 of 15: one must fail, never both succeed.
  const issue = (client) => as(x.id, x.admin, async (c) => {
    const d = await doc(c, 'issue', x, { warehouse: x.w2, project: x.project });
    await move(c, d, x.fabric, x.w2, -10);
    await new Promise((r) => setTimeout(r, 150));
  }, { commit: true, client });
  const results = await Promise.allSettled([issue(api), issue(api2)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(String(results.find((r) => r.status === 'rejected').reason), /stock_not_negative/);
  assert.equal((await as(x.id, x.admin, (c) => level(c, x.fabric, x.w2))).quantity, '5.000');
});

test('the ledger is append-only', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query('UPDATE sp.stock_movements SET quantity = 1'), /permission denied/);
    await fails(c, () => c.query('DELETE FROM sp.stock_movements'), /permission denied/);
    await fails(c, () => c.query("UPDATE sp.stock_documents SET note = 'x'"), /permission denied/);
  });
  // Even the owner cannot rewrite history.
  await owner.query('BEGIN');
  await owner.query("SELECT set_config('app.tenant_id', $1, true)", [x.id]);
  await assert.rejects(owner.query('DELETE FROM sp.stock_movements'), /append-only/);
  await owner.query('ROLLBACK'); await owner.query('BEGIN');
  await assert.rejects(owner.query('TRUNCATE sp.stock_documents CASCADE'), /append-only/);
  await owner.query('ROLLBACK');
});

test('another tenant sees and touches nothing', async () => {
  const ids = await as(T.a.id, T.a.admin, async (c) => ({ po: (await po(c, T.a, [{ item: T.a.fabric, qty: 1, cost: 1 }])).id }), { commit: true });
  await as(T.b.id, T.b.admin, async (c) => {
    assert.equal((await c.query('SELECT 1 FROM sp.purchase_orders WHERE id = $1', [ids.po])).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.stock_levels')).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.stock_movements')).rowCount, 0);
    // Using another tenant's warehouse or item is refused by the composite keys.
    const d = await doc(c, 'adjustment', T.b, { note: 'جرد' });
    await fails(c, () => move(c, d, T.a.fabric, T.b.w1, 1, { cost: 1 }), /foreign key/);
  });
});
