-- Live watcher: pretend money only. Every setup is recorded and followed to its end, whether or not an account took it.
create table public.watch_versions (id text primary key, plan jsonb not null, summary text not null, started_at timestamptz not null default now());
create table public.watch_signals (
  id bigint generated always as identity primary key,
  version text not null references public.watch_versions(id),
  rule text not null, pair text not null references public.instruments(name), side int not null check (side in (-1, 1)),
  minute bigint not null, opened bigint not null, block text not null, why text not null,
  entry float8 not null, stop float8 not null, target float8 not null, close_by bigint not null,
  move_bp float8 not null, spread_bp float8 not null, eligible boolean not null, recorded_at timestamptz not null default now(),
  closed bigint, exit float8, reason text check (reason in ('stop','target','time')), result_bp float8, cost_bp float8, best_bp float8, lesson text,
  unique (version, rule, pair, minute), check (closed is null or (closed > opened and result_bp is not null))
);
create index watch_signals_open on public.watch_signals (version) where closed is null;
create index watch_signals_time on public.watch_signals (version, opened desc);
create table public.watch_decisions (
  signal_id bigint not null references public.watch_signals(id), book text not null check (book in ('learning','steady')),
  taken boolean not null, reason text not null, notional float8 not null check (notional >= 0), expected_bp float8, evidence int, pnl float8,
  primary key (signal_id, book), check (taken or (notional = 0 and pnl is null))
);
create table public.watch_hours (
  version text not null references public.watch_versions(id), hour timestamptz not null,
  runs int not null default 0, looks int not null default 0, minutes int not null default 0, failed_runs int not null default 0,
  reasons jsonb not null default '{}', last_error text, last_at timestamptz not null default now(), primary key (version, hour)
);
create table public.daily_reports (version text not null references public.watch_versions(id), day date not null, body text not null, written_at timestamptz not null default now(), primary key (version, day));

create function public.keep_version() returns trigger language plpgsql set search_path = '' as $$ begin raise exception 'Recorded rules cannot be changed. Start a new version.'; end $$;
create trigger keep_version before update or delete on public.watch_versions for each row execute function public.keep_version();
-- A finished result is final, and nothing recorded at entry can be edited.
create function public.keep_signal() returns trigger language plpgsql set search_path = '' as $$ begin
  if tg_op = 'DELETE' or old.closed is not null or (old.version, old.rule, old.pair, old.side, old.minute, old.opened, old.entry, old.stop, old.target, old.close_by, old.eligible)
    is distinct from (new.version, new.rule, new.pair, new.side, new.minute, new.opened, new.entry, new.stop, new.target, new.close_by, new.eligible) then raise exception 'A recorded signal cannot be changed'; end if;
  return new; end $$;
create trigger keep_signal before update or delete on public.watch_signals for each row execute function public.keep_signal();
create function public.keep_decision() returns trigger language plpgsql set search_path = '' as $$ begin
  if tg_op = 'DELETE' or old.pnl is not null or (old.taken, old.reason, old.notional) is distinct from (new.taken, new.reason, new.notional) then raise exception 'A recorded decision cannot be changed'; end if;
  return new; end $$;
create trigger keep_decision before update or delete on public.watch_decisions for each row execute function public.keep_decision();

