#!/usr/bin/env bash
# Applies new migrations in order and records each one (file name + SHA-256) in public.schema_migrations.
# Needs OWNER_URL (schema owner, not a superuser).
#   migrate.sh             apply the migrations not yet recorded; stop if an applied file was changed
#   migrate.sh --status    list applied and pending migrations
#   migrate.sh --baseline  record every migration as applied WITHOUT running it (once, for a database
#                          created before migration tracking existed and known to be complete)
#   migrate.sh --rollback 015_security_integrations_saas.sql
#                          run that migration's .down.sql and forget it (only the latest ones; take a backup first)
set -euo pipefail
cd "$(dirname "$0")/../migrations"
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())" 2>/dev/null
mode="${1:-apply}"
if [ "$mode" = "--rollback" ]; then
  f="${2:?usage: migrate.sh --rollback NNN_name.sql}"; down="${f%.sql}.down.sql"
  [ -f "$down" ] || { echo "no $down" >&2; exit 1; }
  [ -n "$(psql "$OWNER_URL" -tAc "SELECT 1 FROM public.schema_migrations WHERE filename = '$f'")" ] || { echo "$f is not applied" >&2; exit 1; }
  later="$(psql "$OWNER_URL" -tAc "SELECT string_agg(filename, ' ') FROM public.schema_migrations WHERE filename > '$f'")"
  [ -z "$later" ] || { echo "roll back the later migrations first: $later" >&2; exit 1; }
  psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$down"
  psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "DELETE FROM public.schema_migrations WHERE filename = '$f'" 2>/dev/null || true
  echo "↩ $f rolled back"; exit 0
fi
for f in $(ls [0-9][0-9][0-9]_*.sql | grep -v '\.down\.sql$' | sort); do
  sum="$(sha256sum "$f" | cut -d' ' -f1)"
  recorded="$(psql "$OWNER_URL" -tAc "SELECT sha256 FROM public.schema_migrations WHERE filename = '$f'")"
  if [ -n "$recorded" ]; then
    if [ "$recorded" != "$sum" ]; then
      echo "✗ $f was changed after it was applied (recorded ${recorded:0:12}…, now ${sum:0:12}…). Write a new migration instead." >&2
      exit 1
    fi
    [ "$mode" = "--status" ] && echo "  applied  $f"
    continue
  fi
  case "$mode" in
    --status)   echo "  pending  $f" ;;
    --baseline) psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "INSERT INTO public.schema_migrations (filename, sha256) VALUES ('$f', '$sum')"; echo "↷ $f (recorded, not run)" ;;
    *)
      echo "→ $f"
      # The file commits its own transaction; the record follows immediately.
      psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$f"
      psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -c "INSERT INTO public.schema_migrations (filename, sha256) VALUES ('$f', '$sum')"
      ;;
  esac
done
