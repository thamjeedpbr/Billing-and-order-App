import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";

/**
 * docs/31 §A2 — backups to destinations set by Super admin: a store of its own plus an encrypted second copy, made
 * once and saved to both; each copy checked back from its store; a damaged copy, a failing second store, a replaced
 * store, keep times with monthly copies, and the hourly schedule. S3 is an in-memory fake behind `fetch`.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: 1 }, business: null }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const DAY = 86_400_000;

/** An S3 that keeps objects in a map by URL path; `deny` makes a host answer 403. */
const objects = new Map<string, Uint8Array>();
const deny = new Set<string>();
async function fakeS3(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  if (deny.has(u.host)) return new Response("<Error><Code>SignatureDoesNotMatch</Code><Message>bad key</Message></Error>", { status: 403 });
  const k = `${u.host}${decodeURIComponent(u.pathname)}`;
  if (req.method === "PUT") { objects.set(k, new Uint8Array(await req.arrayBuffer())); return new Response(null, { status: 200 }); }
  if (req.method === "DELETE") { objects.delete(k); return new Response(null, { status: 204 }); }
  const got = objects.get(k);
  if (!got) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  return new Response(req.method === "HEAD" ? null : (got as BodyInit), { status: 200, headers: { "content-type": "application/octet-stream" } });
}

let cleanup: (() => Promise<void>) | null = null;
afterAll(async () => { vi.unstubAllGlobals(); await cleanup?.(); });