-- Balances are always worked out from the individual trades, never stored.
create function public.watch_books(p_version text) returns jsonb language sql stable set search_path = '' as $$
  with t as (
    select d.book, s.id, s.pair, s.closed, d.notional, d.pnl,
      sum(coalesce(d.pnl, 0)) over (partition by d.book order by s.closed nulls last, s.id) run
    from public.watch_decisions d join public.watch_signals s on s.id = d.signal_id where s.version = p_version and d.taken)
  select jsonb_object_agg(b.book, jsonb_build_object(
    'equity', b.start + coalesce((select sum(pnl) from t where t.book = b.book), 0),
    'peak', greatest(b.start, b.start + coalesce((select max(run) from t where t.book = b.book and closed is not null), 0)),
    'dayPnl', coalesce((select sum(pnl) from t where t.book = b.book and (to_timestamp(closed * 60) at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date), 0),
    'trades', (select count(*) from t where t.book = b.book and closed is not null), 'wins', (select count(*) from t where t.book = b.book and pnl > 0),
    'open', coalesce((select jsonb_agg(jsonb_build_object('pair', pair, 'notional', notional)) from t where t.book = b.book and closed is null), '[]')))
  from (select x.book, coalesce((v.plan->'account'->>'start')::float8, 500) start from (values ('learning'), ('steady')) x(book) join public.watch_versions v on v.id = p_version) b $$;
create function public.watch_stats(p_version text) returns jsonb language sql stable set search_path = '' as $$
  with s as (select rule, pair, block, result_bp r from public.watch_signals where version = p_version and closed is not null and eligible)
  select coalesce(jsonb_object_agg(rule, jsonb_build_object('n', n, 'sum', total,
    'pairs', (select jsonb_object_agg(pair, x) from (select pair, jsonb_build_array(count(*), sum(r)) x from s where s.rule = a.rule group by 1) p),
    'blocks', (select jsonb_object_agg(block, x) from (select block, jsonb_build_array(count(*), sum(r)) x from s where s.rule = a.rule group by 1) p))), '{}')
  from (select rule, count(*) n, sum(r) total from s group by 1) a $$;
create function public.watch_load(p_version text) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('books', public.watch_books(p_version), 'stats', public.watch_stats(p_version),
    'signals', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from public.watch_signals s where version = p_version
      and (closed is null or opened > (select max(opened) from public.watch_signals where version = p_version) - 300))) $$;

create function public.watch_open(p_version text, p jsonb) returns bigint language plpgsql set search_path = '' as $$
declare new_id bigint; begin
  insert into public.watch_signals (version, rule, pair, side, minute, opened, block, why, entry, stop, target, close_by, move_bp, spread_bp, eligible)
  select p_version, r.rule, r.pair, r.side, r.minute, r.opened, r.block, r.why, r.entry, r.stop, r.target, r.close_by, r.move_bp, r.spread_bp, r.eligible
  from jsonb_to_record(p) r(rule text, pair text, side int, minute bigint, opened bigint, block text, why text, entry float8, stop float8, target float8, close_by bigint, move_bp float8, spread_bp float8, eligible boolean)
  on conflict do nothing returning id into new_id;
  if new_id is not null then
    insert into public.watch_decisions (signal_id, book, taken, reason, notional, expected_bp, evidence)
    select new_id, d.book, d.taken, d.reason, d.notional, d.expected_bp, d.evidence from jsonb_to_recordset(p->'decisions') d(book text, taken boolean, reason text, notional float8, expected_bp float8, evidence int);
  end if;
  return new_id; end $$;
create function public.watch_close(p_id bigint, p jsonb) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.watch_signals set closed = (p->>'closed')::bigint, exit = (p->>'exit')::float8, reason = p->>'reason', result_bp = (p->>'result_bp')::float8,
    cost_bp = (p->>'cost_bp')::float8, best_bp = (p->>'best_bp')::float8, lesson = p->>'lesson' where id = p_id and closed is null;
  if not found then return false; end if;
  update public.watch_decisions set pnl = notional * (p->>'result_bp')::float8 / 10000 where signal_id = p_id and taken;
  return true; end $$;
