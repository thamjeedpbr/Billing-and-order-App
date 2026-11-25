import "server-only";
import { and, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { enqueue } from "@/lib/jobs/queue";
import { deleteFile, uploadFile } from "@/lib/files/storage";
import { exportBusinessStream } from "./tenant-move";

/**
 * docs/12 §6c — a copy of every business's data each night (the same restorable file as Super admin › Export data:
 * docs/20 §6), saved in the business's store (its own when it has one, lib/files) under <business>/backups/. Copies
 * older than the business's keep-days are deleted; the newest good copy is never deleted, however old.
 */
export const DEFAULT_KEEP_DAYS = 30;
export const KEEP_CHOICES = [7, 14, 30, 60, 90, 180, 365] as const;
export const BACKUP_HOUR_UTC = { h: 20, m: 30 }; // 02:00 in India: after closing, before the morning
const PLATFORM = 0;

export async function backupPolicy(bid: number): Promise<{ enabled: boolean; keepDays: number; ownKeepDays: number | null; defaultKeepDays: number }> {
  const rows = await (await getControlDb()).select().from(s.backupSettings).where(inArray(s.backupSettings.businessId, [PLATFORM, bid]));
  const plat = rows.find((r) => r.businessId === PLATFORM);
  const own = bid === PLATFORM ? undefined : rows.find((r) => r.businessId === bid);
  const defaultKeepDays = plat?.keepDays ?? DEFAULT_KEEP_DAYS;
  return { enabled: plat?.enabled ?? true, keepDays: own?.keepDays ?? defaultKeepDays, ownKeepDays: own?.keepDays ?? null, defaultKeepDays };
}

export async function setBackupSettings(owner: number, v: { enabled?: boolean; keepDays: number | null }, userId: number) {
  const values = { keepDays: v.keepDays, ...(v.enabled === undefined ? {} : { enabled: v.enabled }), updatedBy: userId, updatedAt: new Date() };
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

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13); // 20261125-2030

/** Make one backup now. Never throws: a failure is a 'failed' row with the reason. */
export async function backupBusiness(bid: number, o: { manual?: boolean; userId?: number } = {}): Promise<{ ok: boolean; bytes?: number; error?: string }> {
  const db = await getControlDb();
  const startedAt = new Date();
  const [run] = await db.insert(s.backupRuns).values({ businessId: bid, status: "running", manual: !!o.manual, createdBy: o.userId, startedAt }).returning({ id: s.backupRuns.id });
  try {
    const bytes = await collect(await exportBusinessStream(bid));
    const key = `${bid}/backups/business-${bid}-${stamp(startedAt)}.backup.gz`;
    await uploadFile("exports", key, bytes, "application/gzip");
    await db.update(s.backupRuns).set({ status: "ok", key, bytes: bytes.length, finishedAt: new Date() }).where(eq(s.backupRuns.id, run!.id));
    return { ok: true, bytes: bytes.length };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).replace(/postgres(ql)?:\/\/\S+/g, "(database address)").slice(0, 500);
    await db.update(s.backupRuns).set({ status: "failed", error, finishedAt: new Date() }).where(eq(s.backupRuns.id, run!.id));
    return { ok: false, error };
  }
}

/** Delete copies older than keep-days, except the newest good one. Failed rows go after the same time. */
export async function pruneBackups(bid: number, keepDays: number): Promise<number> {
  const db = await getControlDb();
  const cutoff = new Date(Date.now() - keepDays * 86_400_000);
  const [newest] = await db.select({ id: s.backupRuns.id }).from(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.status, "ok"))).orderBy(desc(s.backupRuns.startedAt)).limit(1);
  const old = await db.select({ id: s.backupRuns.id, key: s.backupRuns.key }).from(s.backupRuns)
    .where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.status, "ok"), lt(s.backupRuns.startedAt, cutoff), newest ? ne(s.backupRuns.id, newest.id) : sql`true`));
  let n = 0;
  for (const r of old) {
    try { if (r.key) await deleteFile("exports", r.key); } catch (e) { console.error("[backup] delete", bid, r.key, e instanceof Error ? e.message : e); continue; }
    await db.update(s.backupRuns).set({ status: "deleted" }).where(eq(s.backupRuns.id, r.id));
    n++;
  }
  // a run cut off mid-way (a restart) stays 'running': after a day it is a failure
  await db.update(s.backupRuns).set({ status: "failed", error: "Stopped before it finished (the server restarted?)", finishedAt: new Date() })
    .where(and(eq(s.backupRuns.businessId, bid), eq(s.backupRuns.status, "running"), lt(s.backupRuns.startedAt, new Date(Date.now() - 86_400_000))));
  await db.delete(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), inArray(s.backupRuns.status, ["failed", "deleted"]), lt(s.backupRuns.startedAt, cutoff)));
  return n;
}

