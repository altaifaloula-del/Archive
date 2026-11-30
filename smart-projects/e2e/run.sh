#!/usr/bin/env bash
# Full-stack browser tests. Called through db/scripts/test-db.sh, which provides a fresh
# database (DATABASE_URL, OWNER_URL, SP_SECRET_KEY). Builds must exist (npm run build).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export E2E_ADMIN_EMAIL=admin@curtains.example.test E2E_PASSWORD='Strong-Pass-2026'
export E2E_BASE="http://127.0.0.1:${WEB_PORT:-3100}"

node apps/api/dist/cli/provision.js --tenant "مؤسسة الستائر الذهبية" --company "مؤسسة الستائر الذهبية للمفروشات" \
  --email "$E2E_ADMIN_EMAIL" --name "مدير النظام" --password "$E2E_PASSWORD" >/dev/null

# The web build proxies /api to 127.0.0.1:4000 (API_ORIGIN at build time).
PORT=4000 SP_TRUST_PROXY=loopback SP_LOGIN_RATE_LIMIT=200 SP_WEBHOOKS_ALLOW_PRIVATE=on node apps/api/dist/main.js > "${TMPDIR:-/tmp}/sp-api.log" 2>&1 &
API_PID=$!
# exec: the PID we record is the server itself, so cleanup cannot miss a grandchild process.
(cd apps/web && exec node "$ROOT/node_modules/next/dist/bin/next" start -p "${WEB_PORT:-3100}" > "${TMPDIR:-/tmp}/sp-web.log" 2>&1) &
WEB_PID=$!
trap 'kill $API_PID $WEB_PID 2>/dev/null || true; wait 2>/dev/null || true' EXIT

# Refuse to test against a stale server left on the port by an earlier run.
sleep 1
kill -0 $WEB_PID 2>/dev/null || { echo "web server failed to start (port ${WEB_PORT:-3100} in use?)"; cat "${TMPDIR:-/tmp}/sp-web.log"; exit 1; }
kill -0 $API_PID 2>/dev/null || { echo "API failed to start (port 4000 in use?)"; cat "${TMPDIR:-/tmp}/sp-api.log"; exit 1; }

for i in $(seq 1 60); do
  if curl -sf "$E2E_BASE/api/health" >/dev/null; then break; fi
  sleep 1
  [ "$i" = 60 ] && { echo "stack did not start"; cat "${TMPDIR:-/tmp}/sp-api.log" "${TMPDIR:-/tmp}/sp-web.log"; exit 1; }
done

if [ -n "${E2E_CMD:-}" ]; then eval "$E2E_CMD"; else node --test --test-concurrency=1 e2e/*.test.mjs; fi
