-- Hourly history and written-down experiments. The plan is recorded before results and cannot be edited afterwards.
create table public.hour_history (
  instrument text not null references public.instruments(name), start date not null,
  n int not null, precision int not null, data text not null, saved_at timestamptz not null default now(),
  primary key (instrument, start)
);
create table public.experiments (
  id text primary key, plan jsonb not null, summary text not null, recorded_at timestamptz not null default now(),
  verdict jsonb, judged_at timestamptz
);
create table public.experiment_pairs (
  experiment text not null references public.experiments(id), instrument text not null,
  hours int not null, result jsonb not null, saved_at timestamptz not null default now(),
  primary key (experiment, instrument)
);
create function public.keep_experiment() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.id <> old.id or new.plan <> old.plan or new.summary <> old.summary or new.recorded_at <> old.recorded_at
    or old.verdict is not null then raise exception 'A recorded experiment cannot be changed'; end if;
  return new;
end $$;
create trigger keep_experiment before update or delete on public.experiments for each row execute function public.keep_experiment();
do $$ declare t text; begin
  foreach t in array array['hour_history','experiments','experiment_pairs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy owner_reads on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;
revoke all on function public.keep_experiment() from public, anon, authenticated;
