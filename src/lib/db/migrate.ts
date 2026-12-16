import type { Sql } from "postgres";
import { CUSTOM_SQL, MIGRATIONS } from "./migrations.generated";
import { ensureWebNode } from "../sync/node";

/**
 * Bring one database to the current schema from the migrations embedded in the build (migrations.generated.ts) — a
 * business's own database (docs/20) is migrated by the app itself, on Cloudflare too. Same bookkeeping as drizzle-kit's
 * migrator (drizzle.__drizzle_migrations: sha256 hash + the journal's timestamp), so either can run on a database.
 * Then the custom SQL (functions, stock ledger guards, RLS where Supabase's roles exist), which is idempotent.
 */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * A fingerprint of the custom SQL. It can change without a new numbered migration (a table added to the sync rules'
 * local list, a function rewritten), so a business's own database is brought up to date when either changes
 * (services/tenants.ts tenantsToMigrate) — not only when the migration count grows.
 */
export const CUSTOM_SQL_HASH = (() => {
  let h = 0x811c9dc5;
  for (const c of CUSTOM_SQL) for (const ch of `${c.name}\n${c.sql}\n`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${CUSTOM_SQL.length}:${h.toString(16)}`;
})();

export async function migrateDatabase(sql: Sql): Promise<{ applied: number; version: number }> {
  let applied = 0;
  await sql.begin(async (tx) => {
    await tx.unsafe(`select set_config('app.sync_apply', 'on', true)`); // a business closed here (docs/40) never stops an upgrade
    await tx.unsafe(`create schema if not exists "drizzle"`);
    await tx.unsafe(`create table if not exists "drizzle"."__drizzle_migrations" (id serial primary key, hash text not null, created_at bigint)`);
    const [last] = await tx.unsafe<{ created_at: string }[]>(`select created_at from "drizzle"."__drizzle_migrations" order by created_at desc limit 1`);
    const after = last ? Number(last.created_at) : -1;
    for (const m of MIGRATIONS) {
      if (m.when <= after) continue;
      for (const st of m.statements) await tx.unsafe(st);
      await tx.unsafe(`insert into "drizzle"."__drizzle_migrations" (hash, created_at) values ($1, $2)`, [m.hash, m.when]);
      applied++;
    }
  });
  for (const c of CUSTOM_SQL) await sql.unsafe(c.sql);
  await ensureWebNode(sql); // a database the website runs is sync node "W" (docs/18 §B3a)
  return { applied, version: await schemaVersion(sql) };
}

/** How many migrations this database has (0 = never migrated) — compared with SCHEMA_VERSION before a business opens. */
export async function schemaVersion(sql: Sql): Promise<number> {
  const [t] = await sql<{ ok: boolean }[]>`select to_regclass('drizzle.__drizzle_migrations') is not null as ok`;
  if (!t?.ok) return 0;
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from "drizzle"."__drizzle_migrations"`;
  return n?.n ?? 0;
}
