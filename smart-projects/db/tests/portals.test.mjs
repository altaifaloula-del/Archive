// Tests for migration 012: maintenance request lifecycle and one-time rating, RFQ quoting window and frozen lines,
// append-only approvals / acknowledgements / messages, files kept unchanged, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
let seq = 0;
const no = (p) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

async function as(tenantId, userId, fn, { commit = false } = {}) {
  await api.query('BEGIN');
  try {
    await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(api);
    await api.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await api.query('ROLLBACK').catch(() => {}); throw e; }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };

async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Portal ${k}`, `admin@${k}.portal.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.portal.test`])).id;
  const x = { id, admin };
  await as(id, admin, async (c) => {
    x.customer = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('customer','عميل') RETURNING id")).id;
    x.supplier = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('supplier','مورد') RETURNING id")).id;
    x.project = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name, client_contact_id) SELECT b.id, t.id, 'p', $1 FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id", [x.customer])).id;
    const cat = (await one(c, "INSERT INTO sp.item_categories (key, kind, name_ar, name_en) VALUES ('track','track','سكك','Tracks') RETURNING id")).id;
    x.item = (await one(c, "INSERT INTO sp.items (category_id, kind, sku, name_ar, unit, sale_price) VALUES ($1,'track','T1','سكة','m',45) RETURNING id", [cat])).id;
  }, { commit: true });
  return x;
}
const request = (c, x) => one(c, `INSERT INTO sp.maintenance_requests (number, project_id, title, source, under_warranty) VALUES ($1,$2,'المحرك لا يعمل','portal',true) RETURNING id`,
  [no('MR'), x.project]).then((r) => r.id);
const setStatus = (c, id, s, extra = '') => c.query(`UPDATE sp.maintenance_requests SET status = $2${extra} WHERE id = $1`, [id, s]);

before(async () => { await owner.connect(); await api.connect(); T.a = await setup('a'); T.b = await setup('b'); });
after(async () => { await owner.end(); await api.end(); });

test('maintenance: lifecycle, resolution required, rated once after resolution', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query(`INSERT INTO sp.maintenance_requests (number, project_id, title, source, under_warranty, status) VALUES ($1,$2,'xxx','staff',false,'resolved')`, [no('MR'), x.project]), /starts open/);
    const r = await request(c, x);
    await fails(c, () => c.query('UPDATE sp.maintenance_requests SET rating = 5, rated_at = now() WHERE id = $1', [r]), /once it is resolved/);
    await fails(c, () => setStatus(c, r, 'closed'), /invalid maintenance transition open → closed/);
    await setStatus(c, r, 'scheduled');
    await fails(c, () => setStatus(c, r, 'resolved'), /maintenance_requests_check/, 'a resolution is required');
    await setStatus(c, r, 'resolved', ", resolution = 'تم استبدال المحرك'");
    assert.ok((await one(c, 'SELECT resolved_at FROM sp.maintenance_requests WHERE id = $1', [r])).resolved_at);
    await c.query("UPDATE sp.maintenance_requests SET rating = 4, rating_comment = 'سريع', rated_at = now() WHERE id = $1", [r]);
    await fails(c, () => c.query('UPDATE sp.maintenance_requests SET rating = 5 WHERE id = $1', [r]), /cannot be changed/);
    await setStatus(c, r, 'closed');
    await fails(c, () => c.query("UPDATE sp.maintenance_requests SET title = 'تغيير' WHERE id = $1", [r]), /the request is closed/);
  });
});

test('requests for quotation: suppliers only, quotes only while sent, lines frozen once sent', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const rfq = (await one(c, "INSERT INTO sp.rfqs (number, title) VALUES ($1, 'سكك') RETURNING id", [no('RFQ')])).id;
    const line = (await one(c, "INSERT INTO sp.rfq_lines (rfq_id, item_id, description, quantity, unit) VALUES ($1,$2,'سكة',40,'m') RETURNING id", [rfq, x.item])).id;
    await fails(c, () => c.query('INSERT INTO sp.rfq_suppliers (rfq_id, contact_id) VALUES ($1,$2)', [rfq, x.customer]), /only suppliers/);
    await c.query('INSERT INTO sp.rfq_suppliers (rfq_id, contact_id) VALUES ($1,$2)', [rfq, x.supplier]);
    await fails(c, () => c.query('INSERT INTO sp.rfq_quotes (rfq_id, contact_id, line_id, unit_price) VALUES ($1,$2,$3,24)', [rfq, x.supplier, line]), /is draft and does not take quotes/);
    await c.query("UPDATE sp.rfqs SET status = 'sent', sent_at = now() WHERE id = $1", [rfq]);
    await fails(c, () => c.query('UPDATE sp.rfq_lines SET quantity = 1 WHERE id = $1', [line]), /lines cannot change/);
    await c.query('INSERT INTO sp.rfq_quotes (rfq_id, contact_id, line_id, unit_price, lead_time_days) VALUES ($1,$2,$3,24,5)', [rfq, x.supplier, line]);
    await c.query('UPDATE sp.rfq_quotes SET unit_price = 23.5 WHERE rfq_id = $1', [rfq]);       // revise while open
    // A supplier who was not invited cannot quote.
    const other = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('supplier','غير مدعو') RETURNING id")).id;
    await fails(c, () => c.query('INSERT INTO sp.rfq_quotes (rfq_id, contact_id, line_id, unit_price) VALUES ($1,$2,$3,1)', [rfq, other, line]), /foreign key/);
    await c.query("UPDATE sp.rfqs SET status = 'closed' WHERE id = $1", [rfq]);
    await fails(c, () => c.query('UPDATE sp.rfq_quotes SET unit_price = 1 WHERE rfq_id = $1', [rfq]), /is closed/);
  });
});

test('approvals, acknowledgements and messages are kept as written', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("INSERT INTO sp.customer_approvals (project_id, contact_id, subject, decision) VALUES ($1,$2,'measurements','rejected')", [x.project, x.customer]), /customer_approvals_check/,
      'a rejection needs a reason');
    const a = (await one(c, "INSERT INTO sp.customer_approvals (project_id, contact_id, subject, ref_version, decision) VALUES ($1,$2,'measurements',1,'approved') RETURNING id", [x.project, x.customer])).id;
    await fails(c, () => c.query("UPDATE sp.customer_approvals SET decision = 'rejected' WHERE id = $1", [a]), /permission denied/);
    const m = (await one(c, "INSERT INTO sp.portal_messages (contact_id, project_id, direction, body) VALUES ($1,$2,'from_contact','متى موعد التركيب؟') RETURNING id", [x.customer, x.project])).id;
    await c.query('UPDATE sp.portal_messages SET read_at = now() WHERE id = $1', [m]);
    await fails(c, () => c.query("UPDATE sp.portal_messages SET body = 'x' WHERE id = $1", [m]), /cannot be edited/);
    await fails(c, () => c.query('DELETE FROM sp.portal_messages WHERE id = $1', [m]), /permission denied/);
    const data = Buffer.from('%PDF-1.4 test');
    const f = (await one(c, `INSERT INTO sp.files (entity, entity_id, project_id, title, filename, content_type, size_bytes, sha256, data)
      VALUES ('project', $1, $1, 'العقد', 'contract.pdf', 'application/pdf', $2, $3, $4) RETURNING id`, [x.project, data.length, createHash('sha256').update(data).digest('hex'), data])).id;
    await c.query("UPDATE sp.files SET visible_to_portal = true, title = 'العقد الموقّع' WHERE id = $1", [f]);
    await fails(c, () => c.query("UPDATE sp.files SET filename = 'x.pdf' WHERE id = $1", [f]), /upload a new version/);
    await fails(c, () => c.query(`INSERT INTO sp.files (entity, entity_id, title, filename, content_type, size_bytes, sha256, data)
      VALUES ('project', $1, 'x', 'x.exe', 'application/x-msdownload', 1, $2, '\\x00')`, [x.project, '0'.repeat(64)]), /files_content_type_check/);
    const audit = await one(c, "SELECT after FROM sp.audit_log WHERE entity = 'files' AND entity_id = $1 ORDER BY id LIMIT 1", [f]);
    assert.ok(audit && !('data' in audit.after), 'file bytes are not copied into the audit log');
  });
});

test('another tenant sees nothing', async () => {
  const id = await as(T.a.id, T.a.admin, (c) => request(c, T.a), { commit: true });
  await as(T.b.id, T.b.admin, async (c) => {
    assert.equal((await c.query('SELECT 1 FROM sp.maintenance_requests WHERE id = $1', [id])).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.portal_messages')).rowCount, 0);
    await fails(c, () => c.query("INSERT INTO sp.portal_messages (contact_id, direction, body) VALUES ($1,'to_contact','x')", [T.a.customer]), /foreign key/);
  });
});
