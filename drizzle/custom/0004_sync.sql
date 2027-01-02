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
-- the transaction that made the change: a reader only takes changes of transactions that have all finished
-- (xid < the oldest one still running), so a slow transaction can never be skipped by a cursor that moved past it
alter table sync_changes add column if not exists xid xid8 not null default pg_current_xact_id();
create index if not exists sync_changes_xid_idx on sync_changes (xid, seq);
-- "did this company just change something?" (the website's near-instant ping to PCs, src/lib/sync/notify.ts)
create index if not exists sync_changes_local_at_idx on sync_changes (at) where origin is null;
drop index if exists sync_changes_local_idx;
-- rows received before what they point at (a parent in a later batch) wait here and are retried with every batch
create table if not exists sync_inbox (
  tbl text not null, uid uuid not null, from_node text not null, row jsonb, received_at timestamptz not null default now(),
  primary key (tbl, uid)
);
-- the business a waiting row belongs to (a database can hold many): each business's upload retries only its own
-- rows, under that business's lock (lib/sync/engine.ts apply). Null = waiting from before this was kept.
alter table sync_inbox add column if not exists business_id bigint;
-- the business of a deleted row (rows with their own business_id): a business's pull never gets another's deletes
alter table sync_changes add column if not exists bid bigint;
-- rows that could not be applied (same mobile / number made on two PCs offline, …): Settings › Sync lists them
create table if not exists sync_conflicts (
  id bigint generated always as identity primary key,
  tbl text not null, uid uuid not null, from_node text not null, row jsonb, error text not null,
  at timestamptz not null default now(), resolved_at timestamptz
);
-- rejected: not applied (Try again / Dismiss) · renamed: applied with a changed SKU / code · merged: taken as the same
-- row as one here (sync_aliases) — the last two are applied, kept for the record
alter table sync_conflicts add column if not exists kind text not null default 'rejected';
-- a row received from another node that is the same thing as one already here (a category / unit / … of the same
-- name made on two PCs offline): its uid points at the local row, so what refers to it lands on the local one
create table if not exists sync_aliases (
  tbl text not null, uid uuid not null, local_uid uuid not null, at timestamptz not null default now(),
  primary key (tbl, uid)
);
alter table sync_aliases enable row level security;
-- a link of a received row whose target is not here yet: filled in when it arrives (src/lib/sync/links.ts). `path`: where
-- the id is inside a json column, '' for a plain column
create table if not exists sync_links (
  business_id bigint not null, tbl text not null, uid uuid not null, col text not null, path text not null default '',
  ref_tbl text not null, ref_uid uuid not null, from_node text not null, at timestamptz not null default now(),
  primary key (tbl, uid, col, path)
);
create index if not exists sync_links_ref_idx on sync_links (business_id, ref_tbl, ref_uid);
create index if not exists sync_links_uid_idx on sync_links (uid);
alter table sync_links enable row level security;
-- (website) how far each PC has read this database's log — a change after it is one that PC hasn't seen, so an edit it
-- sends of the same row was made apart (lib/sync/review.ts)
create table if not exists sync_peers (node text primary key, x text not null, s text not null, at timestamptz not null default now());
alter table sync_peers enable row level security;
-- B3d: what a person decides (Settings › Conflicts) — synced, so it shows on every node and is decided once:
--   edit: one record changed on two nodes while apart; the version here was kept, `fields` holds both values of every
--         field that differs ({"col": {"here": …, "there": …}}, references as uids) — pick per field
--   cancel / change: a request to the node that made a bill (only it may change it) — it approves, or one takes it over
create table if not exists sync_reviews (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  kind text not null check (kind in ('edit', 'cancel', 'change')),
  tbl text not null, row_uid uuid not null,
  title text not null,
  fields jsonb,
  here_node text, there_node text,
  note text, money text,
  requested_by text,
  status text not null default 'open' check (status in ('open', 'done', 'rejected')),
  resolution text, resolved_by text, resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists sync_reviews_open_idx on sync_reviews (business_id, status, created_at desc);
alter table sync_reviews enable row level security;
alter table sync_meta enable row level security;
alter table sync_changes enable row level security;
alter table sync_inbox enable row level security;
alter table sync_conflicts enable row level security;

-- This database's node code; null until set (the website's databases: "W", set by migrate; a PC: its licence series).
create or replace function sync_node() returns text language sql stable as $$
  select value from sync_meta where key = 'node'
$$;

create or replace function sync_capture() returns trigger language plpgsql as $$
declare o text := nullif(current_setting('app.sync_origin', true), '');
begin
  -- docs/40 §4.2: this business is moving (or has moved) to its shop PC. Only that PC's sync may still change its data
  -- here; whatever else tries (an old tab, a background job, a web order) is refused, so nothing is left behind.
  -- The business row itself stays open: the platform keeps its name and plan details there.
  if o is null and tg_table_name <> 'businesses' and exists (select 1 from sync_closed)
     and coalesce(current_setting('app.sync_apply', true), '') <> 'on'
     and exists (select 1 from sync_closed c where c.business_id = (to_jsonb(case when tg_op = 'DELETE' then old else new end) ->> 'business_id')::bigint) then
    raise exception 'BUSINESS_CLOSED';
  end if;
  if tg_op = 'DELETE' then
    insert into sync_changes (tbl, uid, op, origin, bid) values (tg_table_name, old.uid, 'd', o, (to_jsonb(old) ->> 'business_id')::bigint);
  elsif tg_op = 'INSERT' then
    insert into sync_changes (tbl, uid, op, origin) values (tg_table_name, new.uid, 'i', o);
  elsif new is distinct from old then
    insert into sync_changes (tbl, uid, op, origin) values (tg_table_name, new.uid, 'u', o);
  end if;
  return null;
end $$;

-- Tables that are NOT synced (keep in step with LOCAL_TABLES in src/lib/sync/node.ts — a test checks):
--   platform / control rows, the permission registry, background jobs, per-node number series, print queues, sign-in
--   attempts, the country master (filled by migration in every database), ZATCA EGS units and their signed invoices
--   (each node is its own EGS unit with its own counter and hash chain), and derived state that each node rebuilds from synced facts (stock_levels).
do $$
declare
  t text;
  local_only text[] := array['sync_meta', 'sync_changes', 'sync_inbox', 'sync_conflicts', 'sync_aliases', 'sync_links', 'sync_peers', 'permissions', 'plans', 'subscriptions', 'subscription_payments',
    'tenant_databases', 'login_directory', 'business_addresses', 'devices', 'activation_keys', 'licences', 'jobs', 'number_sequences',
    'print_jobs', 'print_agents', 'scale_jobs', 'auth_audit', 'stock_levels', 'countries', 'deduction_starter_rules', 'ai_connections', 'ai_tool_calls', 'ai_write_claims', 'oauth_clients', 'oauth_codes', 'store_api_keys', 'store_api_errors', 'ecom_customer_sessions', 'ecom_otp_requests', 'ecom_payment_accounts', 'ecom_online_payments', 'platform_settings',
    'log_databases', 'log_outbox', 'security_attempts', 'database_sizes', 'zatca_units', 'zatca_documents', 'zatca_attempts', 'zatca_versions', 'zatca_notices',
    'wa_channels', 'wa_conversations', 'wa_messages', 'einv_providers', 'einv_accounts', 'einv_assignments', 'einv_usage', 'einv_payments',
    'pc_backup_settings', 'pc_backup_places', 'pc_backup_files', 'pc_backup_copies', 'hub_devices', 'hub_metrics',
    'storage_configs', 'backup_settings', 'backup_targets', 'backup_runs', 'offline_moves', 'sync_closed',
    'guest_devices', 'push_subscriptions', 'order_pushes', 'repair_pushes', 'push_campaigns', 'offer_sends'];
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
    -- only where missing: re-creating it on every run would lock all these tables at once (writes would queue behind it)
    if not exists (select 1 from pg_trigger where tgname = 'sync_capture' and tgrelid = format('public.%I', t)::regclass) then
      execute format('create trigger sync_capture after insert or update or delete on public.%I for each row execute function sync_capture()', t);
    end if;
  end loop;
  -- a table moved to the list above later (deduction_starter_rules) stops logging changes; its uid column stays, unused
  for t in select c.relname from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and g.tgname = 'sync_capture' and c.relname = any (local_only) loop
    execute format('drop trigger sync_capture on public.%I', t);
  end loop;
end $$;

-- B3c: a bill belongs to the node that made it (docs/18 §B3c). Only that node changes it — cancel, edit, re-date — so
-- two offline PCs can never change one bill differently. Others may still record money against it (paid total,
-- payment status, return credit in meta). A synced copy being applied (app.sync_origin set) always passes, and so does
-- re-pointing a bill to another customer when two customers are merged.
-- The app maps SYNC_OWNER:<node> to "made on PC S1 — change it there" (lib/errors.ts syncOwnerOf).
create or replace function sync_guard_owner() returns trigger language plpgsql as $$
declare
  me text := coalesce(sync_node(), 'W');
  owner text := coalesce(old.origin_node, 'W');
  free constant text[] := array['paid_total', 'payment_status', 'updated_at', 'meta'];
begin
  if nullif(current_setting('app.sync_origin', true), '') is not null or owner = me or owner = 'L' then return new; end if;
  -- merging two customers (services/duplicates.ts) moves every bill of the merged one, whoever made it — the customer only
  -- taking a bill over from a PC that can't (lost, switched off): only its owner changes (Settings › Conflicts)
  if current_setting('app.takeover', true) = 'on' and (to_jsonb(new) - 'origin_node' - 'updated_at') is not distinct from (to_jsonb(old) - 'origin_node' - 'updated_at') then return new; end if;
  if current_setting('app.merging', true) = 'on' and (to_jsonb(new) - free - 'contact_id') is not distinct from (to_jsonb(old) - free - 'contact_id') then return new; end if;
  if old.type not in ('sale', 'sale_return', 'purchase_return', 'expense') then return new; end if;
  if (to_jsonb(new) - free) is distinct from (to_jsonb(old) - free) then
    raise exception 'SYNC_OWNER:%', owner using errcode = 'P0001';
  end if;
  return new;
end $$;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'sync_guard_owner' and tgrelid = 'public.documents'::regclass) then
    create trigger sync_guard_owner before update on documents for each row execute function sync_guard_owner();
  end if;
end $$;
