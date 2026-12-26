#!/usr/bin/env bash
# Full-stack check: real Postgres + PostgREST + the Deno function, with a fake OANDA.
# Needs POSTGREST and DENO (paths to the binaries) and Postgres 16+ installed. Run as root or a normal user.
set -euo pipefail
cd "$(dirname "$0")/../.."
PG=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}
W=$(mktemp -d); chmod 755 "$W"
AS=(); if [ "$(id -u)" = 0 ]; then AS=(runuser -u postgres --); mkdir "$W/pg"; chown postgres "$W/pg"; else mkdir "$W/pg"; fi
PIDS=()
finish() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done; "${AS[@]}" "$PG/pg_ctl" -D "$W/pg/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$W"; }
trap finish EXIT
"${AS[@]}" "$PG/initdb" -D "$W/pg/data" -U postgres -A trust >/dev/null
"${AS[@]}" "$PG/pg_ctl" -D "$W/pg/data" -o "-p 55432 -k $W/pg -c fsync=off" -l "$W/pg/log" -w start >/dev/null
export DB=postgres://postgres@127.0.0.1:55432/postgres
psql "$DB" -qv ON_ERROR_STOP=1 -f test/stack/stubs.sql
for f in supabase/migrations/*.sql; do sed -E '/^create extension/d' "$f" | psql "$DB" -qv ON_ERROR_STOP=1 -1 -f - >/dev/null; done
if [ -n "${SEED:-}" ]; then psql "$DB" -qv ON_ERROR_STOP=1 -f "$SEED"; psql "$DB" -qv ON_ERROR_STOP=1 -f "$SEED"; psql "$DB" -Atc "select 'seeded', count(*), sum(tests), round((sum(follow_bp*tests)/sum(tests))::numeric,2) from scan_results"; psql "$DB" -qc 'truncate scans, scan_pairs, scan_results, notes'; fi
export JWT_SECRET=local-test-secret-local-test-secret-1234
PGRST_DB_URI=postgres://authenticator:x@127.0.0.1:55432/postgres PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon \
  PGRST_JWT_SECRET=$JWT_SECRET PGRST_DB_MAX_ROWS=1000 PGRST_SERVER_PORT=55433 PGRST_LOG_LEVEL=error "$POSTGREST" >"$W/rest.log" 2>&1 & PIDS+=($!)
SERVICE=$(node test/stack/jwt.js service_role)
export SERVICE FX_REST_URL=http://127.0.0.1:55433
SUPABASE_SERVICE_ROLE_KEY=$SERVICE OANDA_TOKEN=test-token-not-real FX_TEST_OANDA_URL=http://127.0.0.1:55434 DENO_NO_UPDATE_CHECK=1 \
  "$DENO" run --no-check --allow-net --allow-env --no-lock --node-modules-dir=none supabase/functions/collector/index.ts >"$W/fn.log" 2>&1 & PIDS+=($!)
for u in 55433 8000; do for _ in $(seq 60); do curl -s -o /dev/null "http://127.0.0.1:$u/" && break; sleep 0.25; done; done
node --test --test-concurrency=1 test/stack/stack.js || { cat "$W/fn.log" "$W/rest.log"; exit 1; }
if grep -q test-token-not-real "$W/fn.log" || psql "$DB" -Atc "select * from runs, instruments" | grep -q -e test-token-not-real -e 1234567; then echo "SECRET LEAKED"; exit 1; fi
echo "No token or account number found in logs, run history or pair records."
