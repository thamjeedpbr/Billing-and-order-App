import "server-only";
import { and, desc, eq, gt, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { enqueue } from "@/lib/jobs/queue";
import { backupDestinations, backupKey, destOfRun, type BackupDest } from "@/lib/files/backup-store";
import { compareCounts, decryptBackup, encryptBackup, readBackup, sha256Hex } from "@/lib/files/backup-format";
import { exportBusinessStream } from "./tenant-move";

/**
 * docs/12 §6c + docs/31 §A2 — a copy of every business's data each day (the same restorable file as Super admin ›
 * Export data: docs/20 §6), at the business's own time of day, saved in each of its backup destinations
 * (lib/files/backup-store.ts: its file store by default, or a store of its own, plus an optional second copy),
 * encrypted with a passphrase when the destination has one. Copies older than keep-days are deleted, except the first
 * good copy of each month while keep-monthly lasts, and the newest good copy of each destination however old.
 */
export const DEFAULT_KEEP_DAYS = 30;
export const KEEP_CHOICES = [7, 14, 30, 60, 90, 180, 365] as const;
export const KEEP_MONTHLY_CHOICES = [0, 3, 6, 12, 24, 36] as const;
export const DEFAULT_RUN_AT = "02:00"; // after closing, before the morning
const PLATFORM = 0;

export type BackupPolicy = {
  enabled: boolean; platformEnabled: boolean;
  keepDays: number; ownKeepDays: number | null; defaultKeepDays: number;
  runAt: string; ownRunAt: string | null; defaultRunAt: string;
  keepMonthly: number; ownKeepMonthly: number | null; defaultKeepMonthly: number;
};

export async function backupPolicy(bid: number): Promise<BackupPolicy> {
  const rows = await (await getControlDb()).select().from(s.backupSettings).where(inArray(s.backupSettings.businessId, [PLATFORM, bid]));
  const plat = rows.find((r) => r.businessId === PLATFORM);
  const own = bid === PLATFORM ? undefined : rows.find((r) => r.businessId === bid);
  const defaultKeepDays = plat?.keepDays ?? DEFAULT_KEEP_DAYS;
  const defaultRunAt = plat?.runAt ?? DEFAULT_RUN_AT;
  const defaultKeepMonthly = plat?.keepMonthly ?? 0;
  const platformEnabled = plat?.enabled ?? true;
  return {
    enabled: platformEnabled && (own?.enabled ?? true), platformEnabled,
    keepDays: own?.keepDays ?? defaultKeepDays, ownKeepDays: own?.keepDays ?? null, defaultKeepDays,
    runAt: own?.runAt ?? defaultRunAt, ownRunAt: own?.runAt ?? null, defaultRunAt,
    keepMonthly: own?.keepMonthly ?? defaultKeepMonthly, ownKeepMonthly: own?.keepMonthly ?? null, defaultKeepMonthly,
  };
}

/** Only the fields given change. */
export async function setBackupSettings(owner: number, v: { enabled?: boolean; keepDays?: number | null; runAt?: string | null; keepMonthly?: number | null }, userId: number) {
  const values = {
    ...(v.enabled === undefined ? {} : { enabled: v.enabled }), ...(v.keepDays === undefined ? {} : { keepDays: v.keepDays }),
    ...(v.runAt === undefined ? {} : { runAt: v.runAt }), ...(v.keepMonthly === undefined ? {} : { keepMonthly: v.keepMonthly }),
    updatedBy: userId, updatedAt: new Date(),
  };
  await (await getControlDb()).insert(s.backupSettings).values({ businessId: owner, ...values }).onConflictDoUpdate({ target: s.backupSettings.businessId, set: values });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const r = stream.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; parts.push(value); n += value.length; }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const cleanError = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/postgres(ql)?:\/\/\S+/g, "(database address)").replace(/(X-Amz-[A-Za-z]+=)[^&\s]+/g, "$1…").slice(0, 500);

async function noteTarget(bid: number, d: BackupDest, error: string | null) {
  // only destinations with a row of their own (the file store has none to note on)
  await (await getControlDb()).update(s.backupTargets).set(error ? { lastError: error } : { lastOkAt: new Date(), lastError: null })
    .where(and(eq(s.backupTargets.businessId, bid), eq(s.backupTargets.slot, d.slot)));
}

/**
 * Make one backup now, in every destination. Never throws: a failure is a 'failed' row with the reason (one per
 * destination, so a second copy that fails doesn't hide that the first one worked).
 */
