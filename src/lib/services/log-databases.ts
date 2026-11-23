import "server-only";
import postgres from "postgres";
import { and, eq, ne, or, lt, sql } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { maskUrl, open, seal } from "@/lib/db/secret-box";
import { LOG_SCHEMA_VERSION, logOwners, logSchemaVersion, migrateLogDatabase } from "@/lib/db/log-migrate";
import { schemaVersion } from "@/lib/db/migrate";
import { tlsFor, type DbCheck } from "./tenants";

/**
 * Log databases (docs/29 §5): test an address, set one up for a business (or 0 = the platform), and bring them up to
 * date after a deploy. The Super admin screens (L4) call these; the address is stored sealed, like a main database's.
 */
const connect = (url: string) => postgres(url, { prepare: false, max: 1, connect_timeout: 15, idle_timeout: 5, onnotice: () => {}, ssl: tlsFor(url) });
const errorText = (e: unknown, url: string) => (e instanceof Error ? e.message.replace(url, maskUrl(url)) : String(e));

/** PostgreSQL ≥ 15, may create tables, and empty — or already this owner's log database. Never a main database. */
export async function checkLogDatabase(url: string, owner: number): Promise<DbCheck> {
  let host = "";
  try { host = new URL(url).host; } catch { return { ok: false, error: "That isn't a PostgreSQL address (postgres://user:password@host:5432/database)" }; }
  const db = connect(url);
  try {
    const [v] = await db<{ num: number; version: string }[]>`select current_setting('server_version_num')::int as num, current_setting('server_version') as version`;
    if (!v || v.num < 150000) return { ok: false, error: `PostgreSQL 15 or newer is needed — this server is ${v?.version ?? "unknown"}` };
    const [p] = await db<{ db: boolean; sch: boolean }[]>`select has_database_privilege(current_user, current_database(), 'CREATE') as db, has_schema_privilege(current_user, 'public', 'CREATE') as sch`;
    if (!p?.db || !p?.sch) return { ok: false, error: "This login can't create tables in the database (it needs CREATE on the database and on schema public)" };
    if ((await schemaVersion(db)) > 0) return { ok: false, error: "This is a main database (it holds bills and stock). A log database must be a separate, empty one." };
    const [tables] = await db<{ n: number }[]>`select count(*)::int as n from information_schema.tables where table_schema = 'public'`;
    if (!tables?.n) return { ok: true, version: v.version, fresh: true, host };
    if (!(await logSchemaVersion(db))) return { ok: false, error: "This database already has other tables. Use an empty database — nothing in it will be overwritten." };
    const owners = await logOwners(db);
    if (owners.some((o) => o !== owner)) return { ok: false, error: owner === 0 ? "This is a business's log database, not the platform's" : "This database already holds another log" };
    return { ok: true, version: v.version, fresh: false, host };
  } catch (e) {
    return { ok: false, error: `Could not connect: ${errorText(e, url)}` };
  } finally {
    await db.end({ timeout: 2 }).catch(() => {});
  }
}

export async function markLogDatabase(owner: number, status: string, version: number | null, error: string | null) {
  const db = await getControlDb();
  await db.update(s.logDatabases).set({
    status, ...(version != null ? { schemaVersion: version } : {}), lastError: error, lastErrorAt: error ? new Date() : null, updatedAt: new Date(),
  }).where(eq(s.logDatabases.businessId, owner));
}

/**
 * Use `url` as `owner`'s log database: check it, record it (sealed), create its tables, then mark it ready — from
 * then on new log lines go there. Lines already in the main database stay there (copying them is L4).
 */
export async function setupLogDatabase(owner: number, url: string): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
  const check = await checkLogDatabase(url, owner);
  if (!check.ok) return check;
  const control = await getControlDb();
  const values = { urlSealed: await seal(url), host: check.host, status: "provisioning", schemaVersion: 0, lastError: null, lastErrorAt: null, updatedAt: new Date() };
  await control.insert(s.logDatabases).values({ businessId: owner, ...values }).onConflictDoUpdate({ target: s.logDatabases.businessId, set: values });
  const db = connect(url);
  try {
    const { version } = await migrateLogDatabase(db, owner);
    await markLogDatabase(owner, "ready", version, null);
    return { ok: true, version };
  } catch (e) {
    const error = errorText(e, url);
    await markLogDatabase(owner, "failed", null, error);
    return { ok: false, error };
  } finally {
    await db.end({ timeout: 2 }).catch(() => {});
  }
}

/** Log databases behind this build, or marked failed / needs attention (stopped ones are left alone). */
export async function logDatabasesToMigrate() {
  const db = await getControlDb();
  return db.select({ businessId: s.logDatabases.businessId, version: s.logDatabases.schemaVersion, status: s.logDatabases.status })
    .from(s.logDatabases)
    .where(and(ne(s.logDatabases.status, "stopped"), or(lt(s.logDatabases.schemaVersion, LOG_SCHEMA_VERSION), ne(s.logDatabases.status, "ready"))));
}

/** Bring one log database up to date (after a deploy, or Super admin › Update). A failure marks it "needs attention". */
export async function migrateLogDb(owner: number): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row) return { ok: false, error: "No log database" };
  let url: string;
  try { url = await open(row.urlSealed); } catch { return { ok: false, error: "Can't open the stored address — DB_CRED_KEY must be the key it was saved with" }; }
  const db = connect(url);
  try {
    const { version } = await migrateLogDatabase(db, owner);
    await markLogDatabase(owner, "ready", version, null);
    return { ok: true, version };
  } catch (e) {
    const error = errorText(e, url);
    await markLogDatabase(owner, "needs_attention", null, error);
    return { ok: false, error };
  } finally {
    await db.end({ timeout: 2 }).catch(() => {});
  }
}

/** For the Super admin lists: how many log lines wait in a main database's outbox, by owner. */
export async function waitingLogLines(db: Awaited<ReturnType<typeof getControlDb>>) {
  return db.select({ owner: s.logOutbox.targetBusinessId, n: sql<number>`count(*)::int` }).from(s.logOutbox).groupBy(s.logOutbox.targetBusinessId);
}
