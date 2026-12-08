import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * docs/38 — a shop PC's backups copied off the PC: a folder place and an S3 place (in-memory fake behind `fetch`);
 * each new backup copied to both, locked with the passphrase; no internet → the copy waits and only the newest goes
 * later; a place that refuses → failed with its reason; an unplugged folder waits; old copies are removed by keep time.
 */
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

const objects = new Map<string, Uint8Array>();
const deny = new Set<string>();
let offline = false;
async function fakeS3(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (offline) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  if (deny.has(u.host)) return new Response("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", { status: 403 });
  const k = `${u.host}${decodeURIComponent(u.pathname)}`;
  if (req.method === "PUT") { objects.set(k, new Uint8Array(await req.arrayBuffer())); return new Response(null, { status: 200 }); }
  if (req.method === "DELETE") { objects.delete(k); return new Response(null, { status: 204 }); }
  const got = objects.get(k);
  if (!got) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  return new Response(req.method === "HEAD" ? null : (got as BodyInit), { status: 200 });
}
const s3Keys = () => [...objects.keys()].filter((k) => !k.includes(".backup-check")).map((k) => k.split("/").pop()!).sort();

let cleanup: (() => Promise<void>) | null = null;
afterAll(async () => { vi.unstubAllGlobals(); await cleanup?.(); });