export async function backupBusiness(bid: number, o: { manual?: boolean; userId?: number } = {}): Promise<{ ok: boolean; bytes?: number; error?: string; copies: number }> {
  const db = await getControlDb();
  const startedAt = new Date();
  const [run] = await db.insert(s.backupRuns).values({ businessId: bid, status: "running", manual: !!o.manual, createdBy: o.userId, startedAt, target: "primary" }).returning({ id: s.backupRuns.id });
  let gz: Uint8Array, counts: Record<string, number>, sha256: string, dests: BackupDest[];
  try {
    dests = await backupDestinations(bid);
    gz = await collect(await exportBusinessStream(bid));
    counts = (await readBackup(gz)).counts; // the file is read back before it is kept: a cut-short export fails here
    sha256 = await sha256Hex(gz);
  } catch (e) {
    const error = cleanError(e);
    await db.update(s.backupRuns).set({ status: "failed", error, finishedAt: new Date() }).where(eq(s.backupRuns.id, run!.id));
    return { ok: false, error, copies: 0 };
  }
  const key = backupKey(bid, startedAt);
  let ok = 0, firstError: string | undefined;
  for (const [i, d] of dests.entries()) {
    const id = i === 0 ? run!.id : (await db.insert(s.backupRuns).values({ businessId: bid, status: "running", manual: !!o.manual, createdBy: o.userId, startedAt, target: d.slot }).returning({ id: s.backupRuns.id }))[0]!.id;
    try {
      const body = d.passphrase ? await encryptBackup(gz, d.passphrase) : gz;
      await d.put(key, body);
      await db.update(s.backupRuns).set({ status: "ok", key, bytes: body.length, targetRef: d.ref, encrypted: !!d.passphrase, sha256, counts, finishedAt: new Date() }).where(eq(s.backupRuns.id, id));
      await noteTarget(bid, d, null);
      ok++;
    } catch (e) {
      const error = cleanError(e);
      firstError ??= error;
      await db.update(s.backupRuns).set({ status: "failed", error, targetRef: d.ref, finishedAt: new Date() }).where(eq(s.backupRuns.id, id));
      await noteTarget(bid, d, error);
    }
  }
  return { ok: ok === dests.length, bytes: gz.length, error: firstError, copies: ok };
}

/**
 * The first good copy of each calendar month (in the business's time zone), per destination — kept as a monthly copy
 * while it is younger than keep-monthly months.
 */
export function monthlyIds(runs: Array<{ id: number; target: string; status: string; startedAt: Date }>, timeZone: string): Set<number> {
  const month = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" });
  const first = new Map<string, { id: number; at: number }>();
  for (const r of runs) {
    if (r.status !== "ok") continue;
    const k = `${r.target}|${month.format(r.startedAt)}`;
    const cur = first.get(k);
    if (!cur || r.startedAt.getTime() < cur.at) first.set(k, { id: r.id, at: r.startedAt.getTime() });
  }
  return new Set([...first.values()].map((v) => v.id));
}

/** Delete copies past their keep time; see the header. A copy in a store that has been replaced is only marked deleted. */
export async function pruneBackups(bid: number, policy?: BackupPolicy, timeZone?: string): Promise<number> {
  const db = await getControlDb();
  const p = policy ?? await backupPolicy(bid);
  const tz = timeZone ?? (await db.select({ tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid)))[0]?.tz ?? "Asia/Kolkata";
  const cutoff = new Date(Date.now() - p.keepDays * 86_400_000);
  const monthCutoff = new Date(Date.now() - p.keepMonthly * 31 * 86_400_000);
  const runs = await db.select().from(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.status, "ok"))).orderBy(desc(s.backupRuns.startedAt));
  const newest = new Set<number>();
  const seen = new Set<string>();
  for (const r of runs) if (!seen.has(r.target)) { seen.add(r.target); newest.add(r.id); }
  const monthly = p.keepMonthly > 0 ? monthlyIds(runs, tz) : new Set<number>();
  let n = 0;
  for (const r of runs) {
    if (r.startedAt >= cutoff || newest.has(r.id)) continue;
    if (monthly.has(r.id) && r.startedAt >= monthCutoff) continue;
    const d = await destOfRun(r).catch(() => null);
    try { if (d && r.key) await d.del(r.key); } catch (e) { console.error("[backup] delete", bid, r.key, cleanError(e)); continue; }
    await db.update(s.backupRuns).set({ status: "deleted" }).where(eq(s.backupRuns.id, r.id));
    n++;
  }
  // a run cut off mid-way (a restart) stays 'running': after a day it is a failure
  await db.update(s.backupRuns).set({ status: "failed", error: "Stopped before it finished (the server restarted?)", finishedAt: new Date() })
    .where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.status, "running"), lt(s.backupRuns.startedAt, new Date(Date.now() - 86_400_000))));
  await db.delete(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), inArray(s.backupRuns.status, ["failed", "deleted"]), lt(s.backupRuns.startedAt, cutoff)));
  return n;
}

