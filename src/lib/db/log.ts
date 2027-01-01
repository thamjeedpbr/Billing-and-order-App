import { requestCache } from "@/lib/request-cache";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { dbAt, getControlDb, type Db } from "./client";
import * as s from "./schema";
import { open } from "./secret-box";
import { LOG_SCHEMA_VERSION, ensureLogPartitions } from "./log-migrate";
import { frameOf, type LogRow, type LogTo, type PendingLog } from "./log-frame";

export type { LogRow, LogTo } from "./log-frame";

/**
 * The system log (docs/29). Services call logEvent(tx, row) where they used to insert into audit_logs. The line is
 * written right after the transaction commits ("write straight", §3):
 *   - to the business's log database, when it has one that is ready;
 *   - to log_outbox in the main database, when that log database can't be reached or isn't ready — the cron mover
 *     (moveWaitingLogs) takes it across later;
 *   - to audit_logs in the main database, as before, when there is no log database (or it was stopped).
 * `to: "platform"` (and business id 0) goes to the platform log; "both" to the business's and the platform's.
 * The desktop app has one database and keeps writing in the transaction.
 */
type Executor = Pick<Db, "insert" | "execute">;

export async function logEvent(tx: Executor, row: LogRow | LogRow[], opts: { to?: LogTo } = {}): Promise<void> {
  const rows = (Array.isArray(row) ? row : [row]).map((r) => ({ ...r, createdAt: r.createdAt ?? new Date() }));
  if (!rows.length) return;
  if (process.env.APP_RUNTIME === "desktop") {
    await tx.insert(s.auditLogs).values(rows.map(auditValues));
    return;
  }
  const lines = rows.map((r) => ({ row: r, to: opts.to ?? (r.businessId === 0 ? "platform" : "business") as LogTo }));
  const frame = frameOf(tx as object);
  if (frame) for (const l of lines) frame.push({ ...l, db: frame.db });
  else await flushLogs(lines.map((l) => ({ ...l, db: tx }))); // not inside a transaction: write it now
}

/** A super admin / platform line (plans, subscriptions, devices, database moves …): the platform log (docs/29 §4). */
export const logPlatform = (tx: Executor, row: LogRow | LogRow[]) => logEvent(tx, row, { to: "platform" });

const auditValues = (r: LogRow & { createdAt: Date }) => ({
  businessId: r.businessId, userId: r.userId ?? null, entity: r.entity, entityId: r.entityId, action: r.action,
  changes: (r.changes ?? null) as never, ip: r.ip ?? null, createdAt: r.createdAt,
});

export type LogTarget = { businessId: number; url: string; status: string; schemaVersion: number };

/** A log database by owner (0 = platform); null = none. One lookup per request. */
export const logTargetById = requestCache(async (businessId: number): Promise<LogTarget | null> => {
  const db = await getControlDb();
  // only the columns this needs: a deploy whose migration hasn't run yet still writes its log lines
  const [t] = await db.select({ urlSealed: s.logDatabases.urlSealed, status: s.logDatabases.status, schemaVersion: s.logDatabases.schemaVersion }).from(s.logDatabases).where(eq(s.logDatabases.businessId, businessId));
  if (!t) return null;
  try {
    return { businessId, url: await open(t.urlSealed), status: t.status, schemaVersion: t.schemaVersion };
  } catch (e) {
    console.error(`[log] can't open the log database address of ${businessId}: ${e instanceof Error ? e.message : e} — DB_CRED_KEY must be the key it was saved with`);
    return { businessId, url: "", status: "failed", schemaVersion: 0 };
  }
});

const usable = (t: LogTarget) => t.status === "ready" && t.schemaVersion >= LOG_SCHEMA_VERSION && !!t.url;

/** The log database's client (one per address: per request on Workers, per process elsewhere). */
export async function getLogDb(businessId: number): Promise<Db | null> {
  const t = await logTargetById(businessId);
  return t && usable(t) ? dbAt(t.url) : null;
}

/** `at`: the exact time as Postgres text (microseconds), when copying lines between databases; else createdAt */
type Line = LogRow & { createdAt: Date; ref?: string; at?: string };

