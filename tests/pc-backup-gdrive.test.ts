import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { authUrl, CHUNK, Drive, gdriveClient, knowsClient, pkce, rangeEnd } from "../src/lib/desktop/gdrive";

/**
 * docs/38 §5c (DB2) — Google Drive for a shop PC's backups, against a fake Google behind `fetch`: sign in (PKCE, the
 * state checked, only from the PC itself), the app's folder made once and found again, copies uploaded in pieces (a
 * dropped piece continues where Google has it), the account's space read, old copies deleted by keep time, Google busy
 * → the copy waits, Drive full / access removed → failed with the reason, Disconnect revokes the access.
 */
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

// ───────────── a fake Google ─────────────
type GFile = { id: string; name: string; parents: string[]; folder: boolean; tag?: string; trashed: boolean; data: Uint8Array };
const g = {
  files: new Map<string, GFile>(), sessions: new Map<string, { tag?: string; name: string; parents: string[]; total: number; got: Uint8Array[]; bytes: number }>(),
  challenge: "", codes: new Set(["good-code"]), refresh: new Set<string>(), revoked: new Set<string>(),
  mode: { full: false, busy: false, dropPieces: 0, offline: false }, n: 0, puts: 0,
};
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const gErr = (status: number, reason: string) => json({ error: { code: status, message: reason, errors: [{ reason }] } }, status);
const s256 = async (v: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const qName = (q: string) => /name='((?:\\'|[^'])*)'/.exec(q)?.[1]?.replace(/\\'/g, "'");

async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  if (g.mode.offline) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  if (u.host === "oauth2.googleapis.com" && u.pathname === "/token") {
    const p = new URLSearchParams(await req.text());
    if (p.get("client_id") === "unknown.apps.googleusercontent.com") return json({ error: "invalid_client", error_description: "Unauthorized" }, 401);
    if (p.get("grant_type") === "authorization_code") {
      if (!g.codes.has(p.get("code")!) || (await s256(p.get("code_verifier")!)) !== g.challenge || !p.get("redirect_uri")?.startsWith("http://127.0.0.1:")) return json({ error: "invalid_grant" }, 400);
      g.codes.delete(p.get("code")!);
      const rt = `rt-${++g.n}`; g.refresh.add(rt);
      return json({ access_token: `at-${rt}`, refresh_token: rt, scope: "https://www.googleapis.com/auth/drive.file", expires_in: 3599 });
    }
    const rt = p.get("refresh_token")!;
    if (!g.refresh.has(rt) || g.revoked.has(rt)) return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
    return json({ access_token: `at-${rt}`, expires_in: 3599 });
  }
  if (u.host === "oauth2.googleapis.com" && u.pathname === "/revoke") { g.revoked.add(u.searchParams.get("token")!); return new Response(null, { status: 200 }); }
  const auth = req.headers.get("authorization") ?? "";
  if (u.host === "www.googleapis.com") {
    const rt = auth.replace("Bearer at-", "");
    if (!g.refresh.has(rt) || g.revoked.has(rt)) return gErr(401, "authError");
    if (g.mode.busy) return gErr(503, "backendError");
    if (u.pathname === "/drive/v3/about") return json({ user: { emailAddress: "owner@example.com" }, storageQuota: { limit: String(15 * 2 ** 30), usage: String([...g.files.values()].reduce((a, f) => a + f.data.length, 0)) } });
    if (u.pathname === "/drive/v3/files" && req.method === "GET") {
      const q = u.searchParams.get("q") ?? "";
      const tag = /value='([^']+)'/.exec(q)?.[1];
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const name = q.includes("appProperties") ? undefined : qName(q);
      const hits = [...g.files.values()].filter((f) => !f.trashed && (!tag || f.tag === tag) && (!parent || f.parents.includes(parent)) && (!name || f.name === name) && (q.includes("google-apps.folder") ? f.folder : true));
      return json({ files: hits.map((f) => ({ id: f.id, name: f.name, parents: f.parents, size: String(f.data.length) })) });
    }
    if (u.pathname === "/drive/v3/files" && req.method === "POST") {
      const b = (await req.json()) as { name: string; parents?: string[]; appProperties?: { qp?: string } };
      const id = `f${++g.n}`; g.files.set(id, { id, name: b.name, parents: b.parents ?? [], folder: true, tag: b.appProperties?.qp, trashed: false, data: new Uint8Array() });
      return json({ id, name: b.name });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (m) {
      const f = g.files.get(decodeURIComponent(m[1]!));
      if (!f) return gErr(404, "notFound");
      if (req.method === "DELETE") { g.files.delete(f.id); return new Response(null, { status: 204 }); }
      if (u.searchParams.get("alt") === "media") return new Response(f.data as BodyInit, { status: 200 });
      return json({ id: f.id, trashed: f.trashed });
    }
    if (u.pathname === "/upload/drive/v3/files" && u.searchParams.get("uploadType") === "resumable") {
      if (g.mode.full) return gErr(403, "storageQuotaExceeded");
      const b = (await req.json()) as { name: string; parents: string[]; appProperties?: { qp?: string } };
      const sid = `s${++g.n}`; g.sessions.set(sid, { tag: b.appProperties?.qp, name: b.name, parents: b.parents, total: Number(req.headers.get("x-upload-content-length")), got: [], bytes: 0 });
      return json({}, 200, { location: `https://upload.fake/${sid}` });
    }
  }
  if (u.host === "upload.fake") {
    const sess = g.sessions.get(u.pathname.slice(1))!;
    const range = req.headers.get("content-range") ?? "";
    const has = () => (sess.bytes ? { range: `bytes=0-${sess.bytes - 1}` } : ({} as Record<string, string>));
    if (range.startsWith("bytes */")) return new Response(null, { status: 308, headers: has() });
    g.puts++;
    if (g.mode.dropPieces > 0 && sess.bytes > 0) { g.mode.dropPieces--; throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }
    const [, a] = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)!.map(Number) as [number, number];
    const body = new Uint8Array(await req.arrayBuffer());
    if (a !== sess.bytes) return new Response(null, { status: 308, headers: has() });
    sess.got.push(body); sess.bytes += body.length;
    if (sess.bytes < sess.total) return new Response(null, { status: 308, headers: has() });
    const data = new Uint8Array(sess.total); let o = 0; for (const c of sess.got) { data.set(c, o); o += c.length; }
    const id = `f${++g.n}`; g.files.set(id, { id, name: sess.name, parents: sess.parents, tag: sess.tag, folder: false, trashed: false, data });
    return json({ id });
  }
  return new Response("unexpected " + req.url, { status: 599 });
}
const driveNames = () => [...g.files.values()].filter((f) => !f.folder).map((f) => f.name).sort();

