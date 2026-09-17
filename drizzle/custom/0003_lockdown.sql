-- Applied after 0001/0002 by `pnpm db:seed` (idempotent). docs/10 §3.4 + docs/13 D2.
-- The Worker talks to Postgres as the table owner / service role and is not affected by any of this. Everything else
-- (the public anon key that ships to browsers, a staff member's own JWT) reaches the database through Supabase's Data
-- API, so for those roles the rule is: no table without RLS, and no writes at all — every write goes through the
-- Worker's services (permissions, stock ledger, audit log).

-- 1. RLS on EVERY table in public. A table without a policy is closed to anon/authenticated; tables that have the
--    tenant_isolation policy (0001/0002) stay readable, select-only, inside the caller's own business.
do $$
declare r record;
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity loop
    execute format('alter table public.%I enable row level security', r.relname);
  end loop;
end $$;

-- 2. No writes from the Data API roles, no access at all for anon; also for tables created later.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon';
    execute 'revoke all on all sequences in schema public from anon';
    execute 'alter default privileges in schema public revoke all on tables from anon';
    execute 'alter default privileges in schema public revoke all on sequences from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated';
    execute 'revoke usage, update on all sequences in schema public from authenticated';
    execute 'alter default privileges in schema public revoke insert, update, delete, truncate, references, trigger on tables from authenticated';
  end if;
end $$;

-- 3. Functions. Postgres grants EXECUTE to PUBLIC by default, so revoking from `anon` / `authenticated` alone changes
--    nothing — the grant has to come off PUBLIC. Our own functions only: extension functions that live in public
--    (pg_trgm) belong to a Supabase system role and can't be touched (a blanket "on all functions" prints one warning
--    per function on every seed). The Worker connects as the owner and is unaffected; the job runner uses service_role;
--    RLS policies call current_business_id() as `authenticated`. Runs on every seed, so new functions are covered too
--    (per-schema default privileges cannot remove the PUBLIC default).
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind in ('f', 'p')
             and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e') loop
    execute format('revoke execute on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke execute on function %s from authenticated', f.sig);
      if f.proname = 'current_business_id' then execute format('grant execute on function %s to authenticated', f.sig); end if;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;

-- 4. Secrets and access-control tables are never readable through the Data API, even inside the business
--    (kitchen_stations carries the display PIN, print_agents the key hash; users/roles decide who may do what).
do $$
declare t text;
begin
  foreach t in array array['users','roles','number_sequences','audit_logs','payments'] loop
    -- 0001 / 0002 no longer create these; this only cleans up a database seeded by an older version (no notice otherwise).
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'tenant_isolation') then
      execute format('drop policy tenant_isolation on %I', t);
    end if;
  end loop;
end $$;