// ───────────────────────────── when ─────────────────────────────
/** Local wall-clock minus UTC at `at`, in ms. */
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a local date + 'HH:MM' happens in a time zone. */
export function zonedInstant(date: string, hhmm: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall - offsetMs(new Date(wall), timeZone);
  const again = wall - offsetMs(new Date(t), timeZone); // across a clock change the offset at the answer wins
  if (again !== t) t = again;
  return new Date(t);
}

/** The latest scheduled time at or before `now` (today's if it has passed, else yesterday's). */
export function lastScheduled(now: Date, runAt: string, timeZone: string): Date {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  const at = zonedInstant(today, runAt, timeZone);
  if (at.getTime() <= now.getTime()) return at;
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return zonedInstant(new Date(Date.UTC(y, m - 1, d) - 86_400_000).toISOString().slice(0, 10), runAt, timeZone);
}

export const RUN_AT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** For the cron tick (control database): the backup job runs every hour and makes the backups that are due. */
export async function queueNightlyBackup() {
  const hour = new Date().toISOString().slice(0, 13);
  await enqueue("backup_daily", {}, { idempotencyKey: `backup_daily:${hour}`, priority: 7 });
  await enqueue("backup_platform", {}, { idempotencyKey: `backup_platform:${hour}`, priority: 7 });
}

const BUDGET_MS = 120_000;
const RETRIES_PER_DAY = 3;

/**
 * The backup_daily job (hourly): business by business (id order), the ones whose time has come and that have no good
 * copy since — as many as fit in one run; the queue runs it again with `progress`. A failure is tried again at the
 * next hours, up to three times a day.
 */
export async function backupDailyJob(job: { progress: Record<string, unknown> }) {
  const db = await getControlDb();
  const plat = await backupPolicy(PLATFORM);
  if (!plat.enabled) return { done: true as const, result: { skipped: "daily backups are off" } };
  const p = { after: 0, ok: 0, failed: 0, pruned: 0, ...(job.progress as { after?: number; ok?: number; failed?: number; pruned?: number }) };
  const start = Date.now();
  const now = new Date();
  const offline = new Set((await db.select({ id: s.tenantDatabases.businessId }).from(s.tenantDatabases).where(eq(s.tenantDatabases.kind, "offline"))).map((r) => r.id));
  const list = await db.select({ id: s.businesses.id, tz: s.businesses.timeZone }).from(s.businesses).where(and(sql`${s.businesses.isActive}`, gt(s.businesses.id, p.after))).orderBy(s.businesses.id);
  for (const b of list) {
    if (Date.now() - start > BUDGET_MS) return { done: false as const, progress: p };
    p.after = b.id;
    if (offline.has(b.id)) continue; // its data is on its own PCs: the desktop app backs it up
    const policy = await backupPolicy(b.id);
    if (!policy.enabled) continue;
    const since = lastScheduled(now, policy.runAt, b.tz || "Asia/Kolkata");
    const done = await db.select({ status: s.backupRuns.status }).from(s.backupRuns)
      .where(and(eq(s.backupRuns.businessId, b.id), eq(s.backupRuns.target, "primary"), gte(s.backupRuns.startedAt, since)));
    if (done.some((r) => r.status === "ok" || r.status === "running") || done.filter((r) => r.status === "failed").length >= RETRIES_PER_DAY) continue;
    const r = await backupBusiness(b.id);
    if (r.ok) p.ok++; else p.failed++;
    p.pruned += await pruneBackups(b.id, policy, b.tz).catch(() => 0);
  }
  return { done: true as const, result: p };
}

/** "Back up now" from Settings › Backups or Super admin. */
export async function queueBackupNow(bid: number, userId: number) {
  await withBusiness(null, () => enqueue("backup_now", { businessId: bid, userId }, { businessId: bid, idempotencyKey: `backup_now:${bid}:${Math.floor(Date.now() / 600_000)}`, priority: 3 }));
}
export async function backupNowJob(job: { payload: unknown }) {
  const { businessId, userId } = job.payload as { businessId: number; userId?: number };
  const r = await backupBusiness(businessId, { manual: true, userId });
  await pruneBackups(businessId).catch(() => 0);
  return { done: true as const, result: r };
}

// ───────────────────────────── reading a copy back ─────────────────────────────
type Run = typeof s.backupRuns.$inferSelect;

