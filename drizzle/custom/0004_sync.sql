-- Cloud sync groundwork (docs/18 §B3a). Idempotent; applied after 0001–0003 on every migrate / seed / desktop boot.
-- Every synced row gets a permanent global id (`uid`) and the node that made it (`origin_node`: "W" = the website's
-- database, "S1", "S2"… = a desktop PC, the licence's series). Integer ids stay local to each database; sync refers to
-- rows by uid. A generic trigger records every insert / update / delete in sync_changes, so no service has to know
-- about sync. Changes applied from another node set `app.sync_origin` (that node's code) so they aren't sent back.
-- These columns and tables are deliberately not in the Drizzle schema: the app never reads them, only src/lib/sync.

create table if not exists sync_meta (key text primary key, value text not null);
create table if not exists sync_changes (
  seq bigint generated always as identity primary key,
  tbl text not null,
  uid uuid not null,
  op char(1) not null check (op in ('i', 'u', 'd')),
  origin text,                                  -- null = made on this node; else the node it was received from
  at timestamptz not null default now()
);
create index if not exists sync_changes_local_idx on sync_changes (seq) where origin is null;
alter table sync_meta enable row level security;
alter table sync_changes enable row level security;

-- This database's node code; null until set (the website's databases: "W", set by migrate; a PC: its licence series).
create or replace function sync_node() returns text language sql stable as $$
  select value from sync_meta where key = 'node'
$$;

create or replace function sync_capture() returns trigger language plpgsql as $$
declare o text := nullif(current_setting('app.sync_origin', true), '');
begin
  if tg_op = 'DELETE' then
    insert into sync_changes (tbl, uid, op, origin) values (tg_table_name, old.uid, 'd', o);
  elsif tg_op = 'INSERT' then
    insert into sync_changes (tbl, uid, op, origin) values (tg_table_name, new.uid, 'i', o);
  elsif new is distinct from old then
    insert into sync_changes (tbl, uid, op, origin) values (tg_table_name, new.uid, 'u', o);
  end if;
  return null;
end $$;

-- Tables that are NOT synced (keep in step with LOCAL_TABLES in src/lib/sync/tables.ts — a test checks):
--   platform / control rows, the permission registry, background jobs, per-node number series, print queues, sign-in
--   attempts, and derived state that each node rebuilds from synced facts (stock_levels).
do $$
declare
  t text;
  local_only text[] := array['sync_meta', 'sync_changes', 'permissions', 'plans', 'subscriptions', 'subscription_payments',
    'tenant_databases', 'login_directory', 'devices', 'activation_keys', 'licences', 'jobs', 'number_sequences',
    'print_jobs', 'print_agents', 'auth_audit', 'stock_levels'];
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and c.relname <> all (local_only) order by 1 loop
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'uid') then
      -- one rewrite to give existing rows their uid; origin_node stays null on old rows (= made before sync existed)
      execute format('alter table public.%I add column uid uuid not null default gen_random_uuid()', t);
      execute format('alter table public.%I add column origin_node text', t);
      execute format('alter table public.%I alter column origin_node set default sync_node()', t);
      execute format('create unique index %I on public.%I (uid)', t || '_uid_key', t);
    end if;
    execute format('create or replace trigger sync_capture after insert or update or delete on public.%I for each row execute function sync_capture()', t);
  end loop;
end $$;
