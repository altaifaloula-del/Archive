// Tests for migration 010: work orders frozen from approved measurements, progress rules, installation bookings
// (no double booking, also concurrently), checklist before completion, photos as evidence, signed handovers, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const api2 = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
let seq = 0;
const no = (p) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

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
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Exec ${k}`, `admin@${k}.exec.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.exec.test`])).id;
  const x = { id, admin };
  await as(id, admin, async (c) => {
    x.membership = (await one(c, 'SELECT id FROM sp.memberships WHERE user_id = $1', [admin])).id;
    x.project = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id")).id;
    await c.query(`INSERT INTO sp.measurement_approvals (project_id, version, snapshot, totals) VALUES ($1, 1, '{"openings":[]}', '{}')`, [x.project]);
    x.teamA = (await one(c, "INSERT INTO sp.teams (name) VALUES ('فريق أ') RETURNING id")).id;
    x.teamB = (await one(c, "INSERT INTO sp.teams (name) VALUES ('فريق ب') RETURNING id")).id;
    await c.query('INSERT INTO sp.team_members (team_id, membership_id) VALUES ($1, $2)', [x.teamA, x.membership]);
  }, { commit: true });
  return x;
}
const wo = async (c, x, n = 2) => {
  const id = (await one(c, 'INSERT INTO sp.work_orders (number, project_id, measurement_version) VALUES ($1,$2,1) RETURNING id', [no('WO'), x.project])).id;
  const lines = [];
  for (let i = 0; i < n; i++) lines.push((await one(c, `INSERT INTO sp.work_order_lines (work_order_id, sort, opening_ref, location, label, product, quantity, spec)
    VALUES ($1,$2,gen_random_uuid(),'الأرضي — المجلس','نافذة','curtain',1,'{"result":{}}') RETURNING id`, [id, i])).id);
  return { id, lines };
};
const woStatus = async (c, id) => (await one(c, 'SELECT status FROM sp.work_orders WHERE id = $1', [id])).status;
const job = (c, x, team, from, to) => one(c,
  `INSERT INTO sp.installation_jobs (number, project_id, team_id, starts_at, ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
  [no('INS'), x.project, team, from, to]).then((r) => r.id);
const jobStatus = (c, id, s) => c.query('UPDATE sp.installation_jobs SET status = $2 WHERE id = $1', [id, s]);
const photo = (c, entity, entityId, extra = {}) => {
  const data = extra.data ?? Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  return one(c, `INSERT INTO sp.attachments (entity, entity_id, filename, content_type, size_bytes, sha256, data)
    VALUES ($1,$2,'p.jpg',$3,$4,$5,$6) RETURNING id`, [entity, entityId, extra.type ?? 'image/jpeg', extra.size ?? data.length,
    createHash('sha256').update(data).digest('hex'), data]).then((r) => r.id);
};

before(async () => {
  await owner.connect(); await api.connect(); await api2.connect();
  T.a = await setup('a'); T.b = await setup('b');
});
after(async () => { await owner.end(); await api.end(); await api2.end(); });

