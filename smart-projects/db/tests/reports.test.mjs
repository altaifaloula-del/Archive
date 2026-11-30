// Tests for migration 014: the report export log is append-only and isolated per tenant; print settings keep the
// logo small and typed, and their audit trail never copies the image.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
async function as(tenantId, userId, fn) {
  await api.query('BEGIN');
  try {
    await api.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    return await fn(api);
  } finally { await api.query('ROLLBACK').catch(() => {}); }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };
async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`RPT ${k}`, `admin@${k}.rpt.test`, `Admin ${k}`]);
  return { id, admin: (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.rpt.test`])).id };
}
const exp = (c, n = 'RPT-1') => one(c, `INSERT INTO sp.report_exports (number, report_key, format, locale, row_count, sha256) VALUES ($1,'projects','csv','ar',3,$2) RETURNING id`, [n, 'a'.repeat(64)]);

before(async () => { await owner.connect(); await api.connect(); T.a = await setup('a'); T.b = await setup('b'); });
after(async () => { await owner.end(); await api.end(); });

test('export log: append-only, validated, isolated', async () => {
  await as(T.a.id, T.a.admin, async (c) => {
    const e = await exp(c);
    await fails(c, () => c.query('UPDATE sp.report_exports SET row_count = 0 WHERE id = $1', [e.id]), /permission denied|append-only/);
    await fails(c, () => c.query('DELETE FROM sp.report_exports WHERE id = $1', [e.id]), /permission denied|append-only/);
    await fails(c, () => c.query(`INSERT INTO sp.report_exports (number, report_key, format, locale, row_count, sha256) VALUES ('X','projects','pdf','ar',1,$1)`, ['a'.repeat(64)]), /format_check/);
    await fails(c, () => c.query(`INSERT INTO sp.report_exports (number, report_key, format, locale, row_count, sha256) VALUES ('Y','projects','csv','ar',1,'nothex')`), /sha256_check/);
    assert.equal((await one(c, 'SELECT exported_by FROM sp.report_exports WHERE id = $1', [e.id])).exported_by, T.a.admin);
  });
  await as(T.a.id, T.a.admin, async (c) => { await exp(c, 'RPT-A'); await c.query('COMMIT'); await c.query('BEGIN'); });
  await as(T.b.id, T.b.admin, async (c) => assert.equal((await one(c, "SELECT count(*)::int n FROM sp.report_exports WHERE number = 'RPT-A'")).n, 0));
});

test('print settings: logo up to 300 KB with its type; the audit keeps no image bytes', async () => {
  await as(T.a.id, T.a.admin, async (c) => {
    await fails(c, () => c.query("INSERT INTO sp.print_settings (logo) VALUES ('\\x89504e47')"), /print_settings_check/);
    await fails(c, () => c.query('INSERT INTO sp.print_settings (logo, logo_type) VALUES ($1, $2)', [Buffer.alloc(310 * 1024), 'image/png']), /logo_check/);
    await fails(c, () => c.query("INSERT INTO sp.print_settings (paper) VALUES ('A3')"), /paper_check/);
    await c.query('INSERT INTO sp.print_settings (logo, logo_type, paper) VALUES ($1, $2, $3)', [Buffer.alloc(2048, 7), 'image/png', 'A5']);
    const a = await one(c, "SELECT after FROM sp.audit_log WHERE entity = 'print_settings' ORDER BY occurred_at DESC LIMIT 1");
    assert.equal(a.after.has_logo, true);
    assert.equal(a.after.paper, 'A5');
    assert.ok(!('logo' in a.after));
  });
});
