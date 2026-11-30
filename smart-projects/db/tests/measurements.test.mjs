// Tests for migration 006: measurement hierarchy, status machine, locking, approval snapshots.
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

/** Builds site → floor → room for a new project and returns their ids. */
async function tree(c, k) {
  const p = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) VALUES ($1,$2,'فيلا') RETURNING id", [T[k].branch, T[k].type])).id;
  const site = (await one(c, "INSERT INTO sp.sites (project_id, name) VALUES ($1,'الفيلا') RETURNING id", [p])).id;
  const floor = (await one(c, "INSERT INTO sp.floors (project_id, site_id, name, level) VALUES ($1,$2,'الأرضي',0) RETURNING id", [p, site])).id;
  const room = (await one(c, "INSERT INTO sp.rooms (project_id, floor_id, name) VALUES ($1,$2,'المجلس') RETURNING id", [p, floor])).id;
  return { p, site, floor, room };
}
const opening = (c, x, extra = {}) => one(c,
  `INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount, length_type, track_height_mm)
   VALUES ($1,$2,$3,'curtain',$4,1500,'wall','floor',2700) RETURNING *`, [x.p, x.room, extra.label ?? 'W1', extra.width ?? 2000]);
const setStatus = (c, p, s) => c.query('UPDATE sp.measurement_sets SET status = $2 WHERE project_id = $1', [p, s]);

before(async () => {
  await owner.connect(); await api.connect();
  for (const k of ['m', 'n']) {
    const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Measure ${k}`, `admin@${k}.meas.test`, `Admin ${k}`]);
    T[k] = { id, admin: (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.meas.test`])).id };
    await as(id, null, async (c) => {
      T[k].branch = (await one(c, 'SELECT id FROM sp.branches')).id;
      T[k].type = (await one(c, "SELECT id FROM sp.project_types WHERE key='general'")).id;
    });
  }
});
after(async () => { await owner.end(); await api.end(); });

test('the hierarchy cannot mix projects', async () => {
  await assert.rejects(as(T.m.id, T.m.admin, async (c) => {
    const a = await tree(c, 'm'), b = await tree(c, 'm');
    await c.query("INSERT INTO sp.floors (project_id, site_id, name) VALUES ($1,$2,'x')", [b.p, a.site]);
  }), /foreign key/);
  await assert.rejects(as(T.m.id, T.m.admin, async (c) => {
    const a = await tree(c, 'm'), b = await tree(c, 'm');
    await c.query("INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount, length_type) VALUES ($1,$2,'x','curtain',1000,1000,'wall','sill')", [b.p, a.room]);
  }), /foreign key/);
});

test('curtains need a length type; dimensions are within range (whole-mm input is enforced by the API)', async () => {
  await as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm');
    const ins = (sql) => c.query('SAVEPOINT s').then(() => c.query(sql, [x.p, x.room])).finally(() => c.query('ROLLBACK TO s'));
    await assert.rejects(ins("INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount) VALUES ($1,$2,'x','curtain',1000,1000,'wall')"), /check constraint/);
    await assert.rejects(ins("INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount, length_type) VALUES ($1,$2,'x','curtain',50,1000,'wall','sill')"), /check constraint/);
    await ins("INSERT INTO sp.openings (project_id, room_id, label, product, width_mm, height_mm, mount) VALUES ($1,$2,'x','roller_blind',1000,1000,'recess')");
  });
});

test('status machine: submit needs openings; invalid jumps are refused', async () => {
  await as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm');
    await c.query('INSERT INTO sp.measurement_sets (project_id) VALUES ($1)', [x.p]);
    await c.query('SAVEPOINT s');
    await assert.rejects(setStatus(c, x.p, 'submitted'), /nothing to submit/); await c.query('ROLLBACK TO s');
    await opening(c, x);
    await c.query('SAVEPOINT s2');
    await assert.rejects(setStatus(c, x.p, 'approved'), /invalid measurement transition draft → approved/); await c.query('ROLLBACK TO s2');
    await setStatus(c, x.p, 'submitted');
    const s = await one(c, 'SELECT submitted_by, submitted_at FROM sp.measurement_sets WHERE project_id=$1', [x.p]);
    assert.equal(s.submitted_by, T.m.admin); assert.ok(s.submitted_at);
  });
  await assert.rejects(as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm');
    await c.query("INSERT INTO sp.measurement_sets (project_id, status) VALUES ($1, 'approved')", [x.p]);
  }), /starts as draft/);
});