test('work orders: frozen lines, progress after release, status follows the lines', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const empty = (await one(c, 'INSERT INTO sp.work_orders (number, project_id, measurement_version) VALUES ($1,$2,1) RETURNING id', [no('WO'), x.project])).id;
    await fails(c, () => c.query("UPDATE sp.work_orders SET status = 'released' WHERE id = $1", [empty]), /at least one opening/);
    await fails(c, () => c.query('INSERT INTO sp.work_orders (number, project_id, measurement_version) VALUES ($1,$2,9)', [no('WO'), x.project]), /foreign key/,
      'only an approved measurement version');
    const w = await wo(c, x);
    await fails(c, () => c.query("UPDATE sp.work_order_lines SET status = 'done' WHERE id = $1", [w.lines[0]]), /once the work order is released/);
    await fails(c, () => c.query("UPDATE sp.work_order_lines SET label = 'x' WHERE id = $1", [w.lines[0]]), /permission denied/);
    await c.query("UPDATE sp.work_orders SET status = 'released' WHERE id = $1", [w.id]);
    await fails(c, () => c.query(`INSERT INTO sp.work_order_lines (work_order_id, opening_ref, location, label, product, quantity, spec)
      VALUES ($1, gen_random_uuid(), 'x', 'x', 'curtain', 1, '{}')`, [w.id]), /only be added or removed while the work order is a draft/);
    await c.query("UPDATE sp.work_order_lines SET status = 'in_progress' WHERE id = $1", [w.lines[0]]);
    assert.equal(await woStatus(c, w.id), 'in_progress');
    await c.query("UPDATE sp.work_order_lines SET status = 'done' WHERE work_order_id = $1", [w.id]);
    assert.equal(await woStatus(c, w.id), 'completed');
    const l = await one(c, 'SELECT done_by, done_at FROM sp.work_order_lines WHERE id = $1', [w.lines[1]]);
    assert.equal(l.done_by, x.admin);
    await c.query("UPDATE sp.work_order_lines SET status = 'in_progress' WHERE id = $1", [w.lines[1]]);
    assert.equal(await woStatus(c, w.id), 'in_progress', 'reopening a line reopens the order');
    await fails(c, () => c.query("UPDATE sp.work_orders SET status = 'completed' WHERE id = $1", [w.id]), /every opening must be done/);
    await c.query("UPDATE sp.work_order_lines SET status = 'done' WHERE id = $1", [w.lines[1]]);
    await fails(c, () => c.query("UPDATE sp.work_orders SET status = 'cancelled' WHERE id = $1", [w.id]), /invalid work order transition completed → cancelled/);
  });
});

test('installation jobs: no double booking, reschedule only while scheduled, checklist before completion', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const j1 = await job(c, x, x.teamA, '2027-01-10T06:00Z', '2027-01-10T10:00Z');
    await fails(c, () => job(c, x, x.teamA, '2027-01-10T09:00Z', '2027-01-10T12:00Z'), /team is already booked at that time \(INS-/);
    await job(c, x, x.teamA, '2027-01-10T10:00Z', '2027-01-10T12:00Z');          // back to back is fine
    await job(c, x, x.teamB, '2027-01-10T07:00Z', '2027-01-10T09:00Z');          // another team is fine
    await fails(c, () => job(c, x, x.teamA, '2027-01-10T10:00Z', '2027-01-10T09:00Z'), /must end after it starts/);
    // A cancelled job frees the slot.
    const j3 = await job(c, x, x.teamB, '2027-01-11T06:00Z', '2027-01-11T08:00Z');
    await jobStatus(c, j3, 'cancelled');
    await job(c, x, x.teamB, '2027-01-11T06:00Z', '2027-01-11T08:00Z');
    // Checklist.
    const req = (await one(c, "INSERT INTO sp.installation_checklist (job_id, sort, label) VALUES ($1, 1, 'تثبيت السكة') RETURNING id", [j1])).id;
    await c.query("INSERT INTO sp.installation_checklist (job_id, sort, label, required) VALUES ($1, 2, 'صورة بعد التركيب', false)", [j1]);
    await fails(c, () => c.query('UPDATE sp.installation_checklist SET done = true WHERE id = $1', [req]), /start the job/);
    await jobStatus(c, j1, 'in_progress');
    await fails(c, () => c.query("UPDATE sp.installation_jobs SET starts_at = '2027-01-12T06:00Z', ends_at = '2027-01-12T07:00Z' WHERE id = $1", [j1]), /only a scheduled job can be rescheduled/);
    await fails(c, () => c.query("UPDATE sp.installation_checklist SET label = 'x' WHERE id = $1", [req]), /permission denied/);
    await fails(c, () => jobStatus(c, j1, 'completed'), /required checklist items are not done/);
    await c.query("UPDATE sp.installation_checklist SET done = true, note = 'تم' WHERE id = $1", [req]);
    assert.equal((await one(c, 'SELECT done_by FROM sp.installation_checklist WHERE id = $1', [req])).done_by, x.admin);
    await jobStatus(c, j1, 'completed');
    await fails(c, () => c.query('UPDATE sp.installation_checklist SET done = false WHERE id = $1', [req]), /closed/);
    await fails(c, () => jobStatus(c, j1, 'in_progress'), /invalid installation job transition completed → in_progress/);
  });
});

