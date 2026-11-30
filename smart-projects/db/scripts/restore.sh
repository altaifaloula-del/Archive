#!/usr/bin/env bash
# Restores a backup into an EMPTY database, after checking its SHA-256. Never restores over a database that has data.
#   TARGET_URL=postgres://sp_maint:...@host/new_db db/scripts/restore.sh /var/backups/smart-projects/<file>.dump[.enc]
# The roles sp_owner, sp_app, sp_api and sp_maint must exist on the target server, and the empty database must be owned by sp_owner
# (see docs/05-operations-guide.md). Restored objects keep sp_owner as their owner.
# An encrypted archive needs SP_BACKUP_PASSPHRASE.
set -euo pipefail
file="${1:?usage: restore.sh <backup file>}"
: "${TARGET_URL:?TARGET_URL is required}"
[ -f "$file.sha256" ] || { echo "missing $file.sha256" >&2; exit 1; }
(cd "$(dirname "$file")" && sha256sum --check --status "$(basename "$file").sha256") || { echo "✗ checksum mismatch: the backup is damaged or altered" >&2; exit 1; }
if [ "$(psql "$TARGET_URL" -tAc "SELECT count(*) FROM pg_namespace WHERE nspname = 'sp'")" != 0 ]; then
  echo "✗ the target database already has the sp schema; restore only into an empty database" >&2; exit 1
fi
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
dump="$file"
if [[ "$file" == *.enc ]]; then
  : "${SP_BACKUP_PASSPHRASE:?SP_BACKUP_PASSPHRASE is required for an encrypted backup}"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$file" -out "$work/plain.dump" -pass env:SP_BACKUP_PASSPHRASE
  dump="$work/plain.dump"
fi
pg_restore --exit-on-error --single-transaction --dbname="$TARGET_URL" "$dump"
echo "✓ restored: $(psql "$TARGET_URL" -tAc "SELECT count(*) FROM sp.tenants") organisations, $(psql "$TARGET_URL" -tAc "SELECT count(*) FROM public.schema_migrations") migrations"
