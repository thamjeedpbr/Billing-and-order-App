import "server-only";
import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { open, seal } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { makeStore, type S3Config } from "@/lib/files/drivers";
import { checkEndpoint } from "@/lib/files/config";
import { checkBackupStore, folderOf, makePassphrase, presetLabel } from "@/lib/files/backup-store";
import { encryptBackup, sha256Hex } from "@/lib/files/backup-format";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import {
  backupDue, copiesToDelete, copyKey, isOffline, MAX_FAILED_TRIES, nextTimeAt, retryAfterMinutes, RUN_AT_RE, supabaseEndpoint, supabaseProjectUrl,
} from "@/lib/desktop/pc-backup-rules";

/**
 * docs/38 — a shop PC's backups, copied off the PC. The desktop shell makes the file in the PC's backup folder
 * (desktop/src/backup.ts, as before) and tells the app server (`/api/hub/backup-made`); the server records it and copies
 * it to each place (Supabase, an S3-compatible store, a folder), locked with the passphrase when one is set. A copy that
 * can't reach its place waits and is tried again by the PC's cron (`/api/cron`, every 5 minutes); only the newest waiting
 * file goes when several piled up. Each place keeps its copies for keep-days, plus the first of each month for
 * keep-monthly months. Everything is in the PC's own database (LOCAL_TABLES).
 */

type Db = Awaited<ReturnType<typeof getDb>>;
type PlaceRow = typeof s.pcBackupPlaces.$inferSelect;
export type PlaceKind = "supabase" | "s3" | "folder";

const cleanError = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/(X-Amz-[A-Za-z]+=)[^&\s]+/g, "$1…").slice(0, 300);

async function timeZoneOf(db: Db, bid: number): Promise<string> {
  const [b] = await db.select({ tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid));
  return b?.tz || "Asia/Kolkata";
}

async function settingsOf(db: Db, bid: number) {
  const [r] = await db.select().from(s.pcBackupSettings).where(eq(s.pcBackupSettings.businessId, bid));
  return r ?? null;
}
const timesOf = (r: { runAt: string | null; runAt2: string | null } | null) => [r?.runAt, r?.runAt2].filter((t): t is string => !!t && RUN_AT_RE.test(t));

/** The business this PC keeps (a PC's database holds one; the shell's routes have no session). */
export async function pcBusinessId(): Promise<number | null> {
  const db = await getDb();
  const [b] = await db.select({ id: s.businesses.id }).from(s.businesses).orderBy(s.businesses.id).limit(1);
  return b?.id ?? null;
}

// ───────────────────────────── places ─────────────────────────────

/** What a place does with a file: save it, delete it, check it can. */
type PlaceIO = { put(key: string, data: Uint8Array): Promise<void>; del(key: string): Promise<void>; check(): Promise<void> };

async function s3Of(row: Pick<PlaceRow, "endpoint" | "region" | "bucket" | "accessKeyId" | "pathStyle">, secret: string): Promise<S3Config> {
  return { endpoint: row.endpoint ?? "", region: row.region || "auto", bucket: row.bucket ?? "", accessKeyId: row.accessKeyId ?? "", secret, pathStyle: row.pathStyle };
}

async function ioOf(bid: number, row: Pick<PlaceRow, "kind" | "endpoint" | "region" | "bucket" | "prefix" | "accessKeyId" | "pathStyle" | "folderPath" | "secretSealed">, secret?: string): Promise<PlaceIO> {
  if (row.kind === "folder") {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const dir = row.folderPath ?? "";
    const there = async () => {
      try { if ((await fs.stat(dir)).isDirectory()) return; } catch { /* below */ }
      throw Object.assign(new Error(`The folder ${dir} isn't there — is the USB drive or network folder connected?`), { code: "ENOENT_PLACE" });
    };
    return {
      async put(key, data) {
        await there();
        const file = path.join(dir, key);
        await fs.writeFile(`${file}.part`, data);
        await fs.rename(`${file}.part`, file);
      },
      async del(key) { await fs.rm(path.join(dir, key), { force: true }); },
      async check() {
        await there();
        const f = path.join(dir, `.quikpair-check-${Date.now()}`);
        await fs.writeFile(f, "check");
        await fs.rm(f, { force: true });
      },
    };
  }
  const key = secret ?? (row.secretSealed ? await open(row.secretSealed).catch(() => { throw new Error("This PC can't read the place's secret any more (restored from another PC?) — edit the place and enter it again"); }) : "");
  const c = await s3Of(row as PlaceRow, key);
  const store = makeStore({ kind: "s3", ...c });
  const folder = folderOf(row.prefix);
  return {
    put: (k, data) => store.put(folder, k, data, "application/octet-stream"),
    del: (k) => store.del(folder, k),
    check: () => checkBackupStore(bid, c, row.prefix),
  };
}