/** Write lines into a log database; a month without its partition yet gets one, then the insert runs again. */
export async function insertLogLines(logDb: Db, lines: Line[]): Promise<void> {
  if (!lines.length) return;
  const json = JSON.stringify(lines.map((l) => ({
    business_id: l.businessId, user_id: l.userId ?? null, entity: l.entity, entity_id: l.entityId, action: l.action,
    changes: l.changes ?? null, ip: l.ip ?? null, created_at: l.at ?? l.createdAt.toISOString(), ref: l.ref ?? null,
  })));
  const insert = () => logDb.execute(sql`insert into audit_logs (business_id, user_id, entity, entity_id, action, changes, ip, created_at, ref)
    select business_id, user_id, entity, entity_id, action, changes, ip, created_at, ref
    from jsonb_to_recordset(${json}::jsonb) as x(business_id bigint, user_id bigint, entity text, entity_id bigint, action text, changes jsonb, ip text, created_at timestamptz, ref uuid)
    on conflict (ref, created_at) do nothing`);
  try {
    await insert();
  } catch (e) {
    if (pgCode(e) !== "23514") throw e; // "no partition of relation found for row"
    const months = [...new Set(lines.map((l) => l.createdAt.toISOString().slice(0, 7)))];
    for (const m of months) await logDb.execute(sql`select ensure_log_partition(${`${m}-01T00:00:00Z`}::timestamptz)`);
    await insert();
  }
}

