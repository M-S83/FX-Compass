-- Monthly three-month interest rates (OECD), used to estimate the cost of holding positions overnight.
create table public.interest_rates (
  currency text not null check (currency ~ '^[A-Z]{3}$'), month date not null, rate numeric not null,
  source text not null, fetched_at timestamptz not null default now(), primary key (currency, month));
alter table public.interest_rates enable row level security;
revoke all on public.interest_rates from anon, authenticated;
grant all on public.interest_rates to service_role;
grant select on public.interest_rates to authenticated;
create policy owner_reads on public.interest_rates for select to authenticated using ((select public.is_owner()));