function placeLabel(p: Pick<PlaceRow, "kind" | "preset">) {
  return p.kind === "supabase" ? "Supabase" : p.kind === "folder" ? "Folder" : presetLabel(p.preset);
}
function placeDetail(p: Pick<PlaceRow, "kind" | "endpoint" | "bucket" | "prefix" | "folderPath">) {
  if (p.kind === "folder") return p.folderPath ?? "";
  const host = p.kind === "supabase" ? supabaseProjectUrl(p.endpoint).replace(/^https:\/\//, "") : (() => { try { return new URL(p.endpoint ?? "").host; } catch { return p.endpoint ?? ""; } })();
  return `${host} · ${p.bucket}/${folderOf(p.prefix)}`;
}

export type PlaceInput = {
  slot: number; kind: PlaceKind;
  preset?: string | null; endpoint?: string | null; projectUrl?: string | null; region?: string | null; bucket?: string | null; prefix?: string | null;
  accessKeyId?: string | null; secret?: string | null; pathStyle?: boolean; folderPath?: string | null;
  keepDays: number; keepMonthly: number;
};

/** The place's row from what was typed (a blank secret keeps the saved one). Throws AppError on a field. */
async function rowOf(bid: number, i: PlaceInput, existing: PlaceRow | undefined) {
  const t = (v: string | null | undefined) => (v ?? "").trim();
  if (i.kind === "folder") {
    const dir = t(i.folderPath);
    const path = await import("node:path");
    if (!dir || !path.isAbsolute(dir)) throw new AppError("Choose a folder", "folderPath");
    return { kind: i.kind, folderPath: dir, preset: null, endpoint: null, region: null, bucket: null, prefix: null, accessKeyId: null, secretSealed: null, pathStyle: true };
  }
  let endpoint: string, preset: string, pathStyle: boolean;
  if (i.kind === "supabase") {
    const e = supabaseEndpoint(t(i.projectUrl));
    if (!e) throw new AppError("The project's address, like https://abcd1234.supabase.co (Project Settings › API)", "projectUrl");
    endpoint = e; preset = "supabase"; pathStyle = true;
  } else {
    endpoint = t(i.endpoint).replace(/\/+$/, "");
    const bad = checkEndpoint(endpoint, true); // the shop's own network may hold its store (MinIO on the LAN)
    if (bad) throw new AppError(bad, "endpoint");
    preset = STORAGE_PRESETS.some((p) => p.key === i.preset) ? i.preset! : "other";
    pathStyle = i.pathStyle ?? true;
  }
  if (!t(i.bucket)) throw new AppError("The bucket's name", "bucket");
  if (!t(i.accessKeyId)) throw new AppError("The access key ID", "accessKeyId");
  const secret = t(i.secret);
  if (!secret && !existing?.secretSealed) throw new AppError("The secret", "secret");
  return {
    kind: i.kind, preset, endpoint, region: t(i.region) || "auto", bucket: t(i.bucket), prefix: t(i.prefix) || null, accessKeyId: t(i.accessKeyId),
    secretSealed: secret ? await seal(secret) : existing!.secretSealed, pathStyle, folderPath: null,
    _secret: secret || undefined,
  };
}

/** Write, read back and delete a small file there. Throws AppError with the reason. */
export async function testPlace(bid: number, i: PlaceInput) {
  const db = await getDb();
  const [existing] = await db.select().from(s.pcBackupPlaces).where(and(eq(s.pcBackupPlaces.businessId, bid), eq(s.pcBackupPlaces.slot, i.slot)));
  const { _secret, ...row } = await rowOf(bid, i, existing?.kind === i.kind ? existing : undefined);
  try { await (await ioOf(bid, row, _secret)).check(); } catch (e) { throw new AppError(cleanError(e)); }
}

/** Save a place (after the same check as Test: a place that can't take a file isn't saved). */
export async function savePlace(bid: number, i: PlaceInput, userId: number) {
  if (i.slot !== 1 && i.slot !== 2) throw new AppError("At most two places");
  const db = await getDb();
  const [existing] = await db.select().from(s.pcBackupPlaces).where(and(eq(s.pcBackupPlaces.businessId, bid), eq(s.pcBackupPlaces.slot, i.slot)));
  const { _secret, ...row } = await rowOf(bid, i, existing?.kind === i.kind ? existing : undefined);
  try { await (await ioOf(bid, row, _secret)).check(); } catch (e) { throw new AppError(`Not saved — ${cleanError(e)}`); }
  const values = { ...row, keepDays: i.keepDays, keepMonthly: i.keepMonthly, lastError: null, updatedBy: userId, updatedAt: new Date() };
  const changed = !existing || existing.kind !== row.kind || existing.endpoint !== row.endpoint || existing.bucket !== row.bucket || existing.prefix !== row.prefix || existing.folderPath !== row.folderPath;
  if (existing && changed) await db.delete(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.id, existing.id)); // a new place: its copies start over
  const id = existing && !changed
    ? (await db.update(s.pcBackupPlaces).set(values).where(eq(s.pcBackupPlaces.id, existing.id)).returning({ id: s.pcBackupPlaces.id }))[0]!.id
    : (await db.insert(s.pcBackupPlaces).values({ businessId: bid, slot: i.slot, ...values }).returning({ id: s.pcBackupPlaces.id }))[0]!.id;
  // a new place gets the newest backup straight away
  if (existing?.id !== id) {
    const [last] = await db.select({ id: s.pcBackupFiles.id }).from(s.pcBackupFiles).where(and(eq(s.pcBackupFiles.businessId, bid), ne(s.pcBackupFiles.kind, "restore"))).orderBy(desc(s.pcBackupFiles.madeAt)).limit(1);
    if (last) await db.insert(s.pcBackupCopies).values({ fileId: last.id, placeId: id, status: "waiting", nextTryAt: new Date() });
  }
}

