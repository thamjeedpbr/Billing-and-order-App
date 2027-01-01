import "server-only";
import postgres from "postgres";
import { and, eq, ne, or, lt, sql } from "drizzle-orm";
import { dbAt, getControlDb, getDb, type Db } from "@/lib/db/client";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import { insertLogLines, logTargetById, moveWaitingLogs } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { maskUrl, open, seal } from "@/lib/db/secret-box";
import { LOG_SCHEMA_VERSION, logOwners, logSchemaVersion, migrateLogDatabase } from "@/lib/db/log-migrate";
import { schemaVersion } from "@/lib/db/migrate";
import { directAddressError, migrateTenant, tenantsToMigrate, tlsFor, type DbCheck } from "./tenants";

/**
 * Log databases (docs/29 §5): test an address, set one up for a business (or 0 = the platform), and bring them up to
 * date after a deploy. The Super admin screens (L4) call these; the address is stored sealed, like a main database's.
 */
export const connect = (url: string) => postgres(url, { prepare: false, max: 1, connect_timeout: 15, idle_timeout: 5, onnotice: () => {}, ssl: tlsFor(url) });
export const errorText = (e: unknown, url: string) => (e instanceof Error ? e.message.replace(url, maskUrl(url)) : String(e));

/** PostgreSQL ≥ 15, may create tables, and empty — or already this owner's log database. Never a main database. */
export async function checkLogDatabase(url: string, owner: number): Promise<DbCheck> {
  let host = "";
  try { host = new URL(url).host; } catch { return { ok: false, error: "That isn't a PostgreSQL address (postgres://user:password@host:5432/database)" }; }
  const direct = directAddressError(url);
  if (direct) return { ok: false, error: direct };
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
  // a new, empty database in place of one that holds the log: remember the old one, so its lines can be copied across
  const [prev] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  type CopyFrom = Pick<typeof s.logDatabases.$inferInsert, "copyFromSealed" | "copyFromHost" | "copyCursor" | "copyCopied">;
  let copyFrom: CopyFrom = { copyFromSealed: null, copyFromHost: null, copyCursor: null, copyCopied: 0 };
  if (prev?.copyFromSealed && check.fresh && (await open(prev.urlSealed).catch(() => null)) !== url) {
    return { ok: false, error: "Lines from the log database before this one are still being copied — finish that (Copy the rest) or leave them there first" };
  }
  if (prev && check.fresh && prev.schemaVersion > 0) {
    const old = await open(prev.urlSealed).catch(() => null);
    if (old && old !== url) copyFrom = { copyFromSealed: prev.urlSealed, copyFromHost: prev.host, copyCursor: null, copyCopied: 0 };
  } else if (prev?.copyFromSealed && !check.fresh) {
    // the same log at a new address (moved, new password): an unfinished copy carries on where it was
    copyFrom = { copyFromSealed: prev.copyFromSealed, copyFromHost: prev.copyFromHost, copyCursor: prev.copyCursor, copyCopied: prev.copyCopied };
  }
  const values = { urlSealed: await seal(url), host: check.host, status: "provisioning", schemaVersion: 0, lastError: null, lastErrorAt: null, full: false, sizeBytes: null, lastWriteAt: null, ...copyFrom, updatedAt: new Date() };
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

/**
 * A log database's lines as a gzipped CSV (Super admin › Export log; later the export before a month is trimmed,
 * docs/29 §5a). Only the log database: lines kept in the main database are in the business's main backup.
 * `from` / `to` (`to` exclusive) limit it to a span — one month, for a trim.
 */
export async function exportLogStream(owner: number, span: { from?: Date; to?: Date } = {}): Promise<ReadableStream<Uint8Array>> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row) throw new Error(owner === 0 ? "There is no platform log database" : "This business has no log database — its log is in its main backup");
  const url = await open(row.urlSealed);
  const db = connect(url);
  // COPY takes no parameters: the times are Dates turned into ISO strings, so they are safe to inline
  const cond = [
    span.from ? `created_at >= '${span.from.toISOString()}'::timestamptz` : null,
    span.to ? `created_at < '${span.to.toISOString()}'::timestamptz` : null,
  ].filter(Boolean);
  const where = cond.length ? `where ${cond.join(" and ")}` : "";
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      try {
        const out = await db.unsafe(`copy (select id, business_id, user_id, entity, entity_id, action, changes, ip, created_at from audit_logs ${where} order by created_at, id) to stdout with (format csv, header true)`).readable();
        for await (const chunk of out) ctrl.enqueue(typeof chunk === "string" ? enc.encode(chunk) : new Uint8Array(chunk));
        ctrl.close();
      } catch (e) { ctrl.error(new Error(errorText(e, url))); }
      finally { await db.end({ timeout: 5 }).catch(() => {}); }
    },
  });
  return body.pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
}

