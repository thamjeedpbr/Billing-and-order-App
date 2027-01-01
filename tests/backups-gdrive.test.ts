import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";

/**
 * docs/31 §A4 — a second backup copy in a Google Drive: sign-in, a copy saved and checked back, keep times, a removed
 * sign-in failing only that copy, and encryption. Google (and the first store, an S3) are in-memory fakes behind `fetch`.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: 1 }, business: null }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

type F = { id: string; name: string; parents: string[]; folder: boolean; tag: string; body: Uint8Array };
const files = new Map<string, F>();
const sessions = new Map<string, { name: string; parents: string[]; tag: string }>();
const s3 = new Map<string, Uint8Array>();
let revoked = false, n = 0;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

async function fake(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  if (u.host === "oauth2.googleapis.com") {
    if (revoked) return json({ error: "invalid_grant" }, 400);
    return json({ access_token: "at", refresh_token: "rt", scope: "https://www.googleapis.com/auth/drive.file" });
  }
  if (u.host === "session.example") {
    const meta = sessions.get(u.pathname)!;
    const id = `f${++n}`;
    files.set(id, { id, folder: false, body: new Uint8Array(await req.arrayBuffer()), ...meta });
    return json({ id });
  }
  if (u.host === "www.googleapis.com") {
    if (u.pathname === "/drive/v3/about") return json({ user: { emailAddress: "amit@example.com" }, storageQuota: { usage: "1", limit: "100" } });
    if (u.pathname === "/upload/drive/v3/files") {
      const m = (await req.json()) as { name: string; parents: string[]; appProperties: { qp: string } };
      const at = `/s${++n}`;
      sessions.set(at, { name: m.name, parents: m.parents, tag: m.appProperties.qp });
      return new Response(null, { status: 200, headers: { location: `https://session.example${at}` } });
    }
    if (u.pathname === "/drive/v3/files" && req.method === "POST") {
      const m = (await req.json()) as { name: string; parents?: string[]; appProperties: { qp: string } };
      const id = `d${++n}`;
      files.set(id, { id, name: m.name, parents: m.parents ?? [], folder: true, tag: m.appProperties.qp, body: new Uint8Array() });
      return json({ id, name: m.name });
    }
    if (u.pathname === "/drive/v3/files") {
      const q = u.searchParams.get("q") ?? "";
      const name = /name='([^']*)'/.exec(q)?.[1], tag = /value='([^']*)'/.exec(q)?.[1], parent = /'([^']+)' in parents/.exec(q)?.[1];
      return json({ files: [...files.values()].filter((f) => (!name || f.name === name) && (!tag || f.tag === tag) && (!parent || f.parents.includes(parent))).map((f) => ({ id: f.id, name: f.name })) });
    }
    const id = decodeURIComponent(u.pathname.split("/").pop()!);
    const f = files.get(id);
    if (!f) return json({ error: { message: "not found" } }, 404);
    if (req.method === "DELETE") { files.delete(id); return new Response(null, { status: 204 }); }
    if (u.searchParams.get("alt") === "media") return new Response(f.body as BodyInit);
    return json({ id, trashed: false });
  }
  // the first copy's S3
  const k = `${u.host}${decodeURIComponent(u.pathname)}`;
  if (req.method === "PUT") { s3.set(k, new Uint8Array(await req.arrayBuffer())); return new Response(null); }
  if (req.method === "DELETE") { s3.delete(k); return new Response(null, { status: 204 }); }
  const got = s3.get(k);
  return got ? new Response(got as BodyInit) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
}

let cleanup: (() => Promise<void>) | null = null;
afterAll(async () => { vi.unstubAllGlobals(); await cleanup?.(); });

run("a second copy in Google Drive", () => {
  it("signs in, saves and checks copies, and fails only itself when access is removed", async () => {
    const name = `bo_gd_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    process.env.GDRIVE_WEB_CLIENT_ID = "web.apps.googleusercontent.com";
    process.env.GDRIVE_WEB_CLIENT_SECRET = "s3cret";
    process.env.APP_URL = "https://erp.example.com";
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    cleanup = async () => { await sql.end({ timeout: 5 }); await admin.unsafe(`drop database if exists ${name} with (force)`); await admin.end({ timeout: 5 }); };
    vi.stubGlobal("fetch", fake);

    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const { getControlDb } = await import("../src/lib/db/client");
    const s = await import("../src/lib/db/schema");
    const db = await getControlDb();
    const bk = await import("../src/lib/services/backups");
    const adminSvc = await import("../src/lib/services/storage-backup-admin");
    const gd = await import("../src/lib/files/gdrive-connect");
    const [b] = await db.insert(s.businesses).values({ name: "Smart Service", timeZone: "Africa/Lagos" }).returning();
    const bid = b!.id;
    const first = await adminSvc.adminSaveBackupTarget({ businessId: bid, slot: "primary", mode: "s3", preset: "r2", endpoint: "https://one.r2.example.com", bucket: "smart-bk", prefix: "", region: "auto", accessKeyId: "AKID", secret: "SECRET", pathStyle: true, encrypt: false });
    expect(first).toMatchObject({ ok: true });

    // not offered without a sign-in
    expect((await adminSvc.adminSaveBackupTarget({ businessId: bid, slot: "secondary", mode: "gdrive", encrypt: false })).ok).toBe(false);

    const link = new URL(await gd.gdriveSignInUrl({ bid, uid: 1, by: "admin" }, "http://ignored"));
    expect(link.searchParams.get("redirect_uri")).toBe("https://erp.example.com/api/backups/google/callback");
    const st = await gd.readConnectState(link.searchParams.get("state")!);
    expect(st?.bid).toBe(bid);
    expect(await gd.readConnectState("nonsense")).toBeNull();
    expect(await gd.connectGdrive(st!, "code", "http://ignored")).toBe("amit@example.com");
    expect([...files.values()].map((f) => f.name).sort()).toEqual(["Quikpair backups", `Smart Service #${bid}`]);

    const made = await bk.backupBusiness(bid);
    expect(made).toMatchObject({ ok: true, copies: 2 });
    const runs = () => bk.backupRunsOf(bid);
    const second = (await runs()).find((r) => r.target === "secondary")!;
    expect(second.targetRef).toMatch(/^gdrive:/);
    expect(await bk.checkBackupRun(second.id)).toMatchObject({ ok: true });
    expect((await adminSvc.adminBackupDownload({ runId: second.id }))).toMatchObject({ ok: true, data: { url: `/api/admin/backups/${second.id}` } });

    // encryption is switched on afterwards; the sign-in stays
    const enc = await adminSvc.adminSaveBackupTarget({ businessId: bid, slot: "secondary", mode: "gdrive", encrypt: true });
    expect(enc.ok).toBe(true);
    const view = await adminSvc.adminStorageBackupView(bid);
    expect(view.targets[1]).toMatchObject({ mode: "gdrive", encrypted: true, accessKeyId: "amit@example.com" });

    // access removed at Google: the first copy still works
    revoked = true;
    const failed = await bk.backupBusiness(bid);
    expect(failed).toMatchObject({ ok: false, copies: 1 });
    expect(failed.error).toContain("sign in to Google Drive again");
  });
});
