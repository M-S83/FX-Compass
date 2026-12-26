-- Stand-ins for the parts of Supabase that plain Postgres lacks.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator login password 'x' noinherit; grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create schema auth; grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
create schema extensions; create schema vault; create schema net; create schema cron;
create table vault.decrypted_secrets (name text, decrypted_secret text);
create function vault.create_secret(s text, n text) returns void language sql as $$ insert into vault.decrypted_secrets values (n, s) $$;
create table net.sent (url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.sent values (url, body, headers); select 1::bigint $$;
create table cron.jobs (name text, schedule text, command text);
create function cron.schedule(a text, b text, c text) returns bigint language sql as $$ insert into cron.jobs values (a,b,c); select 1::bigint $$;
