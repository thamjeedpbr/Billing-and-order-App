import "server-only";
import { and, desc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { enqueue } from "@/lib/jobs/queue";
import { backupKey, destOf, refOf, targetRows, type BackupDest, type Slot, type TargetRow } from "@/lib/files/backup-store";
import { compareCounts, decryptBackup, encryptBackup, readBackup, sha256Hex } from "@/lib/files/backup-format";
import { dumpDatabase } from "@/lib/files/platform-dump";
import { backupPolicy, lastScheduled, monthlyIds } from "./backups";

/**
 * docs/31 §A5 — the main database itself (plans, payments, where each company's data is, sign-ins and the companies
 * without a database of their own), every day, encrypted, to every place listed. Kept in the same two tables as a
 * business's backups under business 0: backup_targets (one row per place; slot 'key' holds the passphrase) and
 * backup_runs. Each copy is read back from its place and opened before it counts as good.
 */
export const PLATFORM = 0;
export const KEY_SLOT = "key";
export const PLATFORM_TZ = "Asia/Kolkata";

export async function platformPlaces(): Promise<TargetRow[]> {
  return (await targetRows(PLATFORM)).filter((r) => r.slot !== KEY_SLOT).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

export async function platformPassphrase(): Promise<string | null> {
  const row = (await targetRows(PLATFORM)).find((r) => r.slot === KEY_SLOT);
  if (!row?.passphraseSealed) return null;
  const { open } = await import("@/lib/db/secret-box");
  return open(row.passphraseSealed);
}

const destFor = (row: TargetRow) => destOf(PLATFORM, row.slot as Slot, row);

const cleanError = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/postgres(ql)?:\/\/\S+/g, "(database address)").replace(/(X-Amz-[A-Za-z]+=)[^&\s]+/g, "$1…").slice(0, 500);

/** One place: save, fetch back, open, and compare with what was dumped. */
async function saveTo(dest: BackupDest, key: string, body: Uint8Array, passphrase: string, sha256: string, counts: Record<string, number>): Promise<string> {
  await dest.put(key, body);
  const back = await dest.get(key);
  if (!back) throw new Error("Saved, but it couldn't be read back");
  const gz = await decryptBackup(back, passphrase);
  if ((await sha256Hex(gz)) !== sha256) throw new Error("The copy read back isn't the one that was saved");
  const res = compareCounts(counts, (await readBackup(gz)).counts);
  if (!res.ok) throw new Error(res.note);
  return res.note;
}

/** Make one platform backup now, in every place. Never throws: each place gets its own run row. */
export async function backupPlatform(o: { manual?: boolean; userId?: number } = {}): Promise<{ ok: boolean; copies: number; error?: string }> {
  const db = await getControlDb();
  const places = await platformPlaces();
  if (!places.length) return { ok: false, copies: 0, error: "No place to save it in" };
  const startedAt = new Date();
  const runs: Array<{ id: number; row: TargetRow }> = [];
  for (const row of places) {
    const [r] = await db.insert(s.backupRuns).values({ businessId: PLATFORM, status: "running", manual: !!o.manual, createdBy: o.userId, startedAt, target: row.slot }).returning({ id: s.backupRuns.id });
    runs.push({ id: r!.id, row });
  }
  const fail = async (id: number, row: TargetRow, error: string) => {
    await db.update(s.backupRuns).set({ status: "failed", error, targetRef: refOf(row), finishedAt: new Date() }).where(eq(s.backupRuns.id, id));
    await db.update(s.backupTargets).set({ lastError: error }).where(and(eq(s.backupTargets.businessId, PLATFORM), eq(s.backupTargets.slot, row.slot)));
  };
  let body: Uint8Array, passphrase: string, sha256: string, counts: Record<string, number>;
  try {
    const pass = await platformPassphrase();
    if (!pass) throw new Error("Set a passphrase first");
    passphrase = pass;
    const url = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL;
    if (!url) throw new Error("No database address");
    const gz = await dumpDatabase(url);
    counts = (await readBackup(gz)).counts;
    sha256 = await sha256Hex(gz);
    body = await encryptBackup(gz, passphrase);
  } catch (e) {
    const error = cleanError(e);
    for (const r of runs) await fail(r.id, r.row, error);
    return { ok: false, copies: 0, error };
  }
  // named for what it is wherever it is found: it opens only with the passphrase
  const key = `${backupKey(PLATFORM, startedAt).replace("business-0", "platform")}.enc`;
  let ok = 0, firstError: string | undefined;
  for (const { id, row } of runs) {
    try {
      const note = await saveTo(await destFor(row), key, body, passphrase, sha256, counts);
      await db.update(s.backupRuns).set({ status: "ok", key, bytes: body.length, targetRef: refOf(row), encrypted: true, sha256, counts, checkedAt: new Date(), checkOk: true, checkNote: note, finishedAt: new Date() }).where(eq(s.backupRuns.id, id));
      await db.update(s.backupTargets).set({ lastOkAt: new Date(), lastError: null }).where(and(eq(s.backupTargets.businessId, PLATFORM), eq(s.backupTargets.slot, row.slot)));
      ok++;
    } catch (e) {
      const error = cleanError(e);
      firstError ??= error;
      await fail(id, row, error);
    }
  }
  return { ok: ok === runs.length, copies: ok, error: firstError };
}

/** Old copies go (keep-days and monthly copies from Daily backups); the newest good copy of each place always stays. */
export async function prunePlatformBackups(): Promise<number> {
  const db = await getControlDb();
  const p = await backupPolicy(PLATFORM);
  const cutoff = new Date(Date.now() - p.keepDays * 86_400_000);
  const monthCutoff = new Date(Date.now() - p.keepMonthly * 31 * 86_400_000);
  const runs = await db.select().from(s.backupRuns).where(and(eq(s.backupRuns.businessId, PLATFORM), eq(s.backupRuns.status, "ok"))).orderBy(desc(s.backupRuns.startedAt));
  const places = await platformPlaces();
  const monthly = p.keepMonthly > 0 ? monthlyIds(runs, PLATFORM_TZ) : new Set<number>();
  const seen = new Set<string>();
  let n = 0;
  for (const r of runs) {
    const newest = !seen.has(r.target);
    seen.add(r.target);
    if (newest || r.startedAt >= cutoff || (monthly.has(r.id) && r.startedAt >= monthCutoff)) continue;
    const row = places.find((x) => x.slot === r.target && refOf(x) === r.targetRef);
    try { if (row && r.key) await (await destFor(row)).del(r.key); } catch (e) { console.error("[platform backup] delete", r.key, cleanError(e)); continue; }
    await db.update(s.backupRuns).set({ status: "deleted" }).where(eq(s.backupRuns.id, r.id));
    n++;
  }
  await db.update(s.backupRuns).set({ status: "failed", error: "Stopped before it finished (the server restarted?)", finishedAt: new Date() })
    .where(and(eq(s.backupRuns.businessId, PLATFORM), eq(s.backupRuns.status, "running"), lt(s.backupRuns.startedAt, new Date(Date.now() - 86_400_000))));
  await db.delete(s.backupRuns).where(and(eq(s.backupRuns.businessId, PLATFORM), inArray(s.backupRuns.status, ["failed", "deleted"]), lt(s.backupRuns.startedAt, cutoff)));
  return n;
}

/** The hourly job: makes today's copy once its time has come; a failure is tried again, up to three times. */
export async function platformBackupJob(job: { payload: unknown }) {
  const { manual, userId } = (job.payload ?? {}) as { manual?: boolean; userId?: number };
  if (!manual) {
    if (!(await platformPlaces()).length) return { done: true as const, result: { skipped: "no place set" } };
    const since = lastScheduled(new Date(), (await backupPolicy(PLATFORM)).runAt, PLATFORM_TZ);
    const done = await (await getControlDb()).select({ status: s.backupRuns.status }).from(s.backupRuns)
      .where(and(eq(s.backupRuns.businessId, PLATFORM), gte(s.backupRuns.startedAt, since)));
    const failed = done.filter((r) => r.status === "failed").length;
    const places = (await platformPlaces()).length;
    if (done.some((r) => r.status === "running") || (done.some((r) => r.status === "ok") && !failed) || failed >= 3 * places) return { done: true as const, result: { skipped: "done for today" } };
  }
  const result = await backupPlatform({ manual, userId });
  await prunePlatformBackups().catch(() => 0);
  return { done: true as const, result };
}

export async function queuePlatformBackupNow(userId: number) {
  await withBusiness(null, () => enqueue("backup_platform", { manual: true, userId }, { idempotencyKey: `backup_platform_now:${Math.floor(Date.now() / 600_000)}`, priority: 3 }));
}

export async function platformRuns(limit = 60) {
  return (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.businessId, PLATFORM), ne(s.backupRuns.status, "deleted"))).orderBy(desc(s.backupRuns.startedAt), s.backupRuns.target).limit(limit);
}

/** The stored file itself, still encrypted: it goes to the restore script as it is. */
export async function platformBackupFile(runId: number): Promise<{ name: string; body: Uint8Array } | null> {
  const [run] = await (await getControlDb()).select().from(s.backupRuns).where(and(eq(s.backupRuns.id, runId), eq(s.backupRuns.businessId, PLATFORM)));
  if (!run?.key || run.status !== "ok") return null;
  const row = (await platformPlaces()).find((x) => x.slot === run.target && refOf(x) === run.targetRef);
  const body = row ? await (await destFor(row)).get(run.key) : null;
  return body ? { name: run.key.split("/").pop()!, body } : null;
}