// ── Super admin screens (L4, docs/29 §5) ─────────────────────────────────────────────────────────────────────────

/**
 * Which lines of a main database's audit_logs are the platform's (owner 0) — the control database also holds the
 * day-to-day lines of businesses kept there. A super admin's, a platform thing (plans, keys, databases…), or any
 * line about a business that has its own database (only platform lines of those are in the control database).
 */
const PLATFORM_ENTITIES = sql`('subscription', 'tenant_database', 'log_database', 'activation_key', 'device', 'plan', 'ai_connection', 'oauth_client', 'platform_settings', 'app_update', 'licence_activation', 'database_limits')`;
const platformLine = sql`(a.business_id = 0 or a.entity in ${PLATFORM_ENTITIES}
  or exists (select 1 from users u where u.id = a.user_id and u.is_super_admin)
  or exists (select 1 from tenant_databases t where t.business_id = a.business_id))`;

/** The lines of `owner` still in `main`'s audit_logs, as a where clause over `audit_logs a`. */
export function mainLinesOf(owner: number, mainIsControl: boolean) {
  if (owner === 0) return platformLine;
  return mainIsControl ? sql`(a.business_id = ${owner} and not ${platformLine})` : sql`(a.business_id = ${owner})`;
}

/** Run `fn` with the main database that holds `owner`'s older lines: the control database for 0, else the business's. */
export async function withMainOf<T>(owner: number, fn: (db: Db, isControl: boolean) => Promise<T>): Promise<T> {
  if (owner === 0) return fn(await getControlDb(), true);
  return withBusiness(owner, async () => {
    const t = await tenantById(owner);
    if (t?.kind === "offline") throw new Error("This business works offline only — its log stays on its PC");
    return fn(await getDb(), !t);
  });
}

export type LogDatabaseState = {
  owner: number;
  row: { host: string | null; status: string; schemaVersion: number; lastError: string | null; lastErrorAt: Date | null; limitMb: number | null; keepDays: number; exportBeforeTrim: boolean; full: boolean; sizeCheckedAt: Date | null; createdAt: Date; updatedAt: Date | null } | null;
  /** this build's log schema — a lower version needs Update */
  current: number;
  /** null when the log database couldn't be read */
  log: { lines: number; sizeBytes: number; oldest: string | null; newest: string | null; months: number } | null;
  unreachable: string | null;
  /** a change of address still copying the previous log database's lines */
  oldCopy: OldLogCopy | null;
  /** lines waiting in the main database for the log database */
  waiting: number;
  /** older lines still in the main database (before the log database, or while it was stopped) */
  inMain: number;
  mainError: string | null;
};

