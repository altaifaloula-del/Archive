// Tests for migration 007: catalogue integrity, price history, sample tracking, opening ↔ item links.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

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
const cat = (c, key) => one(c, 'SELECT id FROM sp.item_categories WHERE key = $1', [key]).then((r) => r.id);
const fabric = (c, sku, extra = {}) => cat(c, 'curtain_fabric').then((id) => one(c,
  `INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price, cost_price, fabric_width_mm, pattern_repeat_mm, barcode)
   VALUES ($1,'fabric',$2,'قماش مخمل',$3,$4,$5,$6,$7,$8) RETURNING *`,
  [id, sku, extra.unit ?? 'm', extra.sale ?? 95, extra.cost ?? 52, extra.width ?? 2800, extra.repeat ?? 640, extra.barcode ?? null]));

before(async () => {
  await owner.connect(); await api.connect();
  for (const k of ['c', 'd']) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Catalog ${k}`, `admin@${k}.cat.test`, `Admin ${k}`]);
    T[k] = { id, admin: (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.cat.test`])).id };
    await as(id, T[k].admin, (c) => c.query('SELECT sp.seed_curtain_categories()'), { commit: true });
  }
});
after(async () => { await owner.end(); await api.end(); });

test('default curtain categories are seeded once', async () => {
  await as(T.c.id, null, async (c) => {
    assert.equal((await one(c, 'SELECT count(*)::int n FROM sp.item_categories')).n, 8);
    assert.equal((await one(c, 'SELECT sp.seed_curtain_categories() n')).n, 0, 'idempotent');
  });
});

