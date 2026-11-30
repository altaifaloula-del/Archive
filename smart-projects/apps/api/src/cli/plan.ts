// Platform operator: change an organisation's plan or status (billing is not connected; this is the manual path).
// Runs as the schema owner. The change is written to the audit log of that organisation.
//
//   OWNER_URL=... node dist/cli/plan.js --tenant <tenant id> --plan professional [--status active|suspended]
import { Client } from 'pg';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const tenant = arg('tenant'), plan = arg('plan'), status = arg('status');
  if (!tenant || (!plan && !status)) { console.error('usage: --tenant <id> [--plan trial|standard|professional|enterprise] [--status active|suspended]'); process.exit(2); }
  const c = new Client({ connectionString: process.env.OWNER_URL });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const before = (await c.query('SELECT plan, status FROM sp.tenants WHERE id = $1 FOR UPDATE', [tenant])).rows[0];
    if (!before) throw new Error('tenant not found');
    if (plan && !(await c.query('SELECT 1 FROM sp.plans WHERE key = $1', [plan])).rowCount) throw new Error(`unknown plan ${plan}`);
    const after = (await c.query('UPDATE sp.tenants SET plan = coalesce($2, plan), status = coalesce($3, status) WHERE id = $1 RETURNING plan, status',
      [tenant, plan ?? null, status ?? null])).rows[0];
    await c.query("INSERT INTO sp.audit_log (tenant_id, actor_kind, action, entity, entity_id, before, after) VALUES ($1,'system','plan_change','tenants',$1,$2,$3)",
      [tenant, before, after]);
    await c.query('COMMIT');
    console.log(JSON.stringify({ tenant, before, after }));
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { await c.end(); }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
