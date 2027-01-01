import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { getControlDb, getDb, type Db } from "@/lib/db/client";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import * as s from "@/lib/db/schema";
import { open } from "@/lib/db/secret-box";
import { logEvent, logPlatform } from "@/lib/db/log";
import { uploadFile } from "@/lib/files/storage";
import { connect, errorText, exportLogStream, mainLinesOf, withMainOf } from "./log-databases";

/**
 * Size limits (docs/29 §5a). Each night:
 * - every main database's size is stored against its limit (warn only — a main database is never trimmed by itself);
 * - a log database above 90% of its limit loses its oldest months until it is under 80% — never inside "keep days",
 *   each month exported to storage first (when set);
 * - an owner with no log database: the same for its log lines in the main database, deleted oldest first.
 */
export const MB = 1024 * 1024;
const HIGH = 0.9, LOW = 0.8;

// ── platform defaults (platform_settings, plain values) ────────────────────────────────────────────────────────────
const KEYS = { logLimitMb: "db.log_limit_mb", logKeepDays: "db.log_keep_days", mainLimitMb: "db.main_limit_mb" } as const;
export type LimitDefaults = { logLimitMb: number | null; logKeepDays: number; mainLimitMb: number | null };
/** What a new or unset database gets: logs trimmed above 450 MB keeping 90 days; main databases not limited until set. */
export const BUILT_IN: LimitDefaults = { logLimitMb: 450, logKeepDays: 90, mainLimitMb: null };

export async function limitDefaults(): Promise<LimitDefaults> {
  const db = await getControlDb();
  const rows = await db.select().from(s.platformSettings).where(inArray(s.platformSettings.key, Object.values(KEYS)));
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const num = (v: string | undefined, d: number | null) => (v == null ? d : v === "off" ? null : Number.isFinite(Number(v)) && Number(v) > 0 ? Math.trunc(Number(v)) : d);
  return { logLimitMb: num(get(KEYS.logLimitMb), BUILT_IN.logLimitMb), logKeepDays: num(get(KEYS.logKeepDays), BUILT_IN.logKeepDays) ?? BUILT_IN.logKeepDays, mainLimitMb: num(get(KEYS.mainLimitMb), BUILT_IN.mainLimitMb) };
}

export async function saveLimitDefaults(v: LimitDefaults, userId: number | null) {
  const db = await getControlDb();
  const rows = [
    { key: KEYS.logLimitMb, value: v.logLimitMb == null ? "off" : String(v.logLimitMb) },
    { key: KEYS.logKeepDays, value: String(v.logKeepDays) },
    { key: KEYS.mainLimitMb, value: v.mainLimitMb == null ? "off" : String(v.mainLimitMb) },
  ];
  for (const r of rows) {
    await db.insert(s.platformSettings).values({ ...r, isSecret: false, updatedBy: userId, updatedAt: new Date() })
      .onConflictDoUpdate({ target: s.platformSettings.key, set: { value: r.value, updatedBy: userId, updatedAt: new Date() } });
  }
}

/** "Getting full" from 80%, "Full" from 95% (null = no limit or not measured). */
export function fullness(bytes: number | null | undefined, limitMb: number | null | undefined): { share: number; label: "ok" | "getting_full" | "full" } | null {
  if (!limitMb || bytes == null) return null;
  const share = bytes / (limitMb * MB);
  return { share, label: share >= 0.95 ? "full" : share >= 0.8 ? "getting_full" : "ok" };
}

// ── measuring ──────────────────────────────────────────────────────────────────────────────────────────────────────

const n = (v: unknown) => Number(v ?? 0);

/**
 * A main database's size: its own database (or the control database for 0) whole; a business kept in the control
 * database: its share, estimated table by table (its rows × the table's average row size). Plus how much of it is the
 * owner's system log.
 */
export async function measureMain(owner: number): Promise<{ mainBytes: number; estimated: boolean; logBytes: number }> {
  return withMainOf(owner, async (db, isControl) => {
    const logBytes = await logShareBytes(db, owner, isControl);
    if (owner === 0 || !isControl) {
      const [r] = await db.execute<{ b: string }>(sql`select pg_database_size(current_database())::text as b`);
      return { mainBytes: n(r?.b), estimated: false, logBytes };
    }
    // the business's share of the control database: tables with a business_id, bigger than 256 kB (the rest is noise)
    const tables = await db.execute<{ t: string; bytes: string; rows: string }>(sql`
      select c.relname as t, pg_total_relation_size(c.oid)::text as bytes, greatest(c.reltuples, 0)::bigint::text as rows
      from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
      where ns.nspname = 'public' and c.relkind = 'r' and pg_total_relation_size(c.oid) > 262144
        and exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name = c.relname and k.column_name = 'business_id')`);
    let total = 0;
    for (const t of tables) {
      const [c] = await db.execute<{ mine: string; all: string }>(sql`select count(*) filter (where business_id = ${owner})::text as mine, count(*)::text as all from ${sql.identifier(t.t)}`);
      if (n(c?.all) > 0) total += n(t.bytes) * (n(c?.mine) / n(c?.all));
    }
    return { mainBytes: Math.round(total), estimated: true, logBytes };
  });
}