test("an item's kind must match its category; fabrics need a width; linings need a type", async () => {
  await as(T.c.id, T.c.admin, async (c) => {
    const s = async (sql, p) => { await c.query('SAVEPOINT s'); try { await c.query(sql, p); return 'ok'; } catch (e) { return e.message; } finally { await c.query('ROLLBACK TO s'); } };
    const fab = await cat(c, 'curtain_fabric'), lin = await cat(c, 'lining'), trk = await cat(c, 'track');
    assert.match(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','X1','x','m',1)", [fab]), /foreign key/);
    assert.match(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'fabric','X2','x','m',1)", [fab]), /check constraint/);
    assert.match(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price, fabric_width_mm) VALUES ($1,'lining','X3','x','m',1,2800)", [lin]), /check constraint/);
    assert.equal(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','X4','سكة','m',1)", [trk]), 'ok');
    assert.match(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','bad sku!','x','m',1)", [trk]), /check constraint/);
    assert.match(await s("INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','X5','x','m',-1)", [trk]), /check constraint/);
  });
});

test('SKU and barcode are unique per tenant (but may repeat across tenants)', async () => {
  await as(T.c.id, T.c.admin, (c) => fabric(c, 'VEL-001', { barcode: '6281000000017' }), { commit: true });
  await assert.rejects(as(T.c.id, T.c.admin, (c) => fabric(c, 'VEL-001')), /duplicate key/);
  await assert.rejects(as(T.c.id, T.c.admin, (c) => fabric(c, 'VEL-002', { barcode: '6281000000017' })), /duplicate key/);
  await as(T.d.id, T.d.admin, (c) => fabric(c, 'VEL-001', { barcode: '6281000000017' }), { commit: true });
});

test('the supplier must be a supplier contact', async () => {
  await as(T.c.id, T.c.admin, async (c) => {
    const cust = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('customer','عميل') RETURNING id")).id;
    const sup = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('supplier','مصنع') RETURNING id")).id;
    const it = await fabric(c, 'VEL-SUP');
    await c.query('SAVEPOINT s');
    await assert.rejects(c.query('UPDATE sp.items SET supplier_contact_id = $1 WHERE id = $2', [cust, it.id]), /must be a contact of kind supplier/);
    await c.query('ROLLBACK TO s');
    await c.query('UPDATE sp.items SET supplier_contact_id = $1 WHERE id = $2', [sup, it.id]);
  });
});

test('every price change is kept in an append-only history', async () => {
  await as(T.c.id, T.c.admin, async (c) => {
    const it = await fabric(c, 'VEL-PRICE');
    await c.query('UPDATE sp.items SET sale_price = 110 WHERE id = $1', [it.id]);
    await c.query("UPDATE sp.items SET name_ar = 'اسم جديد' WHERE id = $1", [it.id]);   // no price change → no history row
    await c.query('UPDATE sp.items SET cost_price = 60 WHERE id = $1', [it.id]);
    const h = (await c.query('SELECT sale_price, cost_price, changed_by FROM sp.item_price_history WHERE item_id = $1 ORDER BY id', [it.id])).rows;
    assert.deepEqual(h.map((x) => [x.sale_price, x.cost_price]), [['95.00', '52.00'], ['110.00', '52.00'], ['110.00', '60.00']]);
    assert.ok(h.every((x) => x.changed_by === T.c.admin));
  });
  await assert.rejects(as(T.c.id, null, (c) => c.query('DELETE FROM sp.item_price_history')), /permission denied/);
  await assert.rejects(as(T.c.id, null, (c) => c.query('UPDATE sp.item_price_history SET sale_price = 0')), /permission denied/);
});

test('samples: checkout needs exactly one holder; every status change is logged', async () => {
  await as(T.c.id, T.c.admin, async (c) => {
    const it = await fabric(c, 'VEL-SMP');
    const client = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('customer','أم خالد') RETURNING id")).id;
    const s = (await one(c, "INSERT INTO sp.samples (item_id, code, location) VALUES ($1,'S-1','رف أ') RETURNING id", [it.id])).id;
    await c.query('SAVEPOINT x');
    await assert.rejects(c.query("UPDATE sp.samples SET status = 'checked_out' WHERE id = $1", [s]), /check constraint/);
    await c.query('ROLLBACK TO x');
    await assert.rejects(c.query("UPDATE sp.samples SET holder_contact_id = $2 WHERE id = $1", [s, client]), /check constraint/, 'holder without checkout');
    await c.query('ROLLBACK TO x');
    await c.query("SELECT set_config('app.change_note', 'للمقارنة مع لون الكنب', true)");
    await c.query("UPDATE sp.samples SET status = 'checked_out', holder_contact_id = $2, checked_out_at = now(), due_back_at = current_date + 3 WHERE id = $1", [s, client]);
    await c.query("SELECT set_config('app.change_note', '', true)");
    await c.query("UPDATE sp.samples SET status = 'available', holder_contact_id = NULL, due_back_at = NULL, checked_out_at = NULL WHERE id = $1", [s]);
    await c.query("UPDATE sp.samples SET status = 'lost' WHERE id = $1", [s]);
    await c.query("UPDATE sp.samples SET status = 'available' WHERE id = $1", [s]);
    const m = (await c.query('SELECT action, contact_id, note, by_user FROM sp.sample_movements WHERE sample_id = $1 ORDER BY id', [s])).rows;
    assert.deepEqual(m.map((x) => x.action), ['created', 'checkout', 'return', 'lost', 'found']);
    assert.equal(m[1].contact_id, client);
    assert.equal(m[1].note, 'للمقارنة مع لون الكنب');
    assert.equal(m[1].by_user, T.c.admin);
  });
  await assert.rejects(as(T.c.id, null, (c) => c.query('DELETE FROM sp.sample_movements')), /permission denied/);
});

test('openings can only use the right kind of catalogue item', async () => {
  await as(T.c.id, T.c.admin, async (c) => {
    const branch = (await one(c, 'SELECT id FROM sp.branches')).id, type = (await one(c, "SELECT id FROM sp.project_types WHERE key='general'")).id;
    const p = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) VALUES ($1,$2,'x') RETURNING id", [branch, type])).id;
    const site = (await one(c, "INSERT INTO sp.sites (project_id, name) VALUES ($1,'s') RETURNING id", [p])).id;
    const floor = (await one(c, "INSERT INTO sp.floors (project_id, site_id, name) VALUES ($1,$2,'f') RETURNING id", [p, site])).id;
    const room = (await one(c, "INSERT INTO sp.rooms (project_id, floor_id, name) VALUES ($1,$2,'r') RETURNING id", [p, floor])).id;
    const fab = await fabric(c, 'VEL-OPN');
    const track = (await one(c, "INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','TRK-1','سكة','m',40) RETURNING id", [await cat(c, 'track')])).id;
    const ins = (product, f, t) => c.query(`INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount, length_type, fabric_item_id, track_item_id)
      VALUES ($1,$2,'w',$3,1000,1000,'recess',$4,$5,$6)`, [p, room, product, product === 'curtain' ? 'sill' : null, f, t]);
    await ins('curtain', fab.id, track);
    await c.query('SAVEPOINT s');
    await assert.rejects(ins('curtain', track, null), /foreign key/, 'a track is not a fabric');
    await c.query('ROLLBACK TO s');
    await assert.rejects(ins('roller_blind', fab.id, null), /foreign key/, 'a curtain fabric is not a blind fabric');
    await c.query('ROLLBACK TO s');
    await assert.rejects(ins('curtain', fab.id, fab.id), /foreign key/, 'a fabric is not a track');
    await c.query('ROLLBACK TO s');
    await assert.rejects(c.query('DELETE FROM sp.items WHERE id = $1', [fab.id]), /foreign key/, 'an item in use cannot be deleted');
  });
});

test('tenants never see each other’s catalogue, prices or samples', async () => {
  await as(T.d.id, null, async (c) => {
    const skus = (await c.query('SELECT sku FROM sp.items')).rows.map((r) => r.sku);
    assert.deepEqual(skus, ['VEL-001'], 'only its own');
    assert.equal((await c.query("SELECT 1 FROM sp.item_price_history h JOIN sp.items i ON i.id = h.item_id WHERE i.sku <> 'VEL-001'")).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.samples')).rowCount, 0);
  });
});