describe("Google Drive pieces", () => {
  it("PKCE, the sign-in address, and Google's received range", async () => {
    const p = await pkce();
    expect(p.verifier.length).toBeGreaterThanOrEqual(43);
    expect(await s256(p.verifier)).toBe(p.challenge);
    const u = new URL(authUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:3017/api/hub/gdrive", challenge: p.challenge, state: p.state }));
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(rangeEnd("bytes=0-1048575")).toBe(1048576);
    expect(rangeEnd(null)).toBe(0);
  });

  it("takes the client Quikpair sent to this PC, on the next use; and checks one with Google", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gd-"));
    const was = { dir: process.env.DESKTOP_DATA_DIR, id: process.env.GDRIVE_CLIENT_ID };
    try {
      process.env.DESKTOP_DATA_DIR = dir; delete process.env.GDRIVE_CLIENT_ID;
      expect(gdriveClient()).toBeNull();
      writeFileSync(path.join(dir, "gdrive-client.json"), JSON.stringify({ id: "new.apps.googleusercontent.com", secret: "x" }));
      expect(gdriveClient()).toEqual({ id: "new.apps.googleusercontent.com", secret: "x" });
      vi.stubGlobal("fetch", fakeGoogle);
      expect(await knowsClient({ id: "new.apps.googleusercontent.com", secret: "x" })).toEqual({ ok: true });
      expect(await knowsClient({ id: "unknown.apps.googleusercontent.com", secret: "x" })).toMatchObject({ ok: false });
    } finally {
      if (was.dir) process.env.DESKTOP_DATA_DIR = was.dir; else delete process.env.DESKTOP_DATA_DIR;
      if (was.id) process.env.GDRIVE_CLIENT_ID = was.id;
      vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uploads a big file in pieces and continues after a dropped piece", async () => {
    vi.stubGlobal("fetch", fakeGoogle);
    g.refresh.add("rt-x");
    const d = new Drive({ id: "cid", secret: "" }, "rt-x");
    const folder = await d.ensureFolder("Al Noor Grocery");
    expect(folder.name).toBe("Quikpair backups / Al Noor Grocery");
    expect((await d.ensureFolder("Al Noor Grocery")).id).toBe(folder.id); // found again, not made twice
    await d.upload(folder.id, "probe", new Uint8Array([7])); // one piece
    const data = new Uint8Array(CHUNK * 2 + 1234).map((_, i) => i % 251);
    g.mode.dropPieces = 1; g.puts = 0;
    const id = await d.upload(folder.id, "big.backup.gz", data);
    expect(g.puts).toBe(4); // 3 pieces + the one that dropped
    expect(Buffer.from(g.files.get(id)!.data).equals(Buffer.from(data))).toBe(true);
    // the same name again replaces the old one
    await d.upload(folder.id, "big.backup.gz", new Uint8Array([1, 2, 3]));
    expect((await d.idsOf(folder.id, "big.backup.gz")).length).toBe(1);
    g.files.clear(); g.refresh.clear(); vi.unstubAllGlobals();
  }, 30_000);
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
let cleanup: (() => Promise<void>) | null = null;
afterAll(async () => { vi.unstubAllGlobals(); await cleanup?.(); });

run("a shop PC's backups to Google Drive", () => {
  it("signs in, copies, keeps by keep time, waits when Google is busy, fails with the reason, and disconnects", async () => {
    const name = `bo_pcgd_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_RUNTIME = "desktop";
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    process.env.GDRIVE_CLIENT_ID = "cid.apps.googleusercontent.com";
    process.env.GDRIVE_CLIENT_SECRET = "not-a-secret";
    const work = mkdtempSync(path.join(tmpdir(), "pcgd-"));
    const pcDir = path.join(work, "pc"); mkdirSync(pcDir);
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    cleanup = async () => { delete process.env.APP_RUNTIME; delete process.env.GDRIVE_CLIENT_ID; await sql.end({ timeout: 5 }); await admin.unsafe(`drop database if exists ${name} with (force)`); await admin.end({ timeout: 5 }); rmSync(work, { recursive: true, force: true }); };
    vi.stubGlobal("fetch", fakeGoogle);

    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const { getDb } = await import("../src/lib/db/client");
    const s = await import("../src/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const pb = await import("../src/lib/services/pc-backup");
    const [b] = await db.insert(s.businesses).values({ name: "Al Noor Grocery", timeZone: "Asia/Riyadh" }).returning();
    const bid = b!.id;
    let n = 0;
    const makeFile = (day: number) => { n++; const f = path.join(pcDir, `billing-2026-12-${String(day).padStart(2, "0")}-20-00.backup.gz`); writeFileSync(f, gzipSync(`backup ${n}`)); return f; };
    const keep = { keepDays: 7, keepMonthly: 0 };
    const place = async () => (await db.select().from(s.pcBackupPlaces).where(eq(s.pcBackupPlaces.businessId, bid)))[0]!;

    await pb.recordBackupFile(bid, { path: makeFile(1), kind: "daily" });

    // ── not before signing in; never from another device on the Wi-Fi
    await expect(pb.savePlace(bid, { slot: 1, kind: "gdrive", ...keep }, 1)).rejects.toThrow(/Sign in with Google first/);
    await expect(pb.startGdriveSignIn(bid, { slot: 1, origin: "http://192.168.1.20:3017" })).rejects.toThrow(/shop PC itself/);

    // ── sign in: Google's page, then the browser comes back with the code
    const to = new URL(await pb.startGdriveSignIn(bid, { slot: 1, origin: "http://127.0.0.1:3017" }));
    g.challenge = to.searchParams.get("code_challenge")!;
    expect(to.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:3017/api/hub/gdrive");
    expect(await pb.gdriveSignInState(bid)).toEqual({ state: "waiting", slot: 1 });
    expect((await pb.finishGdriveSignIn(bid, { state: "forged", code: "good-code", error: null })).ok).toBe(false); // a wrong state is refused
    const done = await pb.finishGdriveSignIn(bid, { state: to.searchParams.get("state"), code: "good-code", error: null });
    expect(done).toMatchObject({ ok: true });
    expect(await pb.gdriveSignInState(bid)).toMatchObject({ state: "done", slot: 1, email: "owner@example.com", folder: "Quikpair backups / Al Noor Grocery" });
    expect(driveNames()).toEqual([]); // the test file is gone again
    expect((await pb.finishGdriveSignIn(bid, { state: to.searchParams.get("state"), code: "good-code", error: null })).ok).toBe(false); // used once

    await pb.savePlace(bid, { slot: 1, kind: "gdrive", ...keep }, 1);
    expect(await pb.gdriveSignInState(bid)).toEqual({ state: "none" });
    let p = await place();
    expect(p).toMatchObject({ kind: "gdrive", gdriveAccount: "owner@example.com", gdriveFolderName: "Quikpair backups / Al Noor Grocery" });
    expect(p.secretSealed).not.toContain("rt-"); // sealed

    // ── the newest backup goes straight away; the space is read
    let r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 1, waiting: 0, failed: 0 });
    expect(driveNames()).toEqual(["billing-2026-12-01-20-00.backup.gz"]);
    p = await place();
    expect(p.quotaUsed).toBeGreaterThan(0);
    expect(p.quotaLimit).toBe(15 * 2 ** 30);
    const view = await pb.backupView(bid);
    expect(view.gdrive).toBe(true);
    expect(view.places[0]).toMatchObject({ label: "Google Drive", detail: "owner@example.com · Quikpair backups / Al Noor Grocery", drive: { account: "owner@example.com" } });

    // ── someone deleted the folder in Drive: it is made again
    for (const f of [...g.files.values()]) if (f.folder && f.tag === "business") g.files.delete(f.id);
    await pb.recordBackupFile(bid, { path: makeFile(2), kind: "daily" });
    expect((await pb.runUploads(bid)).ok).toBe(1);
    expect((await place()).gdriveFolderId).not.toBe(p.gdriveFolderId);

    // ── Google busy: the copy waits (like no internet); then goes
    g.mode.busy = true;
    const f3 = await pb.recordBackupFile(bid, { path: makeFile(3), kind: "daily" });
    r = await pb.runUploads(bid);
    expect(r).toMatchObject({ ok: 0, waiting: 1 });
    let [c] = await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, f3.id));
    expect(c).toMatchObject({ status: "waiting", offline: true, error: expect.stringMatching(/Google is busy/) });
    g.mode.busy = false;
    await pb.retryCopy(bid, { copyId: c!.id });
    expect((await pb.runUploads(bid)).ok).toBe(1);

    // ── keep 7 days: an old copy is deleted from Drive
    await db.update(s.pcBackupFiles).set({ madeAt: new Date(Date.now() - 20 * 86_400_000) }).where(eq(s.pcBackupFiles.name, "billing-2026-12-02-20-00.backup.gz"));
    await pb.recordBackupFile(bid, { path: makeFile(4), kind: "daily" });
    await pb.runUploads(bid);
    expect(driveNames()).not.toContain("billing-2026-12-02-20-00.backup.gz");
    expect(driveNames()).toContain("billing-2026-12-04-20-00.backup.gz");

    // ── Drive full: failed, with what to do
    g.mode.full = true;
    const f5 = await pb.recordBackupFile(bid, { path: makeFile(5), kind: "daily" });
    r = await pb.runUploads(bid);
    expect(r.failed).toBe(1);
    [c] = await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, f5.id));
    expect(c).toMatchObject({ status: "failed", error: expect.stringMatching(/Google Drive is full/) });
    g.mode.full = false;

    // ── access removed at Google: failed, "sign in again"
    const rt = [...g.refresh][0]!;
    g.revoked.add(rt);
    const f6 = await pb.recordBackupFile(bid, { path: makeFile(6), kind: "daily" });
    await pb.runUploads(bid);
    [c] = await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, f6.id));
    expect(c).toMatchObject({ status: "failed", error: expect.stringMatching(/sign in to Google Drive again/) });

    // ── sign in again (same account, same folder): the place stays, copies go again
    g.codes.add("good-code");
    const again = new URL(await pb.startGdriveSignIn(bid, { slot: 1, origin: "http://localhost:3017" }));
    g.challenge = again.searchParams.get("code_challenge")!;
    expect((await pb.finishGdriveSignIn(bid, { state: again.searchParams.get("state"), code: "good-code", error: null })).ok).toBe(true);
    const before = (await place()).id;
    await pb.savePlace(bid, { slot: 1, kind: "gdrive", keepDays: 30, keepMonthly: 12 }, 1);
    expect((await place()).id).toBe(before);
    await pb.retryCopy(bid, { copyId: c!.id });
    expect((await pb.runUploads(bid)).ok).toBe(1);
    expect(driveNames()).toContain("billing-2026-12-06-20-00.backup.gz");

    // ── signing in again while the old access still works, then closing without saving or saving: nothing is revoked —
    //    Google would end the account's other sign-ins too, and the place would stop copying
    const revokedBefore = g.revoked.size;
    for (const save of [false, true]) {
      g.codes.add("good-code");
      const u2 = new URL(await pb.startGdriveSignIn(bid, { slot: 1, origin: "http://127.0.0.1:3017" }));
      g.challenge = u2.searchParams.get("code_challenge")!;
      expect((await pb.finishGdriveSignIn(bid, { state: u2.searchParams.get("state"), code: "good-code", error: null })).ok).toBe(true);
      if (save) await pb.savePlace(bid, { slot: 1, kind: "gdrive", keepDays: 30, keepMonthly: 12 }, 1); else await pb.cancelGdriveSignIn(bid);
    }
    expect(g.revoked.size).toBe(revokedBefore);

    // ── restore: a copy comes back from Drive into the restore folder; a locked one stays locked until the shell opens it
    process.env.DESKTOP_DATA_DIR = work;
    const [okCopy] = await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, f6.id));
    const back = await pb.fetchCopy(bid, okCopy!.id);
    expect(path.dirname(back)).toBe(path.join(work, "restore"));
    expect(gunzipSync(readFileSync(back)).toString()).toBe("backup 6");
    await expect(pb.fetchCopy(bid + 1, okCopy!.id)).rejects.toThrow(/isn't there/);
    const pass = await pb.setPassphrase(bid, { on: true }, 1);
    const f7 = await pb.recordBackupFile(bid, { path: makeFile(7), kind: "daily" });
    await pb.runUploads(bid);
    const [lockedCopy] = await db.select().from(s.pcBackupCopies).where(eq(s.pcBackupCopies.fileId, f7.id));
    const locked = await pb.fetchCopy(bid, lockedCopy!.id);
    expect(locked).toMatch(/\.locked$/);
    const { unlock } = await import("../scripts/desktop-boot");
    await expect(unlock(locked, path.join(work, "open.gz"), "wrong passphrase")).rejects.toThrow(/Wrong passphrase/);
    await unlock(locked, path.join(work, "open.gz"), pass!);
    expect(gunzipSync(readFileSync(path.join(work, "open.gz"))).toString()).toBe("backup 7");

    // ── a new PC with no shop yet: sign in, see the shop's backups, fetch one
    const pr = await import("../src/lib/services/pc-restore");
    await expect(pr.restoreShops()).rejects.toThrow(/Sign in with Google first/);
    await expect(pr.startRestoreSignIn("http://192.168.1.20:3017")).rejects.toThrow(/shop PC itself/);
    g.codes.add("good-code");
    const u3 = new URL(await pr.startRestoreSignIn("http://127.0.0.1:3017"));
    g.challenge = u3.searchParams.get("code_challenge")!;
    expect((await pr.finishRestoreSignIn({ state: "forged", code: "good-code", error: null })).ok).toBe(false);
    expect((await pr.finishRestoreSignIn({ state: u3.searchParams.get("state"), code: "good-code", error: null })).ok).toBe(true);
    expect((await pr.finishRestoreSignIn({ state: u3.searchParams.get("state"), code: "good-code", error: null })).ok).toBe(false); // used once
    expect(pr.restoreSignInState()).toEqual({ state: "done", email: "owner@example.com" });
    const shops = await pr.restoreShops();
    expect(shops.map((x) => x.name)).toEqual(["Al Noor Grocery"]);
    expect(shops[0]!.files[0]).toMatchObject({ name: "billing-2026-12-07-20-00.backup.gz.locked", locked: true, at: "2026-12-07T20:00:00.000Z" });
    const six = shops[0]!.files.find((x) => x.name === "billing-2026-12-06-20-00.backup.gz")!;
    expect(gunzipSync(readFileSync(await pr.fetchRestoreFile(six.id))).toString()).toBe("backup 6");
    await expect(pr.fetchRestoreFile("someone-elses-file")).rejects.toThrow(/isn't in Google Drive/);
    delete process.env.DESKTOP_DATA_DIR;

    // ── a sign-in the user cancelled at Google
    const c2 = new URL(await pb.startGdriveSignIn(bid, { slot: 1, origin: "http://127.0.0.1:3017" }));
    expect(await pb.finishGdriveSignIn(bid, { state: c2.searchParams.get("state"), code: null, error: "access_denied" })).toMatchObject({ ok: false, message: expect.stringMatching(/not allowed/) });
    expect(await pb.gdriveSignInState(bid)).toMatchObject({ state: "error" });
    await pb.cancelGdriveSignIn(bid);

    // ── Disconnect: the place goes and its access is revoked at Google; the copies stay in Drive
    const { open } = await import("../src/lib/db/secret-box");
    const live = await open((await place()).secretSealed!);
    await pb.removePlace(bid, 1);
    expect(g.revoked.has(live)).toBe(true);
    expect(await place()).toBeUndefined();
    expect(driveNames().length).toBeGreaterThan(0);
  }, 60_000);
});