/** How much of `db`'s audit_logs is `owner`'s: the table's size × its share of the rows. */
async function logShareBytes(db: Db, owner: number, isControl: boolean): Promise<number> {
  const [r] = await db.execute<{ bytes: string; all: string; mine: string }>(sql`select pg_total_relation_size('audit_logs')::text as bytes,
    (select count(*) from audit_logs)::text as all, (select count(*) from audit_logs a where ${mainLinesOf(owner, isControl)})::text as mine`);
  return n(r?.all) ? Math.round(n(r?.bytes) * (n(r?.mine) / n(r?.all))) : 0;
}

// ── trimming a log database ───────────────────────────────────────────────────────────────────────────────────────

export type TrimResult = {
  owner: number; where: "log" | "main"; sizeBytes: number; limitMb: number | null;
  removed: string[]; lines: number; freed: number; full: boolean; exported: string[]; error?: string;
};
const monthOf = (name: string) => { const m = /^audit_logs_(\d{4})_(\d{2})$/.exec(name); return m ? { y: Number(m[1]), m: Number(m[2]) } : null; };
const label = (ms: string[]) => (ms.length ? (ms.length === 1 ? ms[0]! : `${ms[0]} – ${ms.at(-1)}`) : "");

/** Gzipped CSV into storage (bucket "exports"); its key. */
export async function keep(key: string, body: ReadableStream<Uint8Array>) {
  const blob = await new Response(body).blob();
  return uploadFile("exports", key, blob, "application/gzip");
}

/**
 * The nightly trim of one log database (or `force` from Super admin › Trim now: down to 80% whatever the size).
 * Oldest month first; a month still inside "keep days" is never dropped. Stops, and drops nothing more, if an export
 * fails. Records the size and "full" on log_databases.
 */
export async function trimLogDatabase(owner: number, { now = new Date(), force = false } = {}): Promise<TrimResult> {
  const control = await getControlDb();
  const [row] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
  if (!row) throw new Error("No log database");
  const defaults = await limitDefaults();
  const limitMb = row.limitMb ?? defaults.logLimitMb;
  const url = await open(row.urlSealed);
  const db = connect(url);
  const out: TrimResult = { owner, where: "log", sizeBytes: 0, limitMb, removed: [], lines: 0, freed: 0, full: false, exported: [] };
  const size = async () => n((await db<{ b: string }[]>`select pg_database_size(current_database())::text as b`)[0]?.b);
  try {
    out.sizeBytes = await size();
    const start = out.sizeBytes;
    if (limitMb && out.sizeBytes > (force ? LOW : HIGH) * limitMb * MB) {
      const cutoff = new Date(now.getTime() - row.keepDays * 86_400_000);
      const parts = (await db<{ t: string }[]>`select c.relname as t from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'audit_logs'::regclass order by c.relname`)
        .map((p) => ({ t: p.t, m: monthOf(p.t) })).filter((p) => p.m);
      for (const p of parts) {
        if (out.sizeBytes <= LOW * limitMb * MB) break;
        const from = new Date(Date.UTC(p.m!.y, p.m!.m - 1, 1)), to = new Date(Date.UTC(p.m!.y, p.m!.m, 1));
        if (to > cutoff) break; // inside "keep days": nothing newer may go either
        const ym = `${p.m!.y}-${String(p.m!.m).padStart(2, "0")}`;
        const [c] = await db<{ n: number }[]>`select count(*)::int as n from ${db(p.t)}`;
        if (row.exportBeforeTrim && c!.n > 0) {
          try { out.exported.push(await keep(`log-trim/${owner}/${ym}.csv.gz`, await exportLogStream(owner, { from, to }))); }
          catch (e) { out.error = `Export of ${ym} failed, nothing more removed: ${e instanceof Error ? e.message : e}`; break; }
        }
        await db`drop table ${db(p.t)}`;
        out.removed.push(ym); out.lines += c!.n;
        out.sizeBytes = await size();
      }
      out.freed = Math.max(0, start - out.sizeBytes);
    }
    out.full = !!limitMb && out.sizeBytes > limitMb * MB;
  } catch (e) {
    out.error = errorText(e, url);
  } finally {
    await db.end({ timeout: 2 }).catch(() => {});
  }
  await control.update(s.logDatabases).set({ sizeBytes: out.sizeBytes || null, sizeCheckedAt: new Date(), full: out.full, ...(out.error ? { lastError: out.error.slice(0, 500), lastErrorAt: new Date() } : {}) })
    .where(eq(s.logDatabases.businessId, owner));
  if (out.removed.length) await noteTrim(out);
  return out;
}