run("backups to Super admin's destinations", () => {
  it("saves one backup in both places, checks them, and keeps the right copies", async () => {
    const name = `bo_bk_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    cleanup = async () => { await sql.end({ timeout: 5 }); await admin.unsafe(`drop database if exists ${name} with (force)`); await admin.end({ timeout: 5 }); };
    vi.stubGlobal("fetch", fakeS3);

    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const { getControlDb } = await import("../src/lib/db/client");
    const s = await import("../src/lib/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const db = await getControlDb();
    const bk = await import("../src/lib/services/backups");
    const adminSvc = await import("../src/lib/services/storage-backup-admin");
    const { isEncryptedBackup } = await import("../src/lib/files/backup-format");

    const [b] = await db.insert(s.businesses).values({ name: "Rahman Supermarket", timeZone: "Asia/Kolkata" }).returning();
    await db.insert(s.contacts).values({ businessId: b!.id, kind: "customer", displayName: "Asha", mobile: "9876543210" } as never);
    const bid = b!.id;

    // ── Super admin sets the destinations: a store of its own, and an encrypted second copy (passphrase made here)
    const common = { businessId: bid, region: "auto", accessKeyId: "AKID", secret: "SECRET", pathStyle: true };
    const r1 = await adminSvc.adminSaveBackupTarget({ ...common, slot: "primary", mode: "s3", preset: "r2", endpoint: "https://one.r2.example.com", bucket: "rahman-bk", prefix: "", encrypt: false });
    expect(r1.ok).toBe(true);
    const bad = await adminSvc.adminSaveBackupTarget({ ...common, slot: "secondary", mode: "files", encrypt: false });
    expect(bad.ok).toBe(false);
    const short = await adminSvc.adminSaveBackupTarget({ ...common, slot: "secondary", mode: "s3", preset: "b2", endpoint: "https://two.b2.example.com", bucket: "rahman-off", prefix: "quikpair", encrypt: true, passphrase: "short" });
    expect(short.ok).toBe(false);
    const r2 = await adminSvc.adminSaveBackupTarget({ ...common, slot: "secondary", mode: "s3", preset: "b2", endpoint: "https://two.b2.example.com", bucket: "rahman-off", prefix: "quikpair", encrypt: true });
    expect(r2.ok && r2.data.passphrase).toMatch(/^[a-z0-9]{4}(-[a-z0-9]{4}){5}$/);
    // the test files written on save are gone again
    expect([...objects.keys()].filter((k) => k.includes(".backup-check"))).toEqual([]);

    // ── one backup, two copies
    const made = await bk.backupBusiness(bid);
    expect(made).toMatchObject({ ok: true, copies: 2 });
    const runs = await db.select().from(s.backupRuns).where(eq(s.backupRuns.businessId, bid));
    expect(runs.map((r) => [r.target, r.status, r.encrypted]).sort()).toEqual([["primary", "ok", false], ["secondary", "ok", true]]);
    expect(runs[0]!.counts?.contacts).toBe(1);
    const keys = [...objects.keys()];
    const onPrimary = keys.find((k) => k.startsWith("one.r2.example.com/rahman-bk/quikpair-backups/"))!;
    const onSecond = keys.find((k) => k.startsWith("two.b2.example.com/rahman-off/quikpair/"))!;
    expect(onPrimary).toMatch(new RegExp(`/${bid}/backups/business-${bid}-\\d{8}-\\d{4}\\.backup\\.gz$`));
    expect(isEncryptedBackup(objects.get(onSecond)!)).toBe(true);
    expect(isEncryptedBackup(objects.get(onPrimary)!)).toBe(false);

    // ── each copy checks out from its own store (the encrypted one opened with the sealed passphrase)
    for (const r of runs) expect(await bk.checkBackupRun(r.id)).toMatchObject({ ok: true });
    // a damaged copy doesn't
    const p = runs.find((r) => r.target === "primary")!;
    const bytes = objects.get(onPrimary)!; bytes[bytes.length - 20] = bytes[bytes.length - 20]! ^ 0xff;
    expect((await bk.checkBackupRun(p.id)).ok).toBe(false);

    // ── the second store refuses: the first copy still works, and the failure is on the destination
    deny.add("two.b2.example.com");
    const partial = await bk.backupBusiness(bid, { manual: true });
    expect(partial).toMatchObject({ ok: false, copies: 1 });
    expect(partial.error).toContain("SignatureDoesNotMatch");
    const [t2] = await db.select().from(s.backupTargets).where(and(eq(s.backupTargets.businessId, bid), eq(s.backupTargets.slot, "secondary")));
    expect(t2!.lastError).toContain("SignatureDoesNotMatch");
    deny.clear();

    // ── the second store is replaced: copies made in the old one are no longer read from here
    const r3 = await adminSvc.adminSaveBackupTarget({ ...common, secret: null, slot: "secondary", mode: "s3", preset: "b2", endpoint: "https://two.b2.example.com", bucket: "rahman-new", prefix: "quikpair", encrypt: true });
    expect(r3.ok).toBe(true);
    const s1 = runs.find((r) => r.target === "secondary")!;
    expect((await bk.checkBackupRun(s1.id)).note).toMatch(/replaced/);
    const view = await adminSvc.adminStorageBackupView(bid);
    expect(view.runs.find((r) => r.id === s1.id)!.elsewhere).toBe(true);
    expect(view.targets.map((t) => [t.slot, t.encrypted])).toEqual([["primary", false], ["secondary", true]]);

    // ── keep times: 7 days, plus the first copy of each month for 3 months; the newest of each destination always stays
    await bk.setBackupSettings(bid, { keepDays: 7, keepMonthly: 3 }, 1);
    const old = async (daysAgo: number, target = "primary") => (await db.insert(s.backupRuns).values({
      businessId: bid, status: "ok", target, targetRef: "s3:one.r2.example.com/rahman-bk/quikpair-backups", key: `${bid}/backups/old-${daysAgo}.backup.gz`, startedAt: new Date(Date.now() - daysAgo * DAY),
    }).returning())[0]!.id;
    const monthAgo = new Date(Date.now() - 40 * DAY);
    const firstOfMonth = new Date(Date.UTC(monthAgo.getUTCFullYear(), monthAgo.getUTCMonth(), 2, 0, 0));
    const firstId = (await db.insert(s.backupRuns).values({ businessId: bid, status: "ok", target: "primary", targetRef: "s3:one.r2.example.com/rahman-bk/quikpair-backups", key: `${bid}/backups/first.backup.gz`, startedAt: firstOfMonth }).returning())[0]!.id;
    const later = await old(Math.round((Date.now() - firstOfMonth.getTime()) / DAY) - 3);
    const ancient = await old(200);
    await bk.pruneBackups(bid);
    const status = async (id: number) => (await db.select({ st: s.backupRuns.status }).from(s.backupRuns).where(eq(s.backupRuns.id, id)))[0]?.st ?? "gone";
    expect(await status(firstId)).toBe("ok");     // monthly copy, within 3 months
    expect(await status(later)).toMatch(/deleted|gone/);
    expect(await status(ancient)).toMatch(/deleted|gone/);
    expect(await status(p.id)).toBe("ok");        // within 7 days

    // ── the hourly job: nothing is due again today once a good copy exists since the business's time
    await bk.setBackupSettings(bid, { runAt: "00:00" }, 1);
    const before = (await db.select().from(s.backupRuns).where(eq(s.backupRuns.businessId, bid))).length;
    await bk.backupDailyJob({ progress: {} });
    expect((await db.select().from(s.backupRuns).where(eq(s.backupRuns.businessId, bid))).length).toBe(before);

    // ── the overview row for Super admin › Storage
    const rows = await adminSvc.storageBackupOverview();
    expect(rows.find((r) => r.id === bid)).toMatchObject({ backups: "Cloudflare R2 + Backblaze B2", encrypted: true, secondary: true, keep: "7 d + 3 m" });
  }, 60_000);
});