/** When tonight's run should start (today's, or now if that time has passed). */
export function nextBackupAt(now = new Date()): { key: string; at: Date } {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), BACKUP_HOUR_UTC.h, BACKUP_HOUR_UTC.m));
  return { key: now.toISOString().slice(0, 10), at };
}

/** For the cron tick (control database): queue tonight's run once a day. */
export async function queueNightlyBackup() {
  const { key, at } = nextBackupAt();
  await enqueue("backup_daily", {}, { idempotencyKey: `backup_daily:${key}`, runAfter: at, priority: 7 });
}

const BUDGET_MS = 120_000;

/** The backup_daily job: business by business (id order), as many as fit in one run; the queue runs it again with `progress`. */
export async function backupDailyJob(job: { progress: Record<string, unknown> }) {
  const db = await getControlDb();
  const plat = await backupPolicy(PLATFORM);
  if (!plat.enabled) return { done: true as const, result: { skipped: "daily backups are off" } };
  const p = { after: 0, ok: 0, failed: 0, pruned: 0, ...(job.progress as { after?: number; ok?: number; failed?: number; pruned?: number }) };
  const start = Date.now();
  const offline = new Set((await db.select({ id: s.tenantDatabases.businessId }).from(s.tenantDatabases).where(eq(s.tenantDatabases.kind, "offline"))).map((r) => r.id));
  const list = await db.select({ id: s.businesses.id }).from(s.businesses).where(and(sql`${s.businesses.isActive}`, gt(s.businesses.id, p.after))).orderBy(s.businesses.id);
  for (const b of list) {
    if (Date.now() - start > BUDGET_MS) return { done: false as const, progress: p };
    p.after = b.id;
    if (offline.has(b.id)) continue; // its data is on its own PCs: the desktop app backs it up
    // already backed up in the last 20 hours (a re-run of the job, or a manual one this evening)
    const [recent] = await db.select({ id: s.backupRuns.id }).from(s.backupRuns).where(and(eq(s.backupRuns.businessId, b.id), eq(s.backupRuns.status, "ok"), gt(s.backupRuns.startedAt, new Date(Date.now() - 20 * 3_600_000)))).limit(1);
    if (!recent) { const r = await backupBusiness(b.id); if (r.ok) p.ok++; else p.failed++; }
    p.pruned += await pruneBackups(b.id, (await backupPolicy(b.id)).keepDays).catch(() => 0);
  }
  return { done: true as const, result: p };
}

/** "Back up now" from Settings › Backups. */
export async function queueBackupNow(bid: number, userId: number) {
  await withBusiness(null, () => enqueue("backup_now", { businessId: bid, userId }, { businessId: bid, idempotencyKey: `backup_now:${bid}:${Math.floor(Date.now() / 600_000)}`, priority: 3 }));
}
export async function backupNowJob(job: { payload: unknown }) {
  const { businessId, userId } = job.payload as { businessId: number; userId?: number };
  const r = await backupBusiness(businessId, { manual: true, userId });
  await pruneBackups(businessId, (await backupPolicy(businessId)).keepDays).catch(() => 0);
  return { done: true as const, result: r };
}

export async function backupRunsOf(bid: number, limit = 100) {
  return (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.businessId, bid), ne(s.backupRuns.status, "deleted"))).orderBy(desc(s.backupRuns.startedAt)).limit(limit);
}

/** For Super admin: the last day's results across businesses. */
export async function backupSummary() {
  const db = await getControlDb();
  const since = new Date(Date.now() - 26 * 3_600_000);
  const [c] = await db.select({
    ok: sql<number>`count(*) filter (where ${s.backupRuns.status} = 'ok')::int`,
    failed: sql<number>`count(*) filter (where ${s.backupRuns.status} = 'failed')::int`,
    bytes: sql<number>`coalesce(sum(${s.backupRuns.bytes}) filter (where ${s.backupRuns.status} = 'ok'), 0)::bigint`,
  }).from(s.backupRuns).where(gt(s.backupRuns.startedAt, since));
  const failures = await db.select({ id: s.backupRuns.businessId, name: s.businesses.name, error: s.backupRuns.error, at: s.backupRuns.startedAt })
    .from(s.backupRuns).innerJoin(s.businesses, eq(s.businesses.id, s.backupRuns.businessId))
    .where(and(eq(s.backupRuns.status, "failed"), gt(s.backupRuns.startedAt, since))).orderBy(desc(s.backupRuns.startedAt)).limit(20);
  const [stored] = await db.select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${s.backupRuns.bytes}), 0)::bigint` }).from(s.backupRuns).where(eq(s.backupRuns.status, "ok"));
  return { ok: c?.ok ?? 0, failed: c?.failed ?? 0, bytes: Number(c?.bytes ?? 0), failures, stored: { n: stored?.n ?? 0, bytes: Number(stored?.bytes ?? 0) } };
}