test('submitted and approved measurements are locked at every level', async () => {
  await as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm');
    const o = await opening(c, x);
    await c.query('INSERT INTO sp.measurement_sets (project_id) VALUES ($1)', [x.p]);
    await setStatus(c, x.p, 'submitted');
    await c.query('SAVEPOINT s');
    for (const sql of [
      ['UPDATE sp.openings SET width_mm = 2100 WHERE id = $1', [o.id]],
      ['DELETE FROM sp.openings WHERE id = $1', [o.id]],
      ["UPDATE sp.rooms SET name = 'x' WHERE id = $1", [x.room]],
      ["INSERT INTO sp.floors (project_id, site_id, name) VALUES ($1,$2,'الأول')", [x.p, x.site]],
      ['DELETE FROM sp.sites WHERE id = $1', [x.site]],
    ]) {
      await assert.rejects(c.query(...sql), /measurements are locked \(submitted\)/, sql[0]);
      await c.query('ROLLBACK TO s');
    }
    await setStatus(c, x.p, 'draft');  // returned for correction
    await c.query('UPDATE sp.openings SET width_mm = 2100 WHERE id = $1', [o.id]);
  });
});

test('approval requires a snapshot in the same transaction; reopening starts a new version', async () => {
  // Without a snapshot the deferred check fails at COMMIT.
  const x = await as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm'); await opening(c, x);
    await c.query('INSERT INTO sp.measurement_sets (project_id) VALUES ($1)', [x.p]);
    await setStatus(c, x.p, 'submitted');
    return x;
  }, { commit: true });
  await assert.rejects(as(T.m.id, T.m.admin, (c) => setStatus(c, x.p, 'approved'), { commit: true }), /approval without snapshot/);

  await as(T.m.id, T.m.admin, async (c) => {
    await c.query(`INSERT INTO sp.measurement_approvals (project_id, version, snapshot, totals) VALUES ($1, 1, '[{"label":"W1"}]', '{"fabricOrderMm":6400}')`, [x.p]);
    await setStatus(c, x.p, 'approved');
  }, { commit: true });
  const approved = await as(T.m.id, T.m.admin, (c) => one(c, 'SELECT * FROM sp.measurement_sets WHERE project_id=$1', [x.p]));
  assert.deepEqual([approved.status, approved.version, approved.approved_by], ['approved', 1, T.m.admin]);

  await as(T.m.id, T.m.admin, (c) => setStatus(c, x.p, 'draft'), { commit: true });
  const reopened = await as(T.m.id, T.m.admin, (c) => one(c, 'SELECT * FROM sp.measurement_sets WHERE project_id=$1', [x.p]));
  assert.deepEqual([reopened.status, reopened.version, reopened.approved_by], ['draft', 2, null]);

  // The version-1 snapshot is permanent.
  await assert.rejects(as(T.m.id, T.m.admin, (c) => c.query('DELETE FROM sp.measurement_approvals WHERE project_id=$1', [x.p])), /permission denied/);
  await assert.rejects(as(T.m.id, T.m.admin, (c) => c.query("UPDATE sp.measurement_approvals SET totals='{}' WHERE project_id=$1", [x.p])), /permission denied/);
  await assert.rejects(as(T.m.id, T.m.admin, (c) => c.query('UPDATE sp.measurement_sets SET version = 9 WHERE project_id=$1', [x.p])), /version changes only on reopen/);
});

test('every change to an opening is in the audit log with before and after', async () => {
  await as(T.m.id, T.m.admin, async (c) => {
    const x = await tree(c, 'm');
    const o = await opening(c, x);
    await c.query('UPDATE sp.openings SET width_mm = 2150 WHERE id = $1', [o.id]);
    const rows = (await c.query("SELECT action, before->>'width_mm' b, after->>'width_mm' a, actor_user_id FROM sp.audit_log WHERE entity='openings' AND entity_id=$1 ORDER BY id", [o.id])).rows;
    assert.deepEqual(rows.map((r) => [r.action, r.b, r.a]), [['insert', null, '2000'], ['update', '2000', '2150']]);
    assert.equal(rows[1].actor_user_id, T.m.admin);
    const u = await one(c, 'SELECT updated_by FROM sp.openings WHERE id=$1', [o.id]);
    assert.equal(u.updated_by, T.m.admin);
  });
});

test('another tenant sees none of it', async () => {
  const x = await as(T.m.id, T.m.admin, async (c) => { const x = await tree(c, 'm'); await opening(c, x); return x; }, { commit: true });
  await as(T.n.id, T.n.admin, async (c) => {
    for (const t of ['sites', 'floors', 'rooms', 'openings']) {
      assert.equal((await c.query(`SELECT 1 FROM sp.${t} WHERE project_id = $1`, [x.p])).rowCount, 0, t);
    }
    assert.equal((await c.query("UPDATE sp.openings SET label='x' WHERE project_id=$1", [x.p])).rowCount, 0);
  });
});