run("a shop PC's backups off the PC", () => {
  it("copies, waits for the internet, skips older ones, fails with a reason, and keeps by keep time", async () => {
    const name = `bo_pcbk_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_RUNTIME = "desktop";
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const work = mkdtempSync(path.join(tmpdir(), "pcbk-"));
    const pcDir = path.join(work, "pc"), usb = path.join(work, "usb");
    for (const d of [pcDir, usb]) mkdirSync(d);
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    cleanup = async () => { delete process.env.APP_RUNTIME; await sql.end({ timeout: 5 }); await admin.unsafe(`drop database if exists ${name} with (force)`); await admin.end({ timeout: 5 }); rmSync(work, { recursive: true, force: true }); };
    vi.stubGlobal("fetch", fakeS3);

    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const { getDb } = await import("../src/lib/db/client");
    const s = await import("../src/lib/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    const pb = await import("../src/lib/services/pc-backup");
    const { isEncryptedBackup, decryptBackup } = await import("../src/lib/files/backup-format");

    const [b] = await db.insert(s.businesses).values({ name: "Al Noor Grocery", timeZone: "Asia/Riyadh" }).returning();
    const bid = b!.id;
    let n = 0;
    const makeFile = (body?: string) => { n++; const f = path.join(pcDir, `billing-2026-12-0${n}-20-00.backup.gz`); writeFileSync(f, body ?? `backup ${n}`); return f; };
    const copies = async (fileId: number) => (await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, fileId))).sort((a, c) => a.placeId - c.placeId);
    const keep = { keepDays: 30, keepMonthly: 0 };

    // ── a backup with no place: only on the PC
    const f0 = await pb.recordBackupFile(bid, { path: makeFile(), kind: "daily" });
    expect(f0.copies).toBe(0);

    // ── two places: a folder (a USB drive) and Supabase (S3); a bad one isn't saved
    await expect(pb.savePlace(bid, { slot: 1, kind: "folder", folderPath: path.join(work, "nope"), ...keep }, 1)).rejects.toThrow(/isn't there/);
    await pb.savePlace(bid, { slot: 1, kind: "folder", folderPath: usb, ...keep }, 1);
    await expect(pb.savePlace(bid, { slot: 2, kind: "supabase", projectUrl: "https://example.com", bucket: "backups", accessKeyId: "AK", secret: "SK", ...keep }, 1)).rejects.toThrow(/project's address/);
    await pb.savePlace(bid, { slot: 2, kind: "supabase", projectUrl: "https://abcd1234.supabase.co", region: "ap-south-1", bucket: "backups", prefix: "shop-pc", accessKeyId: "AK", secret: "SK", ...keep }, 1);
    expect(readdirSync(usb)).toEqual([]); // the test file is gone again
    // a new place gets the newest backup straight away
    let r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 2, waiting: 0, failed: 0 });
    expect(readdirSync(usb)).toEqual(["billing-2026-12-01-20-00.backup.gz"]);
    expect(s3Keys()).toEqual(["billing-2026-12-01-20-00.backup.gz"]);
    expect([...objects.keys()].some((k) => k.startsWith("abcd1234.supabase.co/storage/v1/s3/backups/shop-pc/"))).toBe(true);

    // ── locked with a passphrase: the copies are encrypted, the PC's own file isn't
    const pass = await pb.setPassphrase(bid, { on: true }, 1);
    expect(pass).toMatch(/^[a-z0-9]{4}(-[a-z0-9]{4}){5}$/);
    const f1 = await pb.recordBackupFile(bid, { path: makeFile("the data"), kind: "manual" });
    r = await pb.runUploads(bid);
    expect(r.ok).toBe(2);
    const locked = readFileSync(path.join(usb, "billing-2026-12-02-20-00.backup.gz.locked"));
    expect(isEncryptedBackup(new Uint8Array(locked))).toBe(true);
    expect(new TextDecoder().decode(await decryptBackup(new Uint8Array(locked), pass!))).toBe("the data");
    expect((await copies(f1.id)).every((c) => c.status === "ok" && c.encrypted)).toBe(true);
    await pb.setPassphrase(bid, { on: false }, 1);

    // ── no internet: the folder copy goes, the Supabase copy waits (tried again in 5 minutes)
    offline = true;
    const f2 = await pb.recordBackupFile(bid, { path: makeFile(), kind: "daily" });
    r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 1, waiting: 1 });
    const [, waitingCopy] = await copies(f2.id);
    expect(waitingCopy).toMatchObject({ status: "waiting", offline: true, attempts: 1 });
    expect(waitingCopy!.nextTryAt!.getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
    // not tried again before its time
    r = await pb.runUploads(bid);
    expect(r.waiting).toBe(0);
    // a newer backup while still offline: the older waiting copy is skipped, the newest goes when the internet is back
    const f3 = await pb.recordBackupFile(bid, { path: makeFile(), kind: "daily" });
    expect((await copies(f2.id))[1]!.status).toBe("skipped");
    offline = false;
    r = await pb.runUploads(bid, new Date(Date.now() + 60 * 60_000));
    expect(r).toMatchObject({ ok: 2, waiting: 0 });
    expect((await copies(f3.id)).map((c) => c.status)).toEqual(["ok", "ok"]);
    expect(s3Keys()).not.toContain("billing-2026-12-03-20-00.backup.gz");
    expect(s3Keys()).toContain("billing-2026-12-04-20-00.backup.gz");

    // ── the USB drive unplugged: its copy waits; the store refusing: failed with the reason
    rmSync(usb, { recursive: true });
    deny.add("abcd1234.supabase.co");
    const f4 = await pb.recordBackupFile(bid, { path: makeFile(), kind: "daily" });
    r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 0, waiting: 1, failed: 1 });
    const [usbCopy, refused] = await copies(f4.id);
    expect(usbCopy).toMatchObject({ status: "waiting", offline: true });
    expect(usbCopy!.error).toMatch(/isn't there/);
    expect(refused).toMatchObject({ status: "failed", offline: false });
    expect(refused!.error).toMatch(/403 AccessDenied/);
    const view = await pb.backupView(bid);
    expect(view.places.map((p) => p.state)).toEqual(["waiting", "failed"]);
    // fixed: Try again
    mkdirSync(usb);
    deny.clear();
    await pb.retryCopy(bid, { copyId: refused!.id });
    await pb.retryCopy(bid, { placeId: usbCopy!.placeId });
    r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 2, failed: 0 });

    // ── keep time: a copy older than 30 days goes from the place; the newest always stays
    const [old] = await db.insert(s.pcBackupFiles).values({ businessId: bid, name: "billing-old.backup.gz", path: path.join(pcDir, "billing-old.backup.gz"), bytes: 3, sha256: "x", kind: "daily", madeAt: new Date(Date.now() - 60 * 86_400_000) }).returning();
    writeFileSync(path.join(usb, "billing-old.backup.gz"), "old");
    const [usbPlace] = await db.select().from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.slot, 1));
    await db.insert(s.pcBackupCopies).values({ fileId: old!.id, placeId: usbPlace!.id, status: "ok", key: "billing-old.backup.gz", doneAt: new Date() });
    await pb.runUploads(bid);
    expect(existsSync(path.join(usb, "billing-old.backup.gz"))).toBe(false);
    expect((await copies(old!.id))[0]!.status).toBe("deleted");

    // ── when: a set time, and the plan the shell reads
    await pb.saveTimes(bid, { runAt: "20:00", runAt2: null, onQuit: true }, 1);
    const [last] = await db.select().from(s.pcBackupFiles).orderBy(desc(s.pcBackupFiles.madeAt)).limit(1);
    const evening = new Date(last!.madeAt); // just made: not due until the next 20:00 Riyadh
    expect(await pb.backupPlan(bid, null, evening)).toEqual({ due: false, onQuit: true });
    expect((await pb.backupPlan(bid, null, new Date(evening.getTime() + 25 * 3_600_000))).due).toBe(true);
    await expect(pb.saveTimes(bid, { runAt: "25:00", runAt2: null, onQuit: false }, 1)).rejects.toThrow(/A time like/);

    // ── a restore's safety copy stays on the PC
    expect((await pb.recordBackupFile(bid, { path: makeFile(), kind: "restore" })).copies).toBe(0);
  }, 60_000);
});
