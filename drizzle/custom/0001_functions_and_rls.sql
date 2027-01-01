-- Applied after drizzle migrations (pnpm db:migrate runs drizzle-kit, then this file via scripts/seed.ts or psql).
-- docs/12 §2 — job claiming (Laravel "reserve")
create or replace function claim_jobs(p_class text, p_worker text, p_limit int default 5, p_lock_seconds int default 300)
returns setof jobs language sql as $$
  with picked as (
    select id from jobs
    where status = 'queued' and class = p_class and run_after <= now()
      -- a business moving / moved to its shop PC (docs/40): nothing of it runs here, not even what only sends
      and not exists (select 1 from sync_closed c where c.business_id = jobs.business_id)
    order by priority, run_after
    for update skip locked
    limit p_limit
  )
  update jobs j set status = 'running', locked_at = now(), locked_by = p_worker,
                    attempts = attempts + 1, started_at = coalesce(started_at, now())
  from picked where j.id = picked.id
  returning j.*;
$$;

create or replace function release_stuck_jobs() returns void language sql as $$
  update jobs set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
                  locked_at = null, locked_by = null, last_error = coalesce(last_error, 'lock expired')
  where status = 'running' and locked_at < now() - interval '10 minutes';
$$;

-- docs/10 §3 — RLS for non-Worker clients (KDS tablets, print agent, mobile). The Worker uses the service role.
create or replace function current_business_id() returns bigint language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claims', true)::jsonb -> 'app_metadata' ->> 'business_id', ''), '')::bigint
$$;

do $$
declare t text;
begin
  foreach t in array array['businesses','locations','users','roles','number_sequences','custom_field_definitions','audit_logs','jobs'] loop
    execute format('alter table %I enable row level security', t);
    -- Closed tables (who may do what, numbering, the audit trail): RLS on and NO policy, so they are never readable
    -- through the Data API — not even for a moment while the seed runs. See 0003_lockdown.sql §4.
    if t in ('users', 'roles', 'number_sequences', 'audit_logs') then continue; end if;
    execute format('drop policy if exists tenant_isolation on %I', t);
    if t = 'businesses' then
      if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'create policy tenant_isolation on businesses for select to authenticated using (id = current_business_id())'; end if;
    else
      if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('create policy tenant_isolation on %I for select to authenticated using (business_id = current_business_id())', t); end if;
    end if;
  end loop;
end $$;

-- Realtime publication for the jobs table (progress bars) — docs/12
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin execute 'alter publication supabase_realtime add table jobs'; exception when duplicate_object then null; end;
  end if;
end $$;

-- Phase 1 tenant tables → RLS (idempotent; re-run via pnpm db:seed)
do $$
declare t text;
begin
  foreach t in array array['tax_components','tax_categories','tax_rules','units','brands','brand_models','categories','price_groups','customer_groups',
                           'payment_methods','account_types','payment_accounts','expense_categories','warranties','contacts','attribute_sets','products','variations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('create policy tenant_isolation on %I for select to authenticated using (business_id = current_business_id())', t); end if;
  end loop;
end $$;
-- search helpers
-- (a business's own PostgreSQL may not allow extensions: search still works, only without these indexes — docs/20)
do $$ begin
  create extension if not exists pg_trgm;
  create index if not exists products_name_trgm_idx on products using gin (name gin_trgm_ops);
  create index if not exists contacts_name_trgm_idx on contacts using gin (display_name gin_trgm_ops);
exception when insufficient_privilege or undefined_file or feature_not_supported then
  raise notice 'pg_trgm not available — search indexes skipped';
end $$;
