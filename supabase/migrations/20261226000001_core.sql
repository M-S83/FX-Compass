-- FX Compass: price archive, run log, scan results, notes. Single owner; every table is private.
create table public.owners (user_id uuid primary key references auth.users(id) on delete cascade);
create table public.settings (
  id boolean primary key default true check (id),
  function_url text,
  backfill_days int not null default 60 check (backfill_days between 1 and 400)
);
insert into public.settings default values;

create table public.instruments (
  name text primary key check (name ~ '^[A-Z]{3}_[A-Z]{3}$'),
  precision int not null,
  active boolean not null default true,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  -- Everything in [synced_from, synced_to) has been requested from the broker, so a missing minute there means
  -- "no quote", not "not downloaded". Epoch minutes.
  synced_from bigint, synced_to bigint, last_candle bigint,
  last_success timestamptz, last_error text, last_error_at timestamptz, failures int not null default 0,
  check (synced_from <= synced_to)
);
create table public.candle_days (
  instrument text not null references public.instruments(name),
  day date not null,
  version int not null default 1,
  n int not null check (n between 1 and 1440),
  first_at timestamptz not null, last_at timestamptz not null,
  precision int not null,
  data text not null,
  updated_at timestamptz not null default now(),
  primary key (instrument, day)
);
create table public.runs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('latest','backfill','scan')),
  status text not null default 'running' check (status in ('running','ok','partial','failed','interrupted')),
  started_at timestamptz not null default now(), finished_at timestamptz,
  ok int not null default 0, failed int not null default 0, deferred int not null default 0,
  added int not null default 0, duplicate int not null default 0, revised int not null default 0,
  errors jsonb not null default '{}', fatal text
);
create index runs_kind_started on public.runs (kind, started_at desc);
create table public.leases (name text primary key, holder uuid not null, expires_at timestamptz not null);

create table public.scans (
  id bigint generated always as identity primary key,
  source text not null check (source in ('collector','screenshots')),
  rule text not null, params jsonb not null default '{}',
  window_from timestamptz, window_to timestamptz,
  expected int not null, expected_pairs text[] not null default '{}',
  note text, created_at timestamptz not null default now(),
  check (source = 'screenshots' or (window_from is not null and window_to > window_from))
);
create unique index scans_once on public.scans (rule, window_from, window_to) where source = 'collector';
create table public.scan_pairs (
  scan_id bigint not null references public.scans(id),
  instrument text not null,
  minutes int, avg_spread_bp double precision, sessions jsonb,
  saved_at timestamptz not null default now(),
  primary key (scan_id, instrument)
);
create table public.scan_results (
  scan_id bigint not null, instrument text not null, horizon int not null,
  tests int not null, days int,
  gross_bp double precision, follow_bp double precision, reverse_bp double precision,
  follow_2x_bp double precision, reverse_2x_bp double precision, follow_sd double precision,
  primary key (scan_id, instrument, horizon),
  foreign key (scan_id, instrument) references public.scan_pairs(scan_id, instrument)
);
create table public.notes (
  id bigint generated always as identity primary key,
  title text not null unique, body text not null, created_at timestamptz not null default now()
);

-- Access: the owner may read. Only the server may write.
create function public.is_owner() returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.owners where user_id = (select auth.uid())) $$;
do $$ declare t text; begin
  foreach t in array array['owners','settings','instruments','candle_days','runs','leases','scans','scan_pairs','scan_results','notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    if t not in ('owners','settings','leases') then
      execute format('grant select on public.%I to authenticated', t);
      execute format('create policy owner_reads on public.%I for select to authenticated using ((select public.is_owner()))', t);
    end if;
  end loop;
end $$;

create function public.take_lease(p_name text, p_holder uuid, p_seconds int) returns boolean language sql set search_path = '' as $$
  with got as (
    insert into public.leases as l values (p_name, p_holder, now() + make_interval(secs => p_seconds))
    on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at where l.expires_at < now()
    returning 1)
  select exists (select 1 from got) $$;
create function public.release_lease(p_name text, p_holder uuid) returns void language sql set search_path = '' as
$$ delete from public.leases where name = p_name and holder = p_holder $$;

create function public.save_instruments(p_list jsonb) returns void language sql set search_path = '' as $$
  insert into public.instruments as i (name, precision)
    select x->>'name', (x->>'precision')::int from jsonb_array_elements(p_list) x
  on conflict (name) do update set active = true, last_seen = now();
  update public.instruments set active = false
    where active and jsonb_array_length(p_list) > 0 and name not in (select x->>'name' from jsonb_array_elements(p_list) x) $$;

create function public.sync_states() returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('instrument', name, 'precision', precision, 'active', active,
    'synced_from', synced_from, 'synced_to', synced_to, 'failures', failures) order by name), '[]') from public.instruments $$;

-- The stretch we hold can only grow, so late or repeated calls cannot undo progress.
create function public.advance_sync(p_instrument text, p_from bigint, p_to bigint, p_last_candle bigint) returns void language sql set search_path = '' as $$
  update public.instruments set synced_from = least(synced_from, p_from), synced_to = greatest(synced_to, p_to),
    last_candle = greatest(last_candle, p_last_candle), last_success = now(), failures = 0, last_error = null
  where name = p_instrument $$;
