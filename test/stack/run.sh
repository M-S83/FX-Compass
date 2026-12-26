#!/usr/bin/env bash
# Repeats the tests on a real Postgres and PostgREST. Needs POSTGREST (path to the binary) and Postgres 16+.
set -euo pipefail
cd "$(dirname "$0")/../.."
PG=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}
W=$(mktemp -d); chmod 755 "$W"; mkdir "$W/pg"; PID=
AS=(); if [ "$(id -u)" = 0 ]; then AS=(runuser -u postgres --); chown postgres "$W/pg"; fi
finish() { [ -z "$PID" ] || kill "$PID" 2>/dev/null || true; "${AS[@]}" "$PG/pg_ctl" -D "$W/pg/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$W"; }
trap finish EXIT
"${AS[@]}" "$PG/initdb" -D "$W/pg/data" -U postgres -A trust >/dev/null
"${AS[@]}" "$PG/pg_ctl" -D "$W/pg/data" -o "-p 55432 -k $W/pg -c fsync=off" -l "$W/pg/log" -w start >/dev/null
export DB=postgres://postgres@127.0.0.1:55432/postgres JWT_SECRET=local-test-secret-local-test-secret-1234 TRADER_REST=http://127.0.0.1:55433
# Supabase's roles and its open-by-default grants, so the migration has to close them itself.
psql "$DB" -qv ON_ERROR_STOP=1 <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
SQL
for f in supabase/migrations/*.sql; do psql "$DB" -qv ON_ERROR_STOP=1 -1 -f "$f"; done
[ "$(psql "$DB" -Atc 'select public.trader_stop_reason() is not null')" = t ] || { echo "Must start stopped"; exit 1; }
PGRST_DB_URI=postgres://authenticator@127.0.0.1:55432/postgres PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET=$JWT_SECRET PGRST_SERVER_PORT=55433 PGRST_LOG_LEVEL=error "$POSTGREST" >"$W/rest.log" 2>&1 & PID=$!
for _ in $(seq 60); do curl -s -o /dev/null "$TRADER_REST/" && break; sleep 0.25; done
node --test --test-concurrency=1 test/trader.test.js test/stack/database.test.js
