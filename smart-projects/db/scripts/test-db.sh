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

echo "→ rollback check: 014 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/014_reports_documents.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('print_settings','report_exports')")" = 0 ] || { echo "014 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'ai_findings'")" = 1 ] || { echo "014 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/014_reports_documents.sql"
echo "✓ 014 rollback and re-apply succeeded"

echo "→ rollback check: 013 alone (down, then re-apply)"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/013_ai_council.down.sql"
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename IN ('ai_runs','ai_findings','approval_requests','ai_memory','ai_agent_settings')")" = 0 ] || { echo "013 down left tables behind"; exit 1; }
[ "$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='sp' AND tablename = 'maintenance_requests'")" = 1 ] || { echo "013 down removed earlier tables"; exit 1; }
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/013_ai_council.sql"
echo "✓ 013 rollback and re-apply succeeded"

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

echo "→ rollback check: down migration, then re-apply"
ADMIN_DB_URL="$(printf %s "$PG_ADMIN_URL" | sed -E "s#/postgres(\?|$)#/$DB\1#")"
psql "$ADMIN_DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/migrations/001_core_platform.down.sql"
left=$(psql "$OWNER_URL" -tAc "SELECT count(*) FROM information_schema.schemata WHERE schema_name='sp'")
[ "$left" = 0 ] || { echo "rollback left schema sp behind"; exit 1; }
psql "$PG_ADMIN_URL" -q -c "CREATE ROLE sp_app NOLOGIN NOBYPASSRLS; GRANT sp_app TO sp_api;"
"$ROOT/db/scripts/migrate.sh"
echo "✓ rollback and re-apply succeeded"