/** Everything the Log database box shows. Never throws: what couldn't be read comes back as a reason. */
export async function logDatabaseState(owner: number): Promise<LogDatabaseState> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  const state: LogDatabaseState = {
    owner, current: LOG_SCHEMA_VERSION, log: null, unreachable: null, oldCopy: null, waiting: 0, inMain: 0, mainError: null,
    row: row ? { host: row.host, status: row.status, schemaVersion: row.schemaVersion, lastError: row.lastError, lastErrorAt: row.lastErrorAt, limitMb: row.limitMb, keepDays: row.keepDays, exportBeforeTrim: row.exportBeforeTrim, full: row.full, sizeCheckedAt: row.sizeCheckedAt, createdAt: row.createdAt, updatedAt: row.updatedAt } : null,
  };
  if (row && row.schemaVersion > 0) {
    let url = "";
    try {
      url = await open(row.urlSealed);
      const db = connect(url);
      try {
        const [r] = await db<{ lines: number; size: string; oldest: Date | null; newest: Date | null; months: number }[]>`select
          (select count(*)::int from audit_logs) as lines, pg_database_size(current_database())::text as size,
          (select min(created_at) from audit_logs) as oldest, (select max(created_at) from audit_logs) as newest,
          (select count(*)::int from pg_inherits where inhparent = 'audit_logs'::regclass) as months`;
        state.log = { lines: r!.lines, sizeBytes: Number(r!.size), oldest: r!.oldest ? new Date(r!.oldest).toISOString() : null, newest: r!.newest ? new Date(r!.newest).toISOString() : null, months: r!.months };
      } finally { await db.end({ timeout: 2 }).catch(() => {}); }
    } catch (e) { state.unreachable = url ? errorText(e, url) : "Can't open the stored address — DB_CRED_KEY must be the key it was saved with"; }
  }
  try {
    await withMainOf(owner, async (main, isControl) => {
      const [r] = await main.execute<{ waiting: number; in_main: number }>(sql`select
        (select count(*)::int from log_outbox where target_business_id = ${owner}) as waiting,
        (select count(*)::int from audit_logs a where ${mainLinesOf(owner, isControl)}) as in_main`);
      state.waiting = r?.waiting ?? 0; state.inMain = r?.in_main ?? 0;
    });
  } catch (e) { state.mainError = e instanceof Error ? e.message : String(e); }
  if (row?.copyFromSealed) state.oldCopy = await oldLogCopyState(owner).catch(() => null);
  return state;
}

/**
 * Copy `owner`'s older lines from the main database into its log database, then remove from the main database only
 * the lines the log database now holds — in batches, so it is safe to stop and run again (each line gets a fixed
 * `ref` from its main id, and the log database ignores a ref it already has). Returns how many moved and how many
 * are left (a large log takes a few runs).
 */