create function public.watch_beat(p_version text, p jsonb) returns void language sql set search_path = '' as $$
  insert into public.watch_hours as h (version, hour, runs, looks, minutes, failed_runs, reasons, last_error)
  values (p_version, date_trunc('hour', (p->>'at')::timestamptz), 1, (p->>'looks')::int, (p->>'minutes')::int, (p->>'error' is not null)::int, p->'reasons', p->>'error')
  on conflict (version, hour) do update set runs = h.runs + 1, looks = h.looks + excluded.looks, minutes = h.minutes + excluded.minutes, failed_runs = h.failed_runs + excluded.failed_runs,
    last_error = coalesce(excluded.last_error, h.last_error), last_at = now(),
    -- { reason: { pair: count } }, added together
    reasons = (select coalesce(jsonb_object_agg(reason, pairs), '{}') from (select reason, jsonb_object_agg(pair, n) pairs from
      (select r.key reason, q.key pair, sum(q.value::int) n from (select * from jsonb_each(h.reasons) union all select * from jsonb_each(excluded.reasons)) r, jsonb_each_text(r.value) q group by 1, 2) a group by 1) b) $$;

-- End-of-day report in plain words, built only from saved records.
create function public.write_daily_report(p_version text, p_day date) returns text language plpgsql set search_path = '' as $$
declare t text; a jsonb := public.watch_books(p_version); r record; names jsonb := '{"breakout":"Breakouts from quiet hours","open":"London and New York opens","laggard":"Lagging pairs"}';
  k float8 := (select (plan->'learning'->>'shrink')::float8 from public.watch_versions where id = p_version); need int := (select (plan->'learning'->>'minExamples')::int from public.watch_versions where id = p_version);
begin
  create temp table if not exists report_day (id bigint, rule text, pair text, eligible boolean, closed bigint, result_bp float8, lesson text, book text, taken boolean, pnl float8, reason text) on commit drop;
  truncate pg_temp.report_day;
  insert into pg_temp.report_day select s.id, s.rule, s.pair, s.eligible, s.closed, s.result_bp, s.lesson, d.book, d.taken, d.pnl, d.reason
    from public.watch_signals s join public.watch_decisions d on d.signal_id = s.id
    where s.version = p_version and (to_timestamp(s.opened * 60) at time zone 'Europe/London')::date = p_day;
  t := 'Pretend money only. No real orders were placed.' || E'\n\n';
  for r in select b.book, count(d.id) filter (where d.taken) taken, count(d.id) filter (where d.taken and d.pnl > 0) won, coalesce(sum(d.pnl), 0) pnl from (values ('learning'), ('steady')) b(book) left join pg_temp.report_day d using (book) group by 1 order by 1 loop
    t := t || case r.book when 'learning' then 'Learning account' else 'Comparison account (no learning)' end || ': ' || r.taken || case when r.taken = 1 then ' trade, ' else ' trades, ' end || r.won || ' won, '
      || case when r.pnl < 0 then '-' else '+' end || '£' || to_char(abs(r.pnl), 'FM999990.00') || ' today. Balance £' || to_char((a->r.book->>'equity')::numeric, 'FM999990.00') || E'.\n';
  end loop;
  t := t || E'\nSetups found: ' || (select count(distinct id) from pg_temp.report_day) || '. ' || (select count(distinct id) from pg_temp.report_day where not eligible) || E' were ruled out because the spread was too wide.\n';
  if exists (select 1 from pg_temp.report_day where book = 'learning' and not taken and eligible) then
    t := t || E'\nWhy the learning account stayed out:\n' || (select string_agg('- ' || n || ' x ' || g, E'\n' order by n desc) from
      (select case when reason like 'Past results%' then 'past results of similar setups are poor' else rtrim(reason, '.') end g, count(*) n from pg_temp.report_day where book = 'learning' and not taken and eligible group by 1) x) || E'\n';
  end if;
  if exists (select 1 from pg_temp.report_day where closed is not null and eligible) then
    t := t || E'\nWhat happened to every usable setup, taken or not:\n' || (select string_agg('- ' || n || ' x ' || lesson, E'\n' order by n desc) from (select lesson, count(distinct id) n from pg_temp.report_day where closed is not null and eligible group by 1) x) || E'\n';
  end if;
  t := t || E'\nWhat it has learned so far (average after costs, all days):\n';
  for r in select key rule, (value->>'n')::int n, (value->>'sum')::float8 total from jsonb_each(public.watch_stats(p_version)) order by 1 loop
    t := t || '- ' || coalesce(names->>r.rule, r.rule) || ': ' || to_char(r.total / r.n, 'SG990.0') || ' bp over ' || r.n || case when r.n = 1 then ' result. ' else ' results. ' end
      || case when r.n < need then 'Still gathering evidence.' when r.total / (r.n + k) <= 0 then 'Mostly avoided for now, still followed on paper.' else 'Still being traded.' end || E'\n';
  end loop;
  if not exists (select 1 from jsonb_each(public.watch_stats(p_version))) then t := t || E'- Nothing yet: no setups have finished.\n'; end if;
  t := t || (select E'\nWatching: ' || coalesce(sum(minutes), 0) || ' minutes checked, ' || coalesce(sum(looks), 0) || ' looks, ' || coalesce(sum(failed_runs), 0) || ' runs with a problem.' from public.watch_hours where version = p_version and (hour at time zone 'Europe/London')::date = p_day);
  insert into public.daily_reports (version, day, body) values (p_version, p_day, t) on conflict (version, day) do update set body = excluded.body, written_at = now();
  return t; end $$;