/** Remove a place. Its copies already made stay where they are. */
export async function removePlace(bid: number, slot: number) {
  const db = await getDb();
  await db.delete(s.pcBackupPlaces).where(and(eq(s.pcBackupPlaces.businessId, bid), eq(s.pcBackupPlaces.slot, slot)));
}

// ───────────────────────────── settings ─────────────────────────────

export async function saveTimes(bid: number, v: { runAt: string | null; runAt2: string | null; onQuit: boolean }, userId: number) {
  for (const [k, t] of [["runAt", v.runAt], ["runAt2", v.runAt2]] as const) if (t && !RUN_AT_RE.test(t)) throw new AppError("A time like 20:00", k);
  const runAt = v.runAt || v.runAt2 || null;
  const runAt2 = v.runAt && v.runAt2 && v.runAt2 !== v.runAt ? v.runAt2 : null;
  const values = { runAt, runAt2, onQuit: v.onQuit, updatedBy: userId, updatedAt: new Date() };
  await (await getDb()).insert(s.pcBackupSettings).values({ businessId: bid, ...values }).onConflictDoUpdate({ target: s.pcBackupSettings.businessId, set: values });
}

/** Lock copies with a passphrase (null = stop locking). A made-up one is returned to be shown once. */
export async function setPassphrase(bid: number, v: { on: boolean; own?: string | null }, userId: number): Promise<string | null> {
  let pass: string | null = null;
  if (v.on) {
    pass = (v.own ?? "").trim() || makePassphrase();
    if (pass.length < 12) throw new AppError("At least 12 letters and digits — or leave it empty for one made for you", "own");
  }
  const values = { passphraseSealed: pass ? await seal(pass) : null, passphraseSetAt: pass ? new Date() : null, updatedBy: userId, updatedAt: new Date() };
  await (await getDb()).insert(s.pcBackupSettings).values({ businessId: bid, ...values }).onConflictDoUpdate({ target: s.pcBackupSettings.businessId, set: values });
  return pass;
}

// ───────────────────────────── the desktop shell ─────────────────────────────

/** For the shell (every couple of minutes): is a backup due, and should one be made when the app closes? */
export async function backupPlan(bid: number, shellLast: Date | null, now = new Date()) {
  const db = await getDb();
  const [st, tz, [f]] = await Promise.all([
    settingsOf(db, bid), timeZoneOf(db, bid),
    db.select({ at: s.pcBackupFiles.madeAt }).from(s.pcBackupFiles).where(and(eq(s.pcBackupFiles.businessId, bid), ne(s.pcBackupFiles.kind, "restore"))).orderBy(desc(s.pcBackupFiles.madeAt)).limit(1),
  ]);
  const last = [shellLast, f?.at ?? null].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return { due: backupDue({ times: timesOf(st), timeZone: tz, last, now }), onQuit: !!st?.onQuit };
}

