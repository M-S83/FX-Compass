-- Auto-trader records. A separate schema, reachable only through the trader_* functions and only by the server.
create schema trader;
revoke all on schema trader from public;

create table trader.control (one boolean primary key default true check (one), stopped text, changed_at timestamptz not null default now());
insert into trader.control (stopped) values ('Not connected to the practice account yet');

create table trader.orders (
  n bigint generated always as identity,
  key text primary key check (key <> ''),
  ticker text not null check (ticker <> ''), currency text not null check (currency in ('GBP', 'GBX')),
  quantity numeric not null check (quantity <> 0 and quantity <> 'NaN'), limit_price numeric not null check (limit_price > 0 and limit_price <> 'NaN'),
  reason text not null check (reason <> ''), quote jsonb not null, sent_at timestamptz not null,
  status text not null default 'sending' check (status in ('sending', 'unknown', 'working', 'refused', 'filled', 'cancelled', 'rejected')),
  broker_id bigint unique, fills jsonb not null default '[]', error text,
  check (status not in ('working', 'filled', 'cancelled', 'rejected') or broker_id is not null)
);
-- One unsettled order at a time, enforced by the database itself.
create unique index orders_one_unsettled on trader.orders ((true)) where status in ('sending', 'unknown', 'working');

create table trader.events (id bigint generated always as identity primary key, at timestamptz not null default now(), key text, what text not null, detail jsonb);
alter table trader.control enable row level security; alter table trader.orders enable row level security; alter table trader.events enable row level security;

-- Records are kept: nothing can be deleted, an order's terms never change, and a finished order stays finished.
create function trader.keep() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'UPDATE' or tg_table_name = 'events' then raise exception 'Auto-trader records cannot be changed or removed'; end if;
  if (new.key, new.ticker, new.currency, new.quantity, new.limit_price, new.reason, new.quote, new.sent_at) is distinct from (old.key, old.ticker, old.currency, old.quantity, old.limit_price, old.reason, old.quote, old.sent_at)
    or (old.broker_id is not null and new.broker_id is distinct from old.broker_id) then raise exception 'The terms of an order cannot be changed'; end if;
  if not (case old.status when 'sending' then new.status in ('working', 'unknown', 'refused') when 'unknown' then new.status = 'working' when 'working' then new.status in ('filled', 'cancelled', 'rejected') else false end)
    then raise exception 'An order cannot go from % to %', old.status, new.status; end if;
  return new;
end $$;
create trigger keep before update or delete on trader.orders for each row execute function trader.keep();
create trigger keep_all before truncate on trader.orders execute function trader.keep();
create trigger keep before update or delete on trader.events for each row execute function trader.keep();
create trigger keep_all before truncate on trader.events execute function trader.keep();

create function trader.log_order() returns trigger language plpgsql set search_path = '' as $$
begin
  insert into trader.events (key, what, detail) values (new.key, new.status, jsonb_strip_nulls(jsonb_build_object('broker_id', new.broker_id, 'error', new.error, 'fills', nullif(new.fills, '[]'))));
  return null;
end $$;
create trigger log after insert or update on trader.orders for each row execute function trader.log_order();

create function public.trader_stop_reason() returns text language sql stable security definer set search_path = '' as $$ select stopped from trader.control $$;

create function public.trader_stop(p_reason text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_reason, '') = '' then raise exception 'A reason is needed'; end if;
  update trader.control set stopped = p_reason, changed_at = now() where stopped is null;
  if found then insert into trader.events (what, detail) values ('stopped', jsonb_build_object('reason', p_reason)); end if;
end $$;

-- For the owner only, run by hand. The app cannot restart itself.
create function trader.resume(p_note text) returns void language plpgsql set search_path = '' as $$
begin
  if coalesce(p_note, '') = '' then raise exception 'A note is needed'; end if;
  insert into trader.events (what, detail) select 'resumed', jsonb_build_object('note', p_note, 'was', stopped) from trader.control;
  update trader.control set stopped = null, changed_at = now();
end $$;

-- True once per key, ever. p_seen is how many orders the caller knew about, so a decision based on old records is refused.
create function public.trader_claim(p_order jsonb, p_seen bigint) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from trader.control where stopped is null for update;
  if not found then return false; end if;
  if (select count(*) from trader.orders) is distinct from p_seen or exists (select 1 from trader.orders where key = p_order->>'key' or status in ('sending', 'unknown', 'working')) then return false; end if;
  insert into trader.orders (key, ticker, currency, quantity, limit_price, reason, quote, sent_at)
  values (p_order->>'key', p_order->>'ticker', p_order->>'currency', (p_order->>'quantity')::numeric, (p_order->>'limitPrice')::numeric, p_order->>'reason', p_order->'quote', to_timestamp((p_order->>'sentAt')::numeric / 1000));
  return true;
end $$;

-- Late news about an order that has already moved on is ignored. Anything contradictory is an error.
create function public.trader_update(p_key text, p_patch jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare o trader.orders; s text := p_patch->>'status'; b bigint := (p_patch->>'id')::bigint;
begin
  select * into o from trader.orders where key = p_key for update;
  if not found then raise exception 'No such order'; end if;
  if b is null or b = o.broker_id then
    if o.status = s or (s = 'unknown' and o.broker_id is not null) or (s = 'working' and b = o.broker_id) then return; end if;
  end if;
  update trader.orders set status = s, broker_id = coalesce(b, broker_id), fills = coalesce(p_patch->'fills', fills), error = coalesce(p_patch->>'error', error) where key = p_key;
end $$;

create function public.trader_orders() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', key, 'ticker', ticker, 'currency', currency, 'quantity', quantity, 'limitPrice', limit_price, 'reason', reason, 'quote', quote,
    'sentAt', round(extract(epoch from sent_at) * 1000), 'status', status, 'id', broker_id, 'fills', fills, 'error', error) order by n), '[]') from trader.orders
$$;

revoke all on function public.trader_stop_reason(), public.trader_stop(text), public.trader_claim(jsonb, bigint), public.trader_update(text, jsonb), public.trader_orders() from public, anon, authenticated;
grant execute on function public.trader_stop_reason(), public.trader_stop(text), public.trader_claim(jsonb, bigint), public.trader_update(text, jsonb), public.trader_orders() to service_role;
revoke all on function trader.resume(text), trader.keep(), trader.log_order() from public;