export async function copyMainLogToLogDb(owner: number, { batch = 1000, maxBatches = 20 } = {}): Promise<{ moved: number; left: number }> {
  const t = await logTargetById(owner);
  if (!t || t.status !== "ready" || t.schemaVersion < LOG_SCHEMA_VERSION || !t.url) throw new Error("The log database must be ready first (set up, and up to date)");
  const logDb = dbAt(t.url);
  return withMainOf(owner, async (main, isControl) => {
    const where = mainLinesOf(owner, isControl);
    let moved = 0;
    for (let i = 0; i < maxBatches; i++) {
      const rows = [...await main.execute<{ id: string; business_id: string; user_id: string | null; entity: string; entity_id: string; action: string; changes: unknown; ip: string | null; created_at: Date | string; ref: string }>(sql`
        select a.id::text, a.business_id::text, a.user_id::text, a.entity, a.entity_id::text, a.action, a.changes, a.ip, a.created_at::text as created_at,
          md5('main:' || a.business_id || ':' || a.id)::uuid::text as ref
        from audit_logs a where ${where} order by a.id limit ${batch}`)];
      if (!rows.length) break;
      await insertLogLines(logDb, rows.map((r) => ({
        businessId: Number(r.business_id), userId: r.user_id == null ? null : Number(r.user_id), entity: r.entity, entityId: Number(r.entity_id),
        action: r.action, changes: r.changes as never, ip: r.ip, createdAt: new Date(r.created_at), at: String(r.created_at), ref: r.ref,
      })));
      // remove only what the log database now has
      const refs = rows.map((r) => r.ref);
      const have = new Set((await logDb.execute<{ ref: string }>(sql`select ref::text from audit_logs where ref in (${sql.join(refs.map((r) => sql`${r}::uuid`), sql`, `)})`)).map((r) => r.ref));
      const done = rows.filter((r) => have.has(r.ref)).map((r) => Number(r.id));
      if (done.length) await main.execute(sql`delete from audit_logs where id in (${sql.join(done.map((i) => sql`${i}`), sql`, `)})`);
      moved += done.length;
      if (done.length < rows.length) throw new Error(`${rows.length - done.length} line(s) didn't reach the log database — nothing of them was removed`);
      if (rows.length < batch) break;
    }
    const [l] = await main.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs a where ${where}`);
    return { moved, left: l?.n ?? 0 };
  });
}

/** A log line read for copying; `created_at` as Postgres text, so its microseconds survive (a Date keeps milliseconds). */
type LogDbLine = { id: string; business_id: string; user_id: string | null; entity: string; entity_id: string; action: string; changes: unknown; ip: string | null; created_at: string; ref: string | null };
const toLine = (r: LogDbLine, ref?: string) => ({
  businessId: Number(r.business_id), userId: r.user_id == null ? null : Number(r.user_id), entity: r.entity, entityId: Number(r.entity_id),
  action: r.action, changes: r.changes as never, ip: r.ip, createdAt: new Date(r.created_at), at: r.created_at, ref: ref ?? r.ref ?? undefined,
});

export type OldLogCopy = { host: string | null; copied: number; left: number | null; unreachable: string | null };

/** The copy from the previous log database after a change of address (§5): how far it got. Null = nothing to copy. */
export async function oldLogCopyState(owner: number): Promise<OldLogCopy | null> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row?.copyFromSealed) return null;
  const out: OldLogCopy = { host: row.copyFromHost, copied: row.copyCopied, left: null, unreachable: null };
  let url = "";
  try {
    url = await open(row.copyFromSealed);
    const db = connect(url);
    try {
      const c = row.copyCursor;
      const [r] = c
        ? await db<{ n: number }[]>`select count(*)::int as n from audit_logs where (created_at, id) > (${c.at}::text::timestamptz, ${c.id})`
        : await db<{ n: number }[]>`select count(*)::int as n from audit_logs`;
      out.left = r?.n ?? 0;
    } finally { await db.end({ timeout: 2 }).catch(() => {}); }
  } catch (e) { out.unreachable = url ? errorText(e, url) : "Can't open the old address — DB_CRED_KEY must be the key it was saved with"; }
  return out;
}

/**
 * After a change of address to a new, empty database: copy the previous log database's lines into the current one,
 * oldest first, in batches. Each batch is checked to be in the new database before the place it reached is saved, so
 * it is safe to stop and run again (a line keeps its ref, or gets a fixed one from its id, and is never in twice).
 * The previous database is only read, never changed. Once everything is across the copy is forgotten.
 */
export async function copyOldLogDatabase(owner: number, { batch = 1000, maxBatches = 20 } = {}): Promise<{ copied: number; left: number; done: boolean }> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row?.copyFromSealed) return { copied: 0, left: 0, done: true };
  const t = await logTargetById(owner);
  if (!t || t.status !== "ready" || t.schemaVersion < LOG_SCHEMA_VERSION || !t.url) throw new Error("The new log database must be ready first (set up, and up to date)");
  const oldUrl = await open(row.copyFromSealed);
  const logDb = dbAt(t.url);
  const old = connect(oldUrl);
  let cursor = row.copyCursor ?? null;
  // a line written straight into the old database has no ref: it gets a fixed one from its id, so a second run doesn't double it
  const oldRef = old.unsafe(`coalesce(ref, md5('log:${owner}:' || id || ':' || (extract(epoch from created_at) * 1000000)::bigint)::uuid)::text as ref`);
  let copied = 0;
  try {
    for (let i = 0; i < maxBatches; i++) {
      const rows = cursor
        ? await old<LogDbLine[]>`select id::text, business_id::text, user_id::text, entity, entity_id::text, action, changes, ip, created_at::text as created_at, ${oldRef}
            from audit_logs where (created_at, id) > (${cursor.at}::text::timestamptz, ${cursor.id}) order by created_at, id limit ${batch}`
        : await old<LogDbLine[]>`select id::text, business_id::text, user_id::text, entity, entity_id::text, action, changes, ip, created_at::text as created_at, ${oldRef}
            from audit_logs order by created_at, id limit ${batch}`;
      if (!rows.length) break;
      const lines = rows.map((r) => toLine(r));
      await insertLogLines(logDb, lines);
      const refs = lines.map((l) => l.ref!);
      const have = new Set((await logDb.execute<{ ref: string }>(sql`select ref::text from audit_logs where ref in (${sql.join(refs.map((r) => sql`${r}::uuid`), sql`, `)})`)).map((r) => r.ref));
      const missing = refs.filter((r) => !have.has(r)).length;
      if (missing) throw new Error(`${missing} line(s) didn't reach the new log database — run it again`);
      const last = rows[rows.length - 1]!;
      cursor = { at: last.created_at, id: Number(last.id) };
      copied += rows.length;
      await control.update(s.logDatabases).set({ copyCursor: cursor, copyCopied: sql`${s.logDatabases.copyCopied} + ${rows.length}`, updatedAt: new Date() }).where(eq(s.logDatabases.businessId, owner));
      if (rows.length < batch) break;
    }
    const [l] = cursor
      ? await old<{ n: number }[]>`select count(*)::int as n from audit_logs where (created_at, id) > (${cursor.at}::text::timestamptz, ${cursor.id})`
      : await old<{ n: number }[]>`select count(*)::int as n from audit_logs`;
    const left = l?.n ?? 0;
    if (!left) await control.update(s.logDatabases).set({ copyFromSealed: null, copyFromHost: null, copyCursor: null, updatedAt: new Date() }).where(eq(s.logDatabases.businessId, owner));
    return { copied, left, done: !left };
  } catch (e) {
    throw new Error(errorText(e, oldUrl));
  } finally {
    await old.end({ timeout: 2 }).catch(() => {});
  }
}

