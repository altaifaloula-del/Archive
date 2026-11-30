#!/usr/bin/env bash
# Starts a throwaway PostgreSQL cluster, applies migrations as a non-superuser owner,
# and runs the database tests as the restricted API role.
# If PG_ADMIN_URL is set (e.g. in CI), it uses that server instead of a temporary cluster.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB=sp_test_$$

if [ -z "${PG_ADMIN_URL:-}" ]; then
  PGBIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
  [ -x "$PGBIN/initdb" ] || PGBIN="$(dirname "$(command -v initdb)")"
  DATA="$(mktemp -d)"; PORT=$((20000 + RANDOM % 10000))
  RUN=(); if [ "$(id -u)" = 0 ]; then chown postgres "$DATA"; RUN=(runuser -u postgres --); fi
  "${RUN[@]}" "$PGBIN/initdb" -D "$DATA" -U postgres -A trust -E UTF8 >/dev/null
  "${RUN[@]}" "$PGBIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $DATA -c listen_addresses=''" -w start >/dev/null
  trap '"${RUN[@]}" "$PGBIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null; rm -rf "$DATA"' EXIT
  PG_ADMIN_URL="postgresql://postgres@/postgres?host=$DATA&port=$PORT"
  base="postgresql://%s@/$DB?host=$DATA&port=$PORT"
else
  base="${PG_ADMIN_URL%/*}/$DB"; base="${base/\/\/*@/\/\/%s@}"
fi

psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sp_owner') THEN CREATE ROLE sp_owner LOGIN PASSWORD 'sp_owner'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sp_app') THEN CREATE ROLE sp_app NOLOGIN NOBYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sp_api') THEN CREATE ROLE sp_api LOGIN PASSWORD 'sp_api' NOBYPASSRLS IN ROLE sp_app; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sp_maint') THEN CREATE ROLE sp_maint LOGIN PASSWORD 'sp_maint' BYPASSRLS IN ROLE sp_owner; END IF;
END \$\$;
CREATE DATABASE $DB OWNER sp_owner;
SQL

export OWNER_URL="$(printf "$base" sp_owner:sp_owner)"
export API_URL="$(printf "$base" sp_api:sp_api)"
"$ROOT/db/scripts/migrate.sh"

# `test-db.sh -- <command>` runs <command> against the fresh database instead of the DB tests.
if [ "${1:-}" = "--" ]; then
  shift
  export DATABASE_URL="$API_URL"
  export SP_SECRET_KEY="${SP_SECRET_KEY:-$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")}"
  (cd "$ROOT" && "$@")
  exit $?
fi

