-- Runs the collector around the clock. The shared key is generated here and never leaves the project.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'collector_key');

create function public.verify_collector_key(p_key text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'collector_key' and decrypted_secret = p_key) $$;

-- Does nothing until settings.function_url is filled in, which is also the off switch.
create function public.invoke_collector(p_task text) returns void language sql security definer set search_path = '' as $$
  select net.http_post(
    url := s.function_url,
    body := jsonb_build_object('task', p_task),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-collector-key', (select decrypted_secret from vault.decrypted_secrets where name = 'collector_key')),
    timeout_milliseconds := 150000)
  from public.settings s where s.function_url is not null $$;

select cron.schedule('fx-latest', '*/15 * * * *', $$select public.invoke_collector('latest')$$);
select cron.schedule('fx-backfill', '* * * * *', $$select public.invoke_collector('backfill')$$);
select cron.schedule('fx-scan', '*/2 * * * *', $$select public.invoke_collector('scan')$$);
select cron.schedule('fx-tidy', '17 3 * * *', $$delete from public.runs where status = 'ok' and started_at < now() - interval '30 days'; delete from cron.job_run_details where end_time < now() - interval '3 days'$$);

-- Functions are callable by everyone unless told otherwise.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('is_owner','take_lease','release_lease','save_instruments','sync_states','advance_sync','record_failure','save_candle_day',
      'ensure_scan','missing_scan_pairs','save_scan_result','dashboard','scan_detail','verify_collector_key','invoke_collector') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    if f.proname in ('is_owner','dashboard','scan_detail') then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