/**
 * The shell made a backup file: record it and queue a copy for each place (a restore's safety copy stays on the PC).
 * Copies of older files still waiting for a place are skipped: the newest goes instead.
 */
export async function recordBackupFile(bid: number, v: { path: string; kind: "daily" | "manual" | "quit" | "restore" }) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const data = new Uint8Array(await fs.readFile(v.path));
  const db = await getDb();
  const [file] = await db.insert(s.pcBackupFiles).values({ businessId: bid, name: path.basename(v.path), path: v.path, bytes: data.length, sha256: await sha256Hex(data), kind: v.kind }).returning({ id: s.pcBackupFiles.id });
  if (v.kind === "restore") return { id: file!.id, copies: 0 };
  const places = await db.select({ id: s.pcBackupPlaces.id }).from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid));
  if (!places.length) return { id: file!.id, copies: 0 };
  await db.update(s.pcBackupCopies).set({ status: "skipped", error: "A newer backup went instead", nextTryAt: null })
    .where(and(inArray(s.pcBackupCopies.placeId, places.map((p) => p.id)), inArray(s.pcBackupCopies.status, ["waiting", "failed"])));
  await db.insert(s.pcBackupCopies).values(places.map((p) => ({ fileId: file!.id, placeId: p.id, status: "waiting" as const, nextTryAt: new Date() })));
  return { id: file!.id, copies: places.length };
}

// ───────────────────────────── copying ─────────────────────────────

const BUDGET_MS = 4 * 60_000;

/** Take the next copy that is due for a place (one caller at a time gets it). */
async function claim(db: Db, placeId: number, now: Date) {
  const rows = await db.$client<{ id: string }[]>`update pc_backup_copies set status = 'uploading', started_at = now()
    where id = (select c.id from pc_backup_copies c join pc_backup_files f on f.id = c.file_id
      where c.place_id = ${placeId} and c.status in ('waiting', 'failed') and c.next_try_at <= ${now.toISOString()}::timestamptz
      order by f.made_at desc limit 1 for update of c skip locked)
    returning id::text`;
  const id = rows[0]?.id;
  return id ? Number(id) : null;
}

/**
 * Copy what is due to each place (cron every 5 minutes, and straight after a backup). Never throws: each copy ends ok,
 * waiting (couldn't reach the place: tried again in 5, 15, 30, then every 60 minutes) or failed (the place said no:
 * hourly, until someone fixes it or 24 tries).
 */
