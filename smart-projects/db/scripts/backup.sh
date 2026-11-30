#!/usr/bin/env bash
# Backup of the whole database (all organisations): a pg_dump custom-format archive, its SHA-256, and a manifest.
#   MAINT_URL=postgres://sp_maint:...@host/db db/scripts/backup.sh /var/backups/smart-projects
# sp_maint is the maintenance role (LOGIN BYPASSRLS, member of sp_owner): every table forces row-level security,
# so only a role that bypasses it can read all organisations. Create it once as the server administrator.
# With SP_BACKUP_PASSPHRASE set, the archive is encrypted (AES-256-CBC, PBKDF2 200 000 rounds) and the plain file removed.
# Keep backups off the database server, and the passphrase apart from the backups.
set -euo pipefail
dir="${1:?usage: backup.sh <output directory>}"
mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
URL="${MAINT_URL:?MAINT_URL is required (the sp_maint role)}"
db="$(psql "$URL" -tAc 'SELECT current_database()')"
base="$dir/smart-projects-$db-$stamp"
pg_dump "$URL" --format=custom --compress=6 --file="$base.dump"
file="$base.dump"
if [ -n "${SP_BACKUP_PASSPHRASE:-}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$file" -out "$file.enc" -pass env:SP_BACKUP_PASSPHRASE
  rm -f "$file"; file="$file.enc"
fi
sha="$(sha256sum "$file" | cut -d' ' -f1)"
echo "$sha  $(basename "$file")" > "$file.sha256"
migrations="$(psql "$URL" -tAc "SELECT count(*) FROM public.schema_migrations" 2>/dev/null || echo 0)"
tenants="$(psql "$URL" -tAc "SELECT count(*) FROM sp.tenants")"
cat > "$base.manifest.json" <<JSON
{ "file": "$(basename "$file")", "sha256": "$sha", "created_at": "$stamp", "database": "$db",
  "encrypted": $([ -n "${SP_BACKUP_PASSPHRASE:-}" ] && echo true || echo false), "migrations": $migrations, "tenants": $tenants,
  "pg_dump": "$(pg_dump --version | sed 's/"/\\"/g')" }
JSON
echo "$file"