function pgCode(e: unknown): string | undefined {
  for (let x: unknown = e; x && typeof x === "object"; x = (x as { cause?: unknown }).cause) {
    const code = (x as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}
const message = (e: unknown) => (e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e));

/** Remember why a log database couldn't be written (at most once a minute, best effort). */
async function noteLogError(businessId: number, e: unknown) {
  console.error(`[log] log database of ${businessId}: ${message(e)}`);
  try {
    const db = await getControlDb();
    await db.update(s.logDatabases).set({ lastError: message(e).slice(0, 500), lastErrorAt: new Date() })
      .where(and(eq(s.logDatabases.businessId, businessId), or(isNull(s.logDatabases.lastErrorAt), lt(s.logDatabases.lastErrorAt, sql`now() - interval '1 minute'`))));
  } catch { /* the control database is down too: the console line above is all we can do */ }
}

/**
 * Write committed lines out (log-frame.ts calls this after the commit). Never throws: the save itself has already
 * succeeded, so a log problem is reported on the console and in log_databases, not to the person saving.
 */
export async function flushLogs(lines: PendingLog[]): Promise<void> {
  try {
    // where each line goes: a log database (by owner), a main database's outbox (waiting for that owner), or a main
    // database's audit_logs. A line for "both" that ends up twice in the same main audit_logs is written once.
    const toLog = new Map<number, Line[]>();
    const waiting = new Map<Executor, Map<number, Line[]>>();
    const main = new Map<Executor, Set<PendingLog>>();
    const control = await getControlDb();
    const add = <K, V>(m: Map<K, V>, k: K, make: () => V) => { let v = m.get(k); if (!v) { v = make(); m.set(k, v); } return v; };

    for (const p of lines) {
      const owners = p.to === "platform" ? [0] : p.to === "both" && p.row.businessId !== 0 ? [p.row.businessId, 0] : [p.row.businessId];
      for (const owner of owners) {
        const home = (owner === 0 && p.row.businessId !== 0 ? control : p.db) as Executor; // the platform copy of a business line: control
        const t = await logTargetById(owner);
        if (t && usable(t)) add(toLog, owner, () => []).push(p.row);
        else if (t && t.status !== "stopped") add(add(waiting, home, () => new Map()), owner, () => []).push(p.row);
        else add(main, home, () => new Set()).add(p);
      }
    }

    for (const [owner, rows] of toLog) {
      try {
        await insertLogLines((await getLogDb(owner))!, rows);
      } catch (e) {
        await noteLogError(owner, e);
        const home = owner === 0 ? control : (lines.find((p) => p.row.businessId === owner)?.db as Executor | undefined) ?? control;
        add(add(waiting, home, () => new Map()), owner, () => []).push(...rows);
      }
    }
    for (const [db, byOwner] of waiting) {
      for (const [owner, rows] of byOwner) {
        try {
          await db.insert(s.logOutbox).values(rows.map((r) => ({ targetBusinessId: owner, ...auditValues(r) })));
        } catch (e) { console.error(`[log] lost ${rows.length} log line(s) for ${owner}: ${message(e)}`); }
      }
    }
    for (const [db, set] of main) {
      try {
        await db.insert(s.auditLogs).values([...set].map((p) => auditValues(p.row)));
      } catch (e) { console.error(`[log] lost ${set.size} log line(s): ${message(e)}`); }
    }
  } catch (e) {
    console.error(`[log] lost ${lines.length} log line(s): ${message(e)}`);
  }
}

/**
 * The cron mover (docs/29 §3): lines waiting in this main database's log_outbox go to their log database, in batches.
 * Safe to repeat (each line keeps its `ref`). Lines whose log database was removed or stopped go back into this
 * database's audit_logs. Returns how many lines moved, and how many are still waiting.
 */
export async function moveWaitingLogs(db: Db, { batch = 500, maxBatches = 20 } = {}): Promise<{ moved: number; waiting: number }> {
  let moved = 0;
  const owners = (await db.selectDistinct({ t: s.logOutbox.targetBusinessId }).from(s.logOutbox)).map((r) => r.t);
  for (const owner of owners) {
    const t = await logTargetById(owner);
    if (t && !usable(t) && t.status !== "stopped") continue; // still being set up / updated: leave them
    const logDb = t && usable(t) ? dbAt(t.url) : null;
    for (let i = 0; i < maxBatches; i++) {
      const rows = await db.select().from(s.logOutbox).where(eq(s.logOutbox.targetBusinessId, owner)).orderBy(s.logOutbox.id).limit(batch);
      if (!rows.length) break;
      const lines: Line[] = rows.map((r) => ({ businessId: r.businessId, userId: r.userId, entity: r.entity, entityId: r.entityId, action: r.action, changes: r.changes, ip: r.ip, createdAt: r.createdAt, ref: r.ref }));
      try {
        if (logDb) await insertLogLines(logDb, lines);
        else await db.insert(s.auditLogs).values(lines.map(auditValues));
      } catch (e) {
        await noteLogError(owner, e);
        await db.update(s.logOutbox).set({ attempts: sql`${s.logOutbox.attempts} + 1`, lastError: message(e).slice(0, 500) }).where(inArray(s.logOutbox.id, rows.map((r) => r.id)));
        break;
      }
      await db.delete(s.logOutbox).where(inArray(s.logOutbox.id, rows.map((r) => r.id)));
      moved += rows.length;
      if (rows.length < batch) break;
    }
  }
  const [w] = await db.select({ n: sql<number>`count(*)::int` }).from(s.logOutbox);
  return { moved, waiting: w?.n ?? 0 };
}

/** Every cron tick: the coming months' partitions in each ready log database. Returns the owners that failed. */
export async function prepareLogDatabases(): Promise<Record<number, string>> {
  const control = await getControlDb();
  const failed: Record<number, string> = {};
  const rows = await control.select({ businessId: s.logDatabases.businessId }).from(s.logDatabases).where(eq(s.logDatabases.status, "ready"));
  for (const { businessId } of rows) {
    try {
      const logDb = await getLogDb(businessId);
      if (!logDb) continue;
      await ensureLogPartitions(logDb.$client);
      // the newest line, for Super admin › Databases "Last write"
      const [w] = await logDb.execute<{ at: string | null }>(sql`select max(created_at)::text as at from audit_logs`);
      if (w?.at) await control.update(s.logDatabases).set({ lastWriteAt: new Date(w.at) }).where(eq(s.logDatabases.businessId, businessId));
    } catch (e) { failed[businessId] = message(e); await noteLogError(businessId, e); }
  }
  return failed;
}

/**
 * After the mover, each cron tick notes how many lines still wait in this main database for each log database it is
 * home to (Super admin › Databases "Lines waiting"). `home` = the business whose own database this is, or null for
 * the control database: home to the platform (0) and every business kept there.
 */
export async function noteWaiting(db: Db, home: number | null): Promise<void> {
  const control = await getControlDb();
  const counts = await db.select({ owner: s.logOutbox.targetBusinessId, n: sql<number>`count(*)::int` }).from(s.logOutbox).groupBy(s.logOutbox.targetBusinessId);
  const json = JSON.stringify(counts.map((c) => ({ owner: Number(c.owner), n: c.n })));
  const mine = home == null
    ? sql`(business_id = 0 or not exists (select 1 from tenant_databases t where t.business_id = log_databases.business_id))`
    : sql`business_id = ${home}`;
  await control.execute(sql`update log_databases set waiting = coalesce((select x.n from jsonb_to_recordset(${json}::jsonb) as x(owner bigint, n int) where x.owner = log_databases.business_id), 0)
    where ${mine} and waiting is distinct from coalesce((select x.n from jsonb_to_recordset(${json}::jsonb) as x(owner bigint, n int) where x.owner = log_databases.business_id), 0)`);
}
