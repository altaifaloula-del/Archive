// Platform onboarding: creates a tenant with its first company, branch, system roles and admin user.
// Runs as the schema owner (OWNER_URL), never as the API role.
//
//   OWNER_URL=postgres://sp_owner:...@host/db node dist/cli/provision.js \
//     --tenant "شركة المثال" --company "شركة المثال للستائر" --email admin@example.com --name "مدير النظام" \
//     [--sector curtains_furnishings] [--password '...']
import { Client } from 'pg';
import { hashPassword, temporaryPassword } from '../common/crypto';

function arg(name: string, required = true): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (required && !v) { console.error(`missing --${name}`); process.exit(2); }
  return v;
}

async function main() {
  const tenant = arg('tenant')!, company = arg('company')!, email = arg('email')!, name = arg('name')!;
  const sector = arg('sector', false);
  const password = arg('password', false) ?? temporaryPassword();
  const url = process.env.OWNER_URL;
  if (!url) throw new Error('OWNER_URL is required');

  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('BEGIN');
    const id = (await c.query('SELECT sp.provision_tenant($1,$2,$3,$4) id', [tenant, company, email, name])).rows[0].id;
    // Only set a password for a brand-new account; an existing user keeps theirs.
    const set = await c.query('UPDATE sp.users SET password_hash = $2, password_changed_at = now() WHERE email = $1 AND password_hash IS NULL RETURNING id',
      [email, await hashPassword(password)]);
    if (sector) {
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
      const r = await c.query(`INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
        SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key = $1`, [sector]);
      if (!r.rowCount) throw new Error(`unknown sector template ${sector}`);
      if (sector === 'curtains_furnishings') await c.query('SELECT sp.seed_curtain_categories()');
    }
    await c.query('COMMIT');
    console.log(JSON.stringify({ tenantId: id, adminEmail: email, password: set.rowCount ? password : '(existing account — unchanged)' }, null, 2));
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