export async function runUploads(bid: number, now = new Date()) {
  const db = await getDb();
  const start = Date.now();
  // a copy cut off by a restart is tried again
  await db.update(s.pcBackupCopies).set({ status: "waiting" }).where(and(eq(s.pcBackupCopies.status, "uploading"), lt(s.pcBackupCopies.startedAt, new Date(now.getTime() - 30 * 60_000))));
  const places = await db.select().from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid)).orderBy(s.pcBackupPlaces.slot);
  if (!places.length) return { ok: 0, waiting: 0, failed: 0 };
  const [st, tz] = await Promise.all([settingsOf(db, bid), timeZoneOf(db, bid)]);
  let pass: string | null = null, passError: string | null = null;
  if (st?.passphraseSealed) { try { pass = await open(st.passphraseSealed); } catch { passError = "This PC can't read the backup passphrase (restored from another PC?) — set the passphrase again"; } }
  const fs = await import("node:fs/promises");
  const out = { ok: 0, waiting: 0, failed: 0 };
  for (const place of places) {
    let io: PlaceIO | null = null;
    for (let id = await claim(db, place.id, now); id; id = Date.now() - start < BUDGET_MS ? await claim(db, place.id, now) : null) {
      const [c] = await db.select({ copy: s.pcBackupCopies, file: s.pcBackupFiles }).from(s.pcBackupCopies).innerJoin(s.pcBackupFiles, eq(s.pcBackupFiles.id, s.pcBackupCopies.fileId)).where(eq(s.pcBackupCopies.id, id));
      if (!c) continue;
      const attempts = c.copy.attempts + 1;
      try {
        if (passError) throw new Error(passError);
        let data: Uint8Array;
        try { data = new Uint8Array(await fs.readFile(c.file.path)); } catch { throw new Error("The file isn't in this PC's backup folder any more (only the newest 14 are kept there)"); }
        if ((await sha256Hex(data)) !== c.file.sha256) throw new Error("The file in the backup folder has changed since it was made — it isn't copied");
        const body = pass ? await encryptBackup(data, pass) : data;
        const key = copyKey(c.file.name, !!pass);
        io ??= await ioOf(bid, place);
        await io.put(key, body);
        await db.update(s.pcBackupCopies).set({ status: "ok", offline: false, key, bytes: body.length, encrypted: !!pass, attempts, error: null, nextTryAt: null, doneAt: new Date() }).where(eq(s.pcBackupCopies.id, id));
        await db.update(s.pcBackupPlaces).set({ lastOkAt: new Date(), lastTryAt: new Date(), lastError: null }).where(eq(s.pcBackupPlaces.id, place.id));
        out.ok++;
      } catch (e) {
        const offline = isOffline(e) || (e as { code?: string }).code === "ENOENT_PLACE";
        const gone = /isn't in this PC's backup folder|has changed since/.test(cleanError(e));
        const error = offline ? (place.kind === "folder" ? cleanError(e) : "No internet, or the place can't be reached right now") : cleanError(e);
        const stop = gone || (!offline && attempts >= MAX_FAILED_TRIES);
        await db.update(s.pcBackupCopies).set({
          status: offline ? "waiting" : "failed", offline, attempts, error,
          nextTryAt: stop ? null : new Date(Date.now() + retryAfterMinutes(attempts, offline) * 60_000),
        }).where(eq(s.pcBackupCopies.id, id));
        await db.update(s.pcBackupPlaces).set({ lastTryAt: new Date(), lastError: error }).where(eq(s.pcBackupPlaces.id, place.id));
        if (offline) { out.waiting++; break; } // the place can't be reached: nothing else for it now
        out.failed++;
      }
    }
    await prunePlace(db, place, tz).catch((e) => console.error("[pc-backup] prune", place.id, cleanError(e)));
  }
  return out;
}

/** Delete a place's copies past their keep time (see copiesToDelete). */
async function prunePlace(db: Db, place: PlaceRow, tz: string) {
  const ok = await db.select({ id: s.pcBackupCopies.id, key: s.pcBackupCopies.key, madeAt: s.pcBackupFiles.madeAt }).from(s.pcBackupCopies)
    .innerJoin(s.pcBackupFiles, eq(s.pcBackupFiles.id, s.pcBackupCopies.fileId)).where(and(eq(s.pcBackupCopies.placeId, place.id), eq(s.pcBackupCopies.status, "ok")));
  const drop = new Set(copiesToDelete(ok, place.keepDays, place.keepMonthly, tz));
  if (!drop.size) return;
  const io = await ioOf(place.businessId, place);
  for (const c of ok) {
    if (!drop.has(c.id)) continue;
    if (c.key) await io.del(c.key);
    await db.update(s.pcBackupCopies).set({ status: "deleted" }).where(eq(s.pcBackupCopies.id, c.id));
  }
}

/** Try a copy again now (or every copy of a place that is waiting). */
export async function retryCopy(bid: number, v: { copyId?: number; placeId?: number }) {
  const db = await getDb();
  const places = (await db.select({ id: s.pcBackupPlaces.id }).from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid))).map((p) => p.id);
  if (!places.length) return;
  const mine = inArray(s.pcBackupCopies.placeId, places);
  if (v.copyId) await db.update(s.pcBackupCopies).set({ status: "waiting", attempts: 0, nextTryAt: new Date() }).where(and(mine, eq(s.pcBackupCopies.id, v.copyId), inArray(s.pcBackupCopies.status, ["waiting", "failed", "skipped"])));
  else if (v.placeId) await db.update(s.pcBackupCopies).set({ nextTryAt: new Date() }).where(and(mine, eq(s.pcBackupCopies.placeId, v.placeId), inArray(s.pcBackupCopies.status, ["waiting", "failed"])));
}

// ───────────────────────────── screens ─────────────────────────────