/** One line in the owner's system log (and the platform's): "removed log lines from 2026-01 – 2026-03, 212 MB". */
async function noteTrim(r: TrimResult) {
  const row = { businessId: r.owner, userId: null, entity: "log_database", entityId: r.owner, action: "trimmed", changes: { where: r.where, months: label(r.removed), lines: r.lines, freedMb: Math.round(r.freed / MB), exported: r.exported.length } };
  try {
    if (r.owner === 0) await logPlatform(await getControlDb(), row);
    else await withBusiness(r.owner, async () => logEvent(await getDb(), row, { to: "both" }));
  } catch (e) { console.error(`[db-size] trim of ${r.owner} not logged: ${e instanceof Error ? e.message : e}`); }
}

// ── trimming the log lines in a main database (no log database) ───────────────────────────────────────────────────

export const csvCell = (v: unknown) => {
  if (v == null) return "";
  const t = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/**
 * No log database (or a stopped one): `owner`'s log lines in its main database, oldest first, until their share is
 * under 80% of the log limit — never inside "keep days". Exported to storage first. Deleting rows doesn't shrink the
 * database file; the space is reused by new rows.
 */
export async function trimMainLog(owner: number, { now = new Date(), force = false, all = false, maxLines = 200_000 } = {}): Promise<TrimResult> {
  const control = await getControlDb();
  const defaults = await limitDefaults();
  const [sz] = await control.select().from(s.databaseSizes).where(eq(s.databaseSizes.businessId, owner));
  const limitMb = sz?.logLimitMb ?? defaults.logLimitMb;
  const out: TrimResult = { owner, where: "main", sizeBytes: 0, limitMb, removed: [], lines: 0, freed: 0, full: false, exported: [] };
  await withMainOf(owner, async (db, isControl) => {
    const where = mainLinesOf(owner, isControl);
    out.sizeBytes = await logShareBytes(db, owner, isControl);
    if (!all && (!limitMb || out.sizeBytes <= (force ? LOW : HIGH) * limitMb * MB)) { out.full = !!limitMb && out.sizeBytes > limitMb * MB; return; }
    const [st] = await db.execute<{ rows: string }>(sql`select count(*)::text as rows from audit_logs a where ${where}`);
    const perRow = out.sizeBytes / Math.max(1, n(st?.rows));
    const want = all ? maxLines : Math.min(maxLines, Math.ceil((out.sizeBytes - LOW * limitMb! * MB) / Math.max(1, perRow)));
    const cutoff = new Date(now.getTime() - defaults.logKeepDays * 86_400_000);
    const rows = [...await db.execute<Record<string, unknown> & { id: string; created_at: Date | string }>(sql`
      select a.id::text, a.business_id, a.user_id, a.entity, a.entity_id, a.action, a.changes, a.ip, a.created_at
      from audit_logs a where ${where} and a.created_at < ${cutoff.toISOString()}::timestamptz order by a.created_at, a.id limit ${want}`)];
    if (rows.length) {
      const cols = ["id", "business_id", "user_id", "entity", "entity_id", "action", "changes", "ip", "created_at"];
      const text = [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
      const day = now.toISOString().slice(0, 10);
      try {
        out.exported.push(await keep(`log-trim/${owner}/main-${day}-${Date.now()}.csv.gz`, new Blob([text]).stream().pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)));
      } catch (e) { out.error = `Export failed, nothing removed: ${e instanceof Error ? e.message : e}`; return; }
      for (let i = 0; i < rows.length; i += 5000) {
        const ids = rows.slice(i, i + 5000).map((r) => Number(r.id));
        await db.execute(sql`delete from audit_logs where id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`);
      }
      out.lines = rows.length;
      const first = new Date(String(rows[0]!.created_at instanceof Date ? rows[0]!.created_at.toISOString() : rows[0]!.created_at)).toISOString().slice(0, 7);
      const last = new Date(String(rows.at(-1)!.created_at instanceof Date ? (rows.at(-1)!.created_at as Date).toISOString() : rows.at(-1)!.created_at)).toISOString().slice(0, 7);
      out.removed = first === last ? [first] : [first, last];
      out.freed = Math.round(perRow * rows.length);
      out.sizeBytes = Math.max(0, out.sizeBytes - out.freed);
    }
    out.full = !!limitMb && out.sizeBytes > limitMb * MB;
  });
  await control.insert(s.databaseSizes).values({ businessId: owner, logBytes: out.sizeBytes, lastTrim: out.lines ? { at: now.toISOString(), lines: out.lines, bytes: out.freed, before: label(out.removed) } : null })
    .onConflictDoUpdate({ target: s.databaseSizes.businessId, set: { logBytes: out.sizeBytes, updatedAt: new Date(), ...(out.lines ? { lastTrim: { at: now.toISOString(), lines: out.lines, bytes: out.freed, before: label(out.removed) } } : {}) } });
  if (out.lines) await noteTrim(out);
  return out;
}

/** For Clean up: the owner's log lines in the main database older than "keep days" (what "Old log lines" removes). */
export async function oldMainLogLines(owner: number, now = new Date()): Promise<{ rows: number; bytes: number; before: string; keepDays: number }> {
  const { logKeepDays } = await limitDefaults();
  const cutoff = new Date(now.getTime() - logKeepDays * 86_400_000);
  return withMainOf(owner, async (db, isControl) => {
    const where = mainLinesOf(owner, isControl);
    const share = await logShareBytes(db, owner, isControl);
    const [r] = await db.execute<{ old: string; all: string }>(sql`select count(*) filter (where a.created_at < ${cutoff.toISOString()}::timestamptz)::text as old, count(*)::text as all from audit_logs a where ${where}`);
    const rows = n(r?.old);
    return { rows, bytes: n(r?.all) ? Math.round(share * rows / n(r?.all)) : 0, before: cutoff.toISOString(), keepDays: logKeepDays };
  });
}

// ── the nightly check ─────────────────────────────────────────────────────────────────────────────────────────────

/** Measure, store and trim one owner (0 = the platform / control database). Never throws: errors come back. */
export async function checkOwner(owner: number, opts: { now?: Date } = {}): Promise<{ main?: Awaited<ReturnType<typeof measureMain>>; trim?: TrimResult; error?: string }> {
  const control = await getControlDb();
  const res: { main?: Awaited<ReturnType<typeof measureMain>>; trim?: TrimResult; error?: string } = {};
  try {
    res.main = await measureMain(owner);
    const v = { mainBytes: res.main.mainBytes, mainEstimated: res.main.estimated, logBytes: res.main.logBytes, checkedAt: new Date() };
    await control.insert(s.databaseSizes).values({ businessId: owner, ...v }).onConflictDoUpdate({ target: s.databaseSizes.businessId, set: { ...v, updatedAt: new Date() } });
  } catch (e) { res.error = e instanceof Error ? e.message : String(e); }
  try {
    const [l] = await control.select({ status: s.logDatabases.status }).from(s.logDatabases).where(eq(s.logDatabases.businessId, owner));
    if (l && l.status === "ready") res.trim = await trimLogDatabase(owner, opts);
    else if (!res.error) res.trim = await trimMainLog(owner, opts);
  } catch (e) { res.error = [res.error, e instanceof Error ? e.message : String(e)].filter(Boolean).join(" · "); }
  return res;
}

/** The daily `db_size_check` job (control database): the platform, then every business that has a cloud database. */
export async function checkDatabaseSizes(opts: { now?: Date } = {}) {
  const control = await getControlDb();
  const owners = [0, ...(await control.select({ id: s.businesses.id }).from(s.businesses)).map((b) => b.id)];
  const out: Record<number, { mainMb?: number; trimmed?: string; error?: string }> = {};
  for (const o of owners) {
    if (o !== 0) {
      const t = await tenantById(o).catch(() => null);
      if (t?.kind === "offline" || (t && t.status !== "ready")) continue; // offline: its PCs; being set up / updated: next night
    }
    const r = await checkOwner(o, opts);
    out[o] = { mainMb: r.main ? Math.round(r.main.mainBytes / MB) : undefined, trimmed: r.trim?.removed.length ? label(r.trim.removed) : undefined, error: r.error ?? r.trim?.error };
  }
  return out;
}