/** Leave the previous log database's lines where they are (they are no longer shown here). */
export async function skipOldLogCopy(owner: number) {
  const control = await getControlDb();
  await control.update(s.logDatabases).set({ copyFromSealed: null, copyFromHost: null, copyCursor: null, updatedAt: new Date() }).where(eq(s.logDatabases.businessId, owner));
}

/**
 * After Stop (§5): move the lines in the log database back into the main database, oldest first, in batches — each
 * batch is written to the main database (a line already there is skipped), checked, and only then deleted from the
 * log database. Safe to stop and run again. Afterwards the log database is empty and can be removed.
 */
export async function moveLogBackToMain(owner: number, { batch = 1000, maxBatches = 20 } = {}): Promise<{ moved: number; left: number }> {
  const t = await logTargetById(owner);
  if (!t) throw new Error("There is no log database");
  if (t.status !== "stopped") throw new Error("Stop using the log database first — lines are moved back only while new ones go to the main database");
  if (!t.url) throw new Error("Can't open the stored address — DB_CRED_KEY must be the key it was saved with");
  const logDb = dbAt(t.url);
  return withMainOf(owner, async (main) => {
    let moved = 0;
    for (let i = 0; i < maxBatches; i++) {
      const rows = [...await logDb.execute<LogDbLine>(sql`select id::text, business_id::text, user_id::text, entity, entity_id::text, action, changes, ip, created_at::text as created_at, ref::text
        from audit_logs order by created_at, id limit ${batch}`)];
      if (!rows.length) break;
      const json = JSON.stringify(rows.map((r) => ({ business_id: Number(r.business_id), user_id: r.user_id == null ? null : Number(r.user_id), entity: r.entity, entity_id: Number(r.entity_id), action: r.action, changes: r.changes ?? null, ip: r.ip, created_at: r.created_at })));
      const same = sql`a.business_id = x.business_id and a.created_at = x.created_at and a.entity = x.entity and a.entity_id = x.entity_id and a.action = x.action and a.user_id is not distinct from x.user_id`;
      const rec = sql`jsonb_to_recordset(${json}::jsonb) as x(business_id bigint, user_id bigint, entity text, entity_id bigint, action text, changes jsonb, ip text, created_at timestamptz)`;
      await main.execute(sql`insert into audit_logs (business_id, user_id, entity, entity_id, action, changes, ip, created_at)
        select x.business_id, x.user_id, x.entity, x.entity_id, x.action, x.changes, x.ip, x.created_at from ${rec}
        where not exists (select 1 from audit_logs a where ${same})`);
      const [c] = await main.execute<{ n: number }>(sql`select count(*)::int as n from ${rec} where exists (select 1 from audit_logs a where ${same})`);
      if ((c?.n ?? 0) < rows.length) throw new Error(`${rows.length - (c?.n ?? 0)} line(s) didn't reach the main database — nothing of them was removed`);
      await logDb.execute(sql`delete from audit_logs where id in (${sql.join(rows.map((r) => sql`${Number(r.id)}`), sql`, `)})`);
      moved += rows.length;
      if (rows.length < batch) break;
    }
    const [l] = await logDb.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs`);
    return { moved, left: l?.n ?? 0 };
  });
}

/** Every log database (and main database) behind this build, brought up to date — Databases › Update all behind. */
export async function updateAllBehind(): Promise<{ log: { owner: number; ok: boolean; error?: string }[]; main: { owner: number; ok: boolean; error?: string }[] }> {
  const log: { owner: number; ok: boolean; error?: string }[] = [];
  for (const r of await logDatabasesToMigrate()) {
    if (r.status === "provisioning") continue; // being set up right now
    const m = await migrateLogDb(r.businessId);
    log.push(m.ok ? { owner: r.businessId, ok: true } : { owner: r.businessId, ok: false, error: m.error });
  }
  const main: { owner: number; ok: boolean; error?: string }[] = [];
  for (const r of await tenantsToMigrate()) {
    if (r.status === "provisioning") continue;
    const m = await migrateTenant(r.businessId).catch((e) => ({ ok: false, version: 0, error: e instanceof Error ? e.message : String(e) }));
    main.push(m.ok ? { owner: r.businessId, ok: true } : { owner: r.businessId, ok: false, error: m.error });
  }
  return { log, main };
}

/** Lines waiting in the main database for `owner`'s log database: move them now instead of at the next cron tick. */
export async function moveWaitingNow(owner: number) {
  return withMainOf(owner, (main) => moveWaitingLogs(main, { batch: 500, maxBatches: 20 }));
}

/**
 * Stop using the log database: new lines go to the main database again (as before there was one); lines waiting for
 * it move back to the main database at the next cron tick. What is in the log database stays there and is still read.
 */
export async function stopLogDatabase(owner: number) {
  await markLogDatabase(owner, "stopped", null, null);
}

/**
 * Forget a stopped log database: its lines are no longer read or exported from here (they stay in that database).
 * Export first if they are wanted.
 */
export async function removeLogDatabase(owner: number) {
  const control = await getControlDb();
  const [row] = await control.select({ status: s.logDatabases.status }).from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row) return;
  if (row.status !== "stopped" && row.status !== "failed") throw new Error("Stop the log database first");
  await control.delete(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
}

/** Owners with a log database and its state, for the Databases list. */
export async function logDatabaseRows() {
  const db = await getControlDb();
  return db.select({ owner: s.logDatabases.businessId, host: s.logDatabases.host, status: s.logDatabases.status, schemaVersion: s.logDatabases.schemaVersion, lastError: s.logDatabases.lastError, lastErrorAt: s.logDatabases.lastErrorAt })
    .from(s.logDatabases);
}