export type CopyView = { id: number; status: string; offline: boolean; error: string | null; doneAt: Date | null; nextTryAt: Date | null; encrypted: boolean };
export type PlaceView = {
  id: number; slot: number; kind: PlaceKind; label: string; detail: string; keepDays: number; keepMonthly: number;
  lastOkAt: Date | null; lastTryAt: Date | null; lastError: string | null; state: "ok" | "waiting" | "failed" | "none"; pending: number; nextTryAt: Date | null;
  form: { preset: string | null; projectUrl: string | null; endpoint: string | null; region: string | null; bucket: string | null; prefix: string | null; accessKeyId: string | null; pathStyle: boolean; folderPath: string | null };
};
export type FileView = { id: number; name: string; bytes: number; kind: string; madeAt: Date; onPc: boolean; copies: Record<number, CopyView> };

export async function backupView(bid: number) {
  const db = await getDb();
  const [st, tz, places, files] = await Promise.all([
    settingsOf(db, bid), timeZoneOf(db, bid),
    db.select().from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid)).orderBy(s.pcBackupPlaces.slot),
    db.select().from(s.pcBackupFiles).where(eq(s.pcBackupFiles.businessId, bid)).orderBy(desc(s.pcBackupFiles.madeAt)).limit(30),
  ]);
  const copies = files.length ? await db.select().from(s.pcBackupCopies).where(inArray(s.pcBackupCopies.fileId, files.map((f) => f.id))) : [];
  const pend = places.length ? await db.select({ placeId: s.pcBackupCopies.placeId, n: sql<number>`count(*)::int`, next: sql<Date | null>`min(${s.pcBackupCopies.nextTryAt})` })
    .from(s.pcBackupCopies).where(and(inArray(s.pcBackupCopies.placeId, places.map((p) => p.id)), inArray(s.pcBackupCopies.status, ["waiting", "failed", "uploading"]))).groupBy(s.pcBackupCopies.placeId) : [];
  const fs = await import("node:fs/promises");
  const onPc = await Promise.all(files.map((f) => fs.access(f.path).then(() => true, () => false)));
  const placeViews: PlaceView[] = places.map((p) => {
    const pe = pend.find((x) => x.placeId === p.id);
    const anyFailed = copies.some((c) => c.placeId === p.id && c.status === "failed");
    return {
      id: p.id, slot: p.slot, kind: p.kind, label: placeLabel(p), detail: placeDetail(p), keepDays: p.keepDays, keepMonthly: p.keepMonthly,
      lastOkAt: p.lastOkAt, lastTryAt: p.lastTryAt, lastError: p.lastError, pending: pe?.n ?? 0, nextTryAt: pe?.next ? new Date(pe.next) : null,
      state: anyFailed ? "failed" : pe?.n ? "waiting" : p.lastOkAt ? "ok" : "none",
      form: { preset: p.preset, projectUrl: p.kind === "supabase" ? supabaseProjectUrl(p.endpoint) : null, endpoint: p.endpoint, region: p.region, bucket: p.bucket, prefix: p.prefix, accessKeyId: p.accessKeyId, pathStyle: p.pathStyle, folderPath: p.folderPath },
    };
  });
  const fileViews: FileView[] = files.map((f, i) => ({
    id: f.id, name: f.name, bytes: f.bytes, kind: f.kind, madeAt: f.madeAt, onPc: onPc[i]!,
    copies: Object.fromEntries(copies.filter((c) => c.fileId === f.id).map((c) => [c.placeId, { id: c.id, status: c.status, offline: c.offline, error: c.error, doneAt: c.doneAt, nextTryAt: c.nextTryAt, encrypted: c.encrypted }])),
  }));
  const times = timesOf(st);
  const lastFile = files.find((f) => f.kind !== "restore") ?? null;
  const offPcAt = placeViews.map((p) => p.lastOkAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return {
    timeZone: tz, runAt: st?.runAt ?? null, runAt2: st?.runAt2 ?? null, onQuit: !!st?.onQuit,
    locked: !!st?.passphraseSealed, passphraseSetAt: st?.passphraseSetAt ?? null,
    next: nextTimeAt(new Date(), times, tz), lastAt: lastFile?.madeAt ?? null, offPcAt,
    places: placeViews, files: fileViews, at: Date.now(),
  };
}

/** For Settings › Shop PC: when a copy last left this PC, and whether any place is set up. */
export async function offPcState(bid: number): Promise<{ places: number; lastOkAt: Date | null }> {
  const db = await getDb();
  const [r] = await db.select({ n: sql<number>`count(*)::int`, at: sql<Date | null>`max(${s.pcBackupPlaces.lastOkAt})` }).from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid));
  return { places: r?.n ?? 0, lastOkAt: r?.at ? new Date(r.at) : null };
}

