-- Daily bid/ask history for slower rules.
create table public.day_history (like public.hour_history including all);
alter table public.day_history add foreign key (instrument) references public.instruments(name);
alter table public.day_history enable row level security;
revoke all on public.day_history from anon, authenticated;
grant all on public.day_history to service_role;
grant select on public.day_history to authenticated;
create policy owner_reads on public.day_history for select to authenticated using ((select public.is_owner()));
