#!/usr/bin/env bash
# Applies migrations in order. Needs OWNER_URL (schema owner, not a superuser).
set -euo pipefail
cd "$(dirname "$0")/../migrations"
for f in $(ls [0-9][0-9][0-9]_*.sql | grep -v '\.down\.sql$' | sort); do
  echo "→ $f"
  psql "$OWNER_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