(cd "$ROOT" && node --test db/tests/*.test.mjs)

echo "→ rollback check: 018 (down restores the approvals module; re-applied at the end)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/018_remove_approvals_module.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM sp.permissions WHERE key LIKE 'approvals.%'")" = 6 ] || { echo "018 down did not restore the permissions"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM sp.system_role_matrix WHERE module = 'approvals'")" = 5 ] || { echo "018 down did not restore the role matrix"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ DECLARE t uuid; n int; BEGIN FOR t IN SELECT id FROM sp.tenants LOOP PERFORM set_config('app.tenant_id', t::text, true); SELECT count(*) INTO n FROM sp.role_permissions rp JOIN sp.roles r ON r.id = rp.role_id WHERE r.key = 'tenant_admin' AND rp.permission_key IN ('approvals.view','approvals.approve'); IF n <> 2 THEN RAISE EXCEPTION 'grants %', n; END IF; END LOOP; END \$\$" >/dev/null || { echo "018 down did not restore the tenant grants"; exit 1; }
echo "✓ 018 down succeeded"

echo "→ rollback check: 017 (down restores the council schema; re-applied after the older checks)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/017_remove_ai_council.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('ai_runs','ai_findings','approval_requests','ai_memory','ai_agent_settings')")" = 5 ] || { echo "017 down did not restore the council tables"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM sp.permissions WHERE key LIKE 'ai\\_council.%'")" = 6 ] || { echo "017 down did not restore the permissions"; exit 1; }
echo "✓ 017 down succeeded; checking 016…009 on the schema they were written for"

echo "→ rollback check: 016 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/016_performance.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_proc WHERE proname = 'visible_projects'")" = 0 ] || { echo "016 down left the function behind"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/016_performance.sql"
echo "✓ 016 rollback and re-apply succeeded"

echo "→ rollback check: 015 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/015_security_integrations_saas.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('api_keys','webhook_subscriptions','plans','integration_events')")" = 0 ] || { echo "015 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'events_%' OR tgname LIKE 'plan_limit_%'")" = 0 ] || { echo "015 down left triggers behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'report_exports'")" = 1 ] || { echo "015 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/015_security_integrations_saas.sql"
echo "✓ 015 rollback and re-apply succeeded"

echo "→ rollback check: 014 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/014_reports_documents.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('print_settings','report_exports')")" = 0 ] || { echo "014 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'ai_findings'")" = 1 ] || { echo "014 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/014_reports_documents.sql"
echo "✓ 014 rollback and re-apply succeeded"

echo "→ rollback check: 012 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/012_portals_warranty.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('files','warranties','maintenance_requests','rfqs')")" = 0 ] || { echo "012 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'invoices'")" = 1 ] || { echo "012 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/012_portals_warranty.sql"
echo "✓ 012 rollback and re-apply succeeded"

echo "→ rollback check: 011 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/011_finance.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('invoices','receipts','supplier_invoices','supplier_payments')")" = 0 ] || { echo "011 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'handovers'")" = 1 ] || { echo "011 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/011_finance.sql"
echo "✓ 011 rollback and re-apply succeeded"

echo "→ rollback check: 010 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/010_execution.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('work_orders','installation_jobs','handovers','attachments')")" = 0 ] || { echo "010 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'stock_movements'")" = 1 ] || { echo "010 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/010_execution.sql"
echo "✓ 010 rollback and re-apply succeeded"

echo "→ rollback check: 009 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/009_procurement_inventory.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename LIKE 'stock%'")" = 0 ] || { echo "009 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'quotations'")" = 1 ] || { echo "009 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/009_procurement_inventory.sql"
echo "✓ 009 rollback and re-apply succeeded"

echo "→ re-apply 017"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/017_remove_ai_council.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename LIKE 'ai\\_%'")" = 0 ] || { echo "017 left council tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM sp.permissions WHERE key LIKE 'ai\\_council.%'")" = 0 ] || { echo "017 left council permissions behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM sp.plans WHERE 'ai_council' = ANY (features)")" = 0 ] || { echo "017 left the plan feature behind"; exit 1; }
echo "✓ 017 rollback and re-apply succeeded"
echo "→ re-apply 018"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/018_remove_approvals_module.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT (SELECT count(*) FROM sp.permissions WHERE key LIKE 'approvals.%') + (SELECT count(*) FROM sp.system_role_matrix WHERE module = 'approvals')")" = 0 ] || { echo "018 left the approvals module behind"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DO \$\$ DECLARE t uuid; n int; BEGIN FOR t IN SELECT id FROM sp.tenants LOOP PERFORM set_config('app.tenant_id', t::text, true); SELECT count(*) INTO n FROM sp.role_permissions WHERE permission_key LIKE 'approvals.%'; IF n <> 0 THEN RAISE EXCEPTION 'grants %', n; END IF; END LOOP; END \$\$" >/dev/null || { echo "018 left role grants behind"; exit 1; }
echo "✓ 018 rollback and re-apply succeeded"

echo "→ rollback check: down migration, then re-apply"
ADMIN_DB_URL="$(printf %s "$PG_ADMIN_URL" | sed -E "s#/postgres(\?|$)#/$DB\1#")"
psql "$ADMIN_DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/001_core_platform.down.sql"
left=$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM information_schema.schemata WHERE schema_name='sp'")
[ "$left" = 0 ] || { echo "rollback left schema sp behind"; exit 1; }
psql "$PG_ADMIN_URL" -q -c "CREATE ROLE sp_app NOLOGIN NOBYPASSRLS; GRANT sp_app TO sp_api;"
"$ROOT/db/scripts/migrate.sh"
echo "✓ rollback and re-apply succeeded"

echo "→ migration tracking: a second run applies nothing; a changed applied file is refused"
[ -z "$("$ROOT/db/scripts/migrate.sh" | grep '^→' || true)" ] || { echo "migrate.sh re-applied migrations"; exit 1; }
psql "$OWNER_URL" -q -c "UPDATE public.schema_migrations SET sha256 = 'changed' WHERE filename = '001_core_platform.sql'"
if "$ROOT/db/scripts/migrate.sh" >/dev/null 2>&1; then echo "a changed migration was not detected"; exit 1; fi
psql "$OWNER_URL" -q -c "UPDATE public.schema_migrations SET sha256 = '$(sha256sum "$ROOT/db/migrations/001_core_platform.sql" | cut -d' ' -f1)' WHERE filename = '001_core_platform.sql'"
"$ROOT/db/scripts/migrate.sh" --rollback 018_remove_approvals_module.sql >/dev/null
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM public.schema_migrations WHERE filename LIKE '018_%'")" = 0 ] || { echo "--rollback did not forget 018"; exit 1; }
if "$ROOT/db/scripts/migrate.sh" --rollback 016_performance.sql >/dev/null 2>&1; then echo "--rollback skipped over a later migration"; exit 1; fi
[ "$("$ROOT/db/scripts/migrate.sh" | grep -c '^→')" = 1 ] || { echo "migrate.sh did not re-apply exactly 018"; exit 1; }
echo "✓ migration tracking (apply once, checksum guard, --rollback)"

echo "→ backup and restore (encrypted), compared table by table"
B="$(mktemp -d)"; chmod 777 "$B"
# data in two organisations (the rollback checks above started from an empty schema)
for k in north south; do
  psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q <<SQL
SELECT set_config('app.tenant_id', sp.provision_tenant('Backup $k', 'Backup $k Co', 'admin@$k.backup.test', 'Admin $k')::text, false);
SELECT set_config('app.user_id', (SELECT id::text FROM sp.users WHERE email = 'admin@$k.backup.test'), false);
INSERT INTO sp.contacts (kind, name) VALUES ('customer', 'عميل $k');
INSERT INTO sp.projects (branch_id, project_type_id, name, client_contact_id)
  SELECT b.id, t.id, 'مشروع ' || g, (SELECT id FROM sp.contacts LIMIT 1) FROM sp.branches b, sp.project_types t, generate_series(1, 3) g LIMIT 3;
INSERT INTO sp.files (entity, entity_id, project_id, title, filename, content_type, size_bytes, sha256, data)
  SELECT 'project', p.id, p.id, 'عقد', 'c.pdf', 'application/pdf', 9, repeat('a', 64), '\x255044462d312e340a'::bytea FROM sp.projects p LIMIT 1;
SQL
done
admin_db() { echo "$PG_ADMIN_URL" | sed -E "s#/([^/?]+)(\?|$)#/$1\2#"; }
export SP_BACKUP_PASSPHRASE="test-only-passphrase"
export MAINT_URL="$(printf "$base" sp_maint:sp_maint)"
f="$("$ROOT/db/scripts/backup.sh" "$B" | tail -1)"
[ -f "$f" ] && [[ "$f" == *.dump.enc ]] || { echo "no encrypted backup produced"; exit 1; }
if pg_restore --list "$f" >/dev/null 2>&1; then echo "the backup is readable without the passphrase"; exit 1; fi
psql "$PG_ADMIN_URL" -q -c "CREATE DATABASE ${DB}_r OWNER sp_owner"
RESTORED="$(printf "${base/$DB/${DB}_r}" sp_maint:sp_maint)"
# refuses a database that already has data
if TARGET_URL="$(printf "$base" sp_maint:sp_maint)" "$ROOT/db/scripts/restore.sh" "$f" >/dev/null 2>&1; then echo "restore over a live database was not refused"; exit 1; fi
# refuses a damaged archive
cp "$f" "$B/damaged.dump.enc"; printf 'x' | dd of="$B/damaged.dump.enc" bs=1 seek=100 count=1 conv=notrunc 2>/dev/null
sed "s/$(basename "$f")/damaged.dump.enc/" "$f.sha256" > "$B/damaged.dump.enc.sha256"
if TARGET_URL="$RESTORED" "$ROOT/db/scripts/restore.sh" "$B/damaged.dump.enc" >/dev/null 2>&1; then echo "a damaged backup was restored"; exit 1; fi
TARGET_URL="$RESTORED" "$ROOT/db/scripts/restore.sh" "$f"
SRC="$(admin_db "$DB")"; DST="$(admin_db "${DB}_r")"
sums() { psql "$1" -tA -v ON_ERROR_STOP=1 <<'SQL'
SELECT string_agg(format('%s=%s', c.relname, (xpath('/row/m/text()', query_to_xml(format('SELECT md5(coalesce(string_agg(t::text, %L ORDER BY t::text), %L)) AS m FROM %I.%I t', '|', '', n.nspname, c.relname), false, true, '')))[1]::text), E'\n' ORDER BY c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('sp','public') AND c.relkind = 'r';
SQL
}
[ "$(sums "$SRC")" = "$(sums "$DST")" ] || { echo "restored data differs from the source"; diff <(sums "$SRC") <(sums "$DST") | head; exit 1; }
tables="$(psql "$DST" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname = 'sp'")"
[ "$(psql "$DST" -tAc "SELECT count(*) FROM sp.tenants")" -ge 2 ] || { echo "the backup held no organisations"; exit 1; }
t="$(psql "$DST" -tAc "SELECT id FROM sp.tenants ORDER BY created_at LIMIT 1")"
want="$(psql "$DST" -tAc "SELECT count(*) FROM sp.projects WHERE tenant_id = '$t'")"
API_R="$(printf "${base/$DB/${DB}_r}" sp_api:sp_api)"
got="$(psql "$API_R" -tA -c "BEGIN" -c "SELECT set_config('app.tenant_id', '$t', true)" -c "SELECT count(*) FROM sp.projects" -c "COMMIT" | sed -n 3p)"
[ "$want" -gt 0 ] && [ "$want" = "$got" ] || { echo "row-level security after restore: expected $want projects, the app role saw $got"; exit 1; }
none="$(psql "$API_R" -tAc "SELECT count(*) FROM sp.projects")"
[ "$none" = 0 ] || { echo "after restore the app role sees projects without a tenant"; exit 1; }
psql "$PG_ADMIN_URL" -q -c "DROP DATABASE ${DB}_r"
rm -rf "$B"
echo "✓ backup and restore: $tables tables identical, row-level security intact, damaged archive and non-empty target refused"