create function public.live() returns jsonb language sql stable set search_path = '' as $$
  with v as (select * from public.watch_versions order by started_at desc limit 1)
  select jsonb_build_object('version', v.id, 'summary', v.summary, 'started_at', v.started_at, 'books', public.watch_books(v.id), 'stats', public.watch_stats(v.id), 'learning', v.plan->'learning',
    'last_at', (select max(last_at) from public.watch_hours where version = v.id),
    'today', (select jsonb_build_object('minutes', coalesce(sum(minutes), 0), 'looks', coalesce(sum(looks), 0), 'failed_runs', coalesce(sum(failed_runs), 0), 'last_error', (array_agg(last_error order by hour desc) filter (where last_error is not null))[1])
      from public.watch_hours where version = v.id and hour > now() - interval '24 hours'),
    'signals', (select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('precision', i.precision, 'decisions', (select jsonb_object_agg(d.book, to_jsonb(d) - 'signal_id' - 'book') from public.watch_decisions d where d.signal_id = s.id)) order by s.opened desc, s.id desc), '[]')
      from (select * from public.watch_signals where version = v.id order by closed is null desc, opened desc limit 60) s join public.instruments i on i.name = s.pair),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'body', body) order by day desc), '[]') from (select * from public.daily_reports where version = v.id order by day desc limit 30) r))
  from v $$;

-- Same address, key and off switch as the collector: nothing runs while settings.function_url is empty.
create function public.invoke_watcher() returns void language sql security definer set search_path = '' as $$
  select net.http_post(url := regexp_replace(s.function_url, '/collector$', '/watcher'), body := '{"task":"watch"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-collector-key', (select decrypted_secret from vault.decrypted_secrets where name = 'collector_key')), timeout_milliseconds := 90000)
  from public.settings s where s.function_url ~ '/collector$' and exists (select 1 from public.watch_versions) $$;
select cron.schedule('fx-watch', '* * * * *', $$select public.invoke_watcher()$$);
select cron.schedule('fx-report', '20 22 * * 1-5', $$select public.write_daily_report(id, (now() at time zone 'Europe/London')::date) from public.watch_versions order by started_at desc limit 1$$);

do $$ declare t text; f record; begin
  foreach t in array array['watch_versions','watch_signals','watch_decisions','watch_hours','daily_reports'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy owner_reads on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('keep_version','keep_signal','keep_decision','watch_books','watch_stats','watch_load','watch_open','watch_close','watch_beat','write_daily_report','live','invoke_watcher') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    if f.proname in ('live','watch_books','watch_stats') then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
