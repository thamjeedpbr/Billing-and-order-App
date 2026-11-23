import type { Sql } from "postgres";

/**
 * A log database's own schema (docs/29 §2): only the system log, `audit_logs`, split by month so the oldest months
 * can be dropped whole when it grows past its limit (§5a: deleting rows doesn't shrink a PostgreSQL database,
 * dropping a partition does). Hand-written and short, so it lives here rather than in drizzle-kit's journal.
 * Bookkeeping: log_schema_migrations (one row per applied version) and log_owner (whose log this is).
 *
 * Columns are those of the main databases' audit_logs (schema/tenant.ts), plus `ref`: the log_outbox row a line came
 * from, so moving waiting lines can be repeated without duplicates.
 */
export const LOG_MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
create table if not exists audit_logs (
  id bigserial not null,
  business_id bigint not null,
  user_id bigint,
  entity text not null,
  entity_id bigint not null,
  action text not null,
  changes jsonb,
  ip text,
  created_at timestamptz not null default now(),
  ref uuid,
  primary key (id, created_at)
) partition by range (created_at);
create index if not exists audit_logs_business_idx on audit_logs (business_id, created_at, id);
create index if not exists audit_logs_created_idx on audit_logs (created_at, id);
create index if not exists audit_logs_entity_recent_idx on audit_logs (business_id, entity, entity_id, action, created_at);
create unique index if not exists audit_logs_ref_uq on audit_logs (ref, created_at);

-- the month partition for a moment, made if missing (a lock keeps two writers from making the same one)
create or replace function ensure_log_partition(p_at timestamptz) returns text language plpgsql as $$
declare
  m timestamp := date_trunc('month', p_at at time zone 'UTC');
  n text := 'audit_logs_' || to_char(m, 'YYYY_MM');
begin
  if to_regclass('public.' || n) is null then
    perform pg_advisory_xact_lock(hashtext('audit_logs_partition'));
    if to_regclass('public.' || n) is null then
      execute format('create table public.%I partition of public.audit_logs for values from (%L) to (%L)',
        n, (m at time zone 'UTC'), ((m + interval '1 month') at time zone 'UTC'));
    end if;
  end if;
  return n;
end $$;

create table if not exists log_owner (business_id bigint primary key);`,
  },
];
export const LOG_SCHEMA_VERSION = LOG_MIGRATIONS.length;

/** Bring a log database up to date, and the partitions for this month and the next two. */
export async function migrateLogDatabase(sql: Sql, businessId: number): Promise<{ applied: number; version: number }> {
  let applied = 0;
  await sql.begin(async (tx) => {
    await tx.unsafe(`create table if not exists log_schema_migrations (version int primary key, applied_at timestamptz not null default now())`);
    await tx.unsafe(`select pg_advisory_xact_lock(hashtext('log_schema_migrations'))`);
    const done = new Set((await tx.unsafe<{ version: number }[]>(`select version from log_schema_migrations`)).map((r) => r.version));
    for (const m of LOG_MIGRATIONS) {
      if (done.has(m.version)) continue;
      await tx.unsafe(m.sql);
      await tx.unsafe(`insert into log_schema_migrations (version) values ($1)`, [m.version]);
      applied++;
    }
    await tx.unsafe(`insert into log_owner (business_id) values ($1) on conflict do nothing`, [businessId]);
  });
  await ensureLogPartitions(sql);
  return { applied, version: await logSchemaVersion(sql) };
}

/** This month's partition and the next two: run by the migration and every cron tick. */
export async function ensureLogPartitions(sql: Sql, months = 3): Promise<void> {
  await sql.unsafe(`select ensure_log_partition(date_trunc('month', now()) + make_interval(months => g)) from generate_series(0, $1::int - 1) g`, [months]);
}

/** Applied log migrations; 0 = not a log database (yet). */
export async function logSchemaVersion(sql: Sql): Promise<number> {
  const [t] = await sql<{ ok: boolean }[]>`select to_regclass('public.log_schema_migrations') is not null as ok`;
  if (!t?.ok) return 0;
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from log_schema_migrations`;
  return n?.n ?? 0;
}

/** Whose log a database holds: the business ids in log_owner (one, normally). Empty for a new database. */
export async function logOwners(sql: Sql): Promise<number[]> {
  const [t] = await sql<{ ok: boolean }[]>`select to_regclass('public.log_owner') is not null as ok`;
  if (!t?.ok) return [];
  return (await sql<{ business_id: string }[]>`select business_id from log_owner order by 1`).map((r) => Number(r.business_id));
}