/** The .gz of a kept copy (opened with its passphrase). Throws with the reason. */
export async function backupFileOf(run: Run): Promise<Uint8Array> {
  if (run.status !== "ok" || !run.key) throw new Error("That backup isn't there any more");
  const d = await destOfRun(run);
  if (!d) throw new Error("This copy is in a store that has since been replaced, so it can't be opened from here");
  const body = await d.get(run.key);
  if (!body) throw new Error("The file isn't in the store any more");
  if (!run.encrypted) return body;
  if (!d.passphrase) throw new Error("This copy is encrypted, and the destination no longer has its passphrase");
  return decryptBackup(body, d.passphrase);
}

/** The opened .gz as a download (the /api/…/backups/<id> routes). */
export async function backupResponse(run: Run): Promise<Response> {
  try {
    const gz = await backupFileOf(run);
    const name = (run.key ?? `business-${run.businessId}.backup.gz`).split("/").pop()!;
    return new Response(gz as BodyInit, { headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Couldn't open the backup", { status: 409 });
  }
}

/** A download link for a copy that isn't encrypted (an encrypted one is opened by the server: /api/…/backups/<id>). */
export async function backupLinkOf(run: Run): Promise<string> {
  const d = await destOfRun(run);
  if (!d || !run.key) throw new Error("This copy is in a store that has since been replaced");
  return d.sign(run.key, 600);
}

/** Check a copy: fetched from its store, opened, read through, compared with what it held when it was made. */
export async function checkBackupRun(runId: number): Promise<{ ok: boolean; note: string }> {
  const db = await getControlDb();
  const [run] = await db.select().from(s.backupRuns).where(eq(s.backupRuns.id, runId));
  if (!run) return { ok: false, note: "No such backup" };
  let res: { ok: boolean; note: string };
  try {
    const gz = await backupFileOf(run);
    if (run.sha256 && (await sha256Hex(gz)) !== run.sha256) res = { ok: false, note: "The file in the store isn't the one that was saved (its checksum differs)" };
    else res = compareCounts(run.counts, (await readBackup(gz)).counts);
  } catch (e) {
    res = { ok: false, note: cleanError(e) };
  }
  await db.update(s.backupRuns).set({ checkedAt: new Date(), checkOk: res.ok, checkNote: res.note }).where(eq(s.backupRuns.id, runId));
  return res;
}

export async function queueBackupCheck(bid: number, runId: number) {
  await withBusiness(null, () => enqueue("backup_check", { runId }, { businessId: bid, idempotencyKey: `backup_check:${runId}:${Math.floor(Date.now() / 60_000)}`, priority: 3 }));
}
export async function backupCheckJob(job: { payload: unknown }) {
  return { done: true as const, result: await checkBackupRun(Number((job.payload as { runId: number }).runId)) };
}

export async function backupRunsOf(bid: number, limit = 100) {
  return (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), ne(s.backupRuns.status, "deleted"))).orderBy(desc(s.backupRuns.startedAt), s.backupRuns.target).limit(limit);
}

/** For Super admin: the last day's results across businesses. */
export async function backupSummary() {
  const db = await getControlDb();
  const since = new Date(Date.now() - 26 * 3_600_000);
  const [c] = await db.select({
    ok: sql<number>`count(*) filter (where ${s.backupRuns.status} = 'ok')::int`,
    failed: sql<number>`count(*) filter (where ${s.backupRuns.status} = 'failed')::int`,
    bytes: sql<number>`coalesce(sum(${s.backupRuns.bytes}) filter (where ${s.backupRuns.status} = 'ok'), 0)::bigint`,
  }).from(s.backupRuns).where(and(gt(s.backupRuns.startedAt, since), ne(s.backupRuns.businessId, PLATFORM)));
  const failures = await db.select({ id: s.backupRuns.businessId, name: s.businesses.name, error: s.backupRuns.error, at: s.backupRuns.startedAt, target: s.backupRuns.target })
    .from(s.backupRuns).innerJoin(s.businesses, eq(s.businesses.id, s.backupRuns.businessId))
    .where(and(eq(s.backupRuns.status, "failed"), gt(s.backupRuns.startedAt, since))).orderBy(desc(s.backupRuns.startedAt)).limit(20);
  const [stored] = await db.select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${s.backupRuns.bytes}), 0)::bigint` }).from(s.backupRuns).where(and(eq(s.backupRuns.status, "ok"), ne(s.backupRuns.businessId, PLATFORM)));
  return { ok: c?.ok ?? 0, failed: c?.failed ?? 0, bytes: Number(c?.bytes ?? 0), failures, stored: { n: stored?.n ?? 0, bytes: Number(stored?.bytes ?? 0) } };
}