test('two people booking the same team at once: only one succeeds', async () => {
  const x = T.a;
  const book = (client) => as(x.id, x.admin, async (c) => {
    await job(c, x, x.teamB, '2027-02-01T06:00Z', '2027-02-01T09:00Z');
    await new Promise((r) => setTimeout(r, 150));
  }, { commit: true, client });
  const r = await Promise.allSettled([book(api), book(api2)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.match(String(r.find((x) => x.status === 'rejected').reason), /already booked/);
});

test('photos: images only, exact size, kept once the work is closed', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const j = await job(c, x, x.teamA, '2027-03-01T06:00Z', '2027-03-01T08:00Z');
    await fails(c, () => photo(c, 'installation_job', j, { type: 'application/pdf' }), /attachments_content_type_check/);
    await fails(c, () => photo(c, 'installation_job', j, { size: 99 }), /attachments_check/);
    await fails(c, () => photo(c, 'installation_job', '00000000-0000-0000-0000-000000000000'), /not found/);
    const p1 = await photo(c, 'installation_job', j);
    const p2 = await photo(c, 'installation_job', j);
    await c.query('DELETE FROM sp.attachments WHERE id = $1', [p2]);                       // allowed while the job is open
    await fails(c, () => c.query("UPDATE sp.attachments SET filename = 'x.jpg' WHERE id = $1", [p1]), /cannot be replaced/);
    await jobStatus(c, j, 'in_progress'); await jobStatus(c, j, 'completed');
    await fails(c, () => c.query('DELETE FROM sp.attachments WHERE id = $1', [p1]), /kept as evidence/);
    await fails(c, () => photo(c, 'installation_job', j), /no more photos/);
    const audit = await one(c, "SELECT after FROM sp.audit_log WHERE entity = 'attachments' AND entity_id = $1", [p1]);
    assert.ok(audit && !('data' in audit.after) && audit.after.sha256, 'audited without the image bytes');
  });
});

test('handovers: signing needs a name and a PNG signature; a signed handover is final', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const h = (await one(c, 'INSERT INTO sp.handovers (number, project_id) VALUES ($1,$2) RETURNING id', [no('HO'), x.project])).id;
    await fails(c, () => c.query("UPDATE sp.handovers SET status = 'signed', client_name = 'أبو فهد', signed_at = now() WHERE id = $1", [h]), /PNG image|handovers_check/);
    await fails(c, () => c.query("UPDATE sp.handovers SET status = 'signed', client_name = 'أبو فهد', signature_png = $2, signed_at = now() WHERE id = $1",
      [h, Buffer.from('GIF89a')]), /must be a PNG/);
    await c.query("UPDATE sp.handovers SET status = 'signed', client_name = 'أبو فهد', signature_png = $2, signed_at = now(), remarks = 'استلمت بحالة ممتازة' WHERE id = $1", [h, PNG]);
    const s = await one(c, 'SELECT witnessed_by, signed_at FROM sp.handovers WHERE id = $1', [h]);
    assert.equal(s.witnessed_by, x.admin);
    await fails(c, () => c.query("UPDATE sp.handovers SET remarks = 'تغيير' WHERE id = $1", [h]), /signed handover cannot be changed/);
    await fails(c, () => c.query('DELETE FROM sp.handovers WHERE id = $1', [h]), /signed handover cannot be changed or deleted/);
    await fails(c, () => photo(c, 'handover', h), /no more photos/);
    const audit = await one(c, "SELECT after FROM sp.audit_log WHERE entity = 'handovers' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [h]);
    assert.equal(audit.after.status, 'signed');
    assert.ok(!('signature_png' in audit.after), 'the signature image is not copied into the audit log');
  });
});

test('another tenant sees nothing and cannot book with a foreign team', async () => {
  const ids = await as(T.a.id, T.a.admin, async (c) => ({ w: (await wo(c, T.a)).id, j: await job(c, T.a, T.a.teamA, '2027-04-01T06:00Z', '2027-04-01T07:00Z') }), { commit: true });
  await as(T.b.id, T.b.admin, async (c) => {
    for (const [t, id] of [['work_orders', ids.w], ['installation_jobs', ids.j]]) {
      assert.equal((await c.query(`SELECT 1 FROM sp.${t} WHERE id = $1`, [id])).rowCount, 0);
    }
    assert.equal((await c.query('SELECT 1 FROM sp.work_order_lines')).rowCount, 0);
    await fails(c, () => job(c, T.b, T.a.teamA, '2027-04-02T06:00Z', '2027-04-02T07:00Z'), /foreign key/);
  });
});