create function public.record_failure(p_instrument text, p_error text) returns void language sql set search_path = '' as $$
  update public.instruments set failures = failures + 1, last_error = p_error, last_error_at = now() where name = p_instrument $$;

-- Saves only if nobody changed the day since it was read. Returns false when the caller must re-read.
create function public.save_candle_day(p_instrument text, p_day date, p_expected int, p_n int, p_first timestamptz, p_last timestamptz, p_precision int, p_data text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_expected = 0 then
    insert into public.candle_days (instrument, day, n, first_at, last_at, precision, data)
    values (p_instrument, p_day, p_n, p_first, p_last, p_precision, p_data) on conflict do nothing;
  else
    update public.candle_days set version = version + 1, n = p_n, first_at = p_first, last_at = p_last, data = p_data, updated_at = now()
    where instrument = p_instrument and day = p_day and version = p_expected and p_n >= n;
  end if;
  return found;
end $$;

create function public.ensure_scan(p_rule text, p_params jsonb, p_from timestamptz, p_to timestamptz, p_expected text[]) returns void language sql set search_path = '' as $$
  insert into public.scans (source, rule, params, window_from, window_to, expected, expected_pairs)
  values ('collector', p_rule, p_params, p_from, p_to, cardinality(p_expected), p_expected) on conflict do nothing $$;
create function public.missing_scan_pairs(p_rule text) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('scan_id', s.id, 'instrument', e, 'window_from', s.window_from, 'window_to', s.window_to) order by s.window_from desc, e), '[]')
  from public.scans s cross join unnest(s.expected_pairs) e
  where s.source = 'collector' and s.rule = p_rule
    and not exists (select 1 from public.scan_pairs r where r.scan_id = s.id and r.instrument = e) $$;
-- A pair and all its horizons are saved together or not at all. The first saved result stands.
create function public.save_scan_result(p_scan bigint, p_instrument text, p_result jsonb) returns boolean language plpgsql set search_path = '' as $$
begin
  insert into public.scan_pairs (scan_id, instrument, minutes, avg_spread_bp, sessions)
  values (p_scan, p_instrument, (p_result->>'minutes')::int, (p_result->>'avg_spread_bp')::float8, p_result->'sessions') on conflict do nothing;
  if not found then return false; end if;
  insert into public.scan_results
  select p_scan, p_instrument, r.horizon, r.tests, r.days, r.gross_bp, r.follow_bp, r.reverse_bp, r.follow_2x_bp, r.reverse_2x_bp, r.follow_sd
  from jsonb_to_recordset(p_result->'results') r(horizon int, tests int, days int, gross_bp float8, follow_bp float8, reverse_bp float8, follow_2x_bp float8, reverse_2x_bp float8, follow_sd float8);
  return true;
end $$;

-- Everything the dashboard needs in one read. Also readable from a chat: select public.dashboard();
create function public.dashboard() returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'instruments', (select coalesce(jsonb_agg(to_jsonb(i) - 'precision' order by name), '[]') from public.instruments i),
    'days', (select coalesce(jsonb_object_agg(instrument, d), '{}') from
      (select instrument, jsonb_object_agg(day, n) d from public.candle_days where day >= current_date - 60 group by 1) x),
    'archive', (select jsonb_build_object('minutes', coalesce(sum(n),0), 'first', min(first_at), 'last', max(last_at)) from public.candle_days),
    'runs', (select coalesce(jsonb_agg(to_jsonb(r) order by r.started_at desc), '[]') from (select * from public.runs order by started_at desc limit 40) r),
    'problems', (select coalesce(jsonb_agg(to_jsonb(r) order by r.started_at desc), '[]') from
      (select * from public.runs where status in ('partial','failed','interrupted') order by started_at desc limit 20) r),
    'last_ok', (select max(finished_at) from public.runs where kind = 'latest' and status in ('ok','partial')),
    'last_attempt', (select max(started_at) from public.runs where kind = 'latest'),
    'scans', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'source', s.source, 'rule', s.rule, 'window_from', s.window_from, 'window_to', s.window_to,
        'expected', s.expected, 'saved', (select count(*) from public.scan_pairs p where p.scan_id = s.id), 'note', s.note, 'created_at', s.created_at,
        'totals', (select jsonb_agg(t) from (select horizon, sum(tests) tests, sum(follow_bp*tests)/nullif(sum(tests),0) follow_bp,
          sum(reverse_bp*tests)/nullif(sum(tests),0) reverse_bp from public.scan_results r where r.scan_id = s.id group by horizon order by horizon) t))
        order by s.window_from desc nulls last), '[]') from public.scans s)) $$;
create function public.scan_detail(p_scan bigint) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('results',
    (select jsonb_agg(to_jsonb(r) - 'scan_id' - 'instrument' order by horizon) from public.scan_results r where r.scan_id = p.scan_id and r.instrument = p.instrument))
    order by p.instrument), '[]') from public.scan_pairs p where p.scan_id = p_scan $$;
