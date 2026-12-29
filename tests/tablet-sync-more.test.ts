import "../src/lib/env/load";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import type { Session } from "../src/lib/auth/session";

/**
 * The tablet in cloud sync (docs/24 §3.3f) beyond the happy path of tablet-sync.test.ts — the packed host as the Android
 * app starts it, against the website's own licensing and sync services behind HTTP:
 *   - a bill made on the tablet goes up under its series; a second tablet gets S2 and the bills of both;
 *   - a customer edited on two tablets while one was cut off waits for a person (sync_reviews);
 *   - a tablet started again with no internet opens at once, bills, and sends the bill when the internet is back;
 *   - a tablet blocked on the website stops syncing and turns read-only; an expired licence turns it read-only;
 *   - a tablet set up on its own before it was activated says so (ownData) and, cleared as the app clears it,
 *     downloads the business.
 * Needs `pnpm build:android` and TEST_DATABASE_URL; skipped otherwise.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
// a bill is saved on the TABLET's database (h.tx); everything else here is the website's
vi.mock("@/lib/db/client", async (orig) => {
  const m = await orig<typeof import("../src/lib/db/client")>();
  return { ...m, getDb: async (...a: Parameters<typeof m.getDb>) => (h.tx ? h.tx : m.getDb(...a)) as never };
});
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const payload = path.join(process.cwd(), "android", "offline", "payload");
const built = fs.existsSync(path.join(payload, "host.cjs")) && fs.existsSync(path.join(payload, "app", "server.js"));
const run = url && built ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer(); s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v) || Date.now() > end) return v; await sleep(500); }
}

type Host = { child: ChildProcess; lines: string[]; ready: Promise<Record<string, unknown>>; exit: Promise<number | null> };
function spawnHost(env: Record<string, string>): Host {
  const child = spawn(process.execPath, ["host.cjs"], { cwd: payload, stdio: ["pipe", "pipe", "pipe"], env: env as unknown as NodeJS.ProcessEnv });
  const lines: string[] = [];
  let buf = "";
  const ready = new Promise<Record<string, unknown>>((res, rej) => {
    const take = (d: Buffer) => {
      buf += d.toString();
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        lines.push(line);
        if (line.startsWith('{"ready"')) res(JSON.parse(line) as Record<string, unknown>);
      }
    };
    child.stdout!.on("data", take); child.stderr!.on("data", take);
    child.once("exit", (code) => rej(new Error(`the host stopped (code ${code}):\n${lines.slice(-10).join("\n")}`)));
  });
  ready.catch(() => {});
  return { child, lines, ready, exit: new Promise((r) => child.once("exit", (c) => r(c))) };
}

run("tablet in cloud sync — bills, two tablets, offline start, blocked, expired, own data", () => {
  const stamp = Date.now();
  const webName = `bo_tweb2_${stamp}`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tsm-"));
  const hosts: Host[] = [];
  const socks: postgres.Sql[] = [];
  let site: http.Server | null = null;
  let web: postgres.Sql;
  const admin = postgres(url ?? "postgres://x@127.0.0.1:1/x", { max: 1, onnotice: () => {} });
  /** tokens the "website" doesn't answer (that tablet's internet is cut) */
  const cut = new Set<string>();
  let appUrl = "", publicKey = "", key = "", bizId = 0, prodId = "", variUid = "", ashaUid = "";
  const ownerEmail = `owner-${stamp}@example.test`, ownerAuth = crypto.randomUUID();

  type Tablet = { name: string; data: string; machine: string; token: string; node: string; port: number; env: Record<string, string>; host: Host | null; sql: postgres.Sql | null };
  const tablets: Record<string, Tablet> = {};

  const activate = async (name: string, machine: string) => {
    const r = await (await fetch(`${appUrl}/api/licence/activate`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "key", key, machineHash: machine, name, platform: "android", appVersion: "0.1.0" }) })).json() as { ok: boolean; licence: string; token: string; nodeCode: string; error?: string };
    expect(r.ok, r.error).toBe(true);
    return r;
  };
  const envFor = (data: string, port: number, cloud?: { token: string; machine: string }) => ({
    PATH: process.env.PATH ?? "", HOME: data, TMPDIR: os.tmpdir(), TABLET_DATA_DIR: data, TABLET_SERVER_DIR: payload, PORT: String(port), HOSTNAME: "127.0.0.1",
    TABLET_PARENT_PIPE: "1", TABLET_APP_VERSION: "0.1.0",
    ...(cloud ? { DESKTOP_APP_URL: appUrl, DESKTOP_DEVICE_TOKEN: cloud.token, LICENCE_PUBLIC_KEY: publicKey, DESKTOP_MACHINE_HASH: cloud.machine } : {}),
  });
  /** A tablet activated with the key, as Activation.kt leaves it: licence in data/, token handed over at start. */
  const newTablet = async (name: string, machine: string): Promise<Tablet> => {
    const data = fs.mkdtempSync(path.join(root, "t-"));
    const act = await activate(name, machine);
    fs.writeFileSync(path.join(data, "licence.txt"), act.licence);
    const port = await freePort();
    const t: Tablet = { name, data, machine, token: act.token, node: act.nodeCode, port, env: envFor(data, port, { token: act.token, machine }), host: null, sql: null };
    tablets[name] = t;
    return t;
  };
  const startTablet = async (t: Tablet) => {
    t.host = spawnHost(t.env); hosts.push(t.host);
    const r = await t.host.ready;
    if (!t.sql) { t.sql = postgres("postgres://postgres:postgres@localhost/postgres", { path: path.join(t.data, "run", "pg.sock"), max: 1, prepare: false, onnotice: () => {} }); socks.push(t.sql); }
    return r;
  };
  const kill = async (t: Tablet) => { await t.sql?.end(); t.sql = null; t.host!.child.kill("SIGKILL"); await t.host!.exit; };
  const secretOf = (t: Tablet) => JSON.parse(fs.readFileSync(path.join(t.data, "secret"), "utf8")) as { app: string; job: string };
  /** One sync run now (what the host does by itself every few seconds / every minute) — waits while one is running. */
  const syncNow = async (t: Tablet) => {
    for (;;) {
      const r = await (await fetch(`http://127.0.0.1:${t.port}/api/sync/run`, { method: "POST", headers: { Authorization: `Bearer ${secretOf(t).job}`, "Content-Type": "application/json" },
        body: JSON.stringify({ appUrl, token: t.token }) })).json() as { ok: boolean; busy?: boolean; error?: string; pulled?: number; pushed?: number };
      if (!r.busy) return r;
      await sleep(300);
    }
  };
  /** A bill on the tablet through the app's own bill code (saveSaleTx), on the tablet's database. */
  const bill = async (t: Tablet, qty: number) => {
    const { saveSaleTx, saleSchema } = await import("../src/lib/services/sale-post");
    const { PERMISSIONS } = await import("../src/lib/auth/permissions");
    const schema = await import("../src/lib/db/schema");
    const db = drizzle(t.sql!, { schema, casing: "snake_case" });
    return db.transaction(async (tx) => {
      h.tx = tx;
      try {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const user = (await tx.query.users.findFirst())!;
        // on the transaction: the tablet's database is one session, a second query outside it would wait for ever
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where deleted_at is null order by id limit 1`);
        const [v] = await tx.execute<{ id: number }>(sql`select id from variations where uid = ${variUid}`);
        const [pm] = await tx.execute<{ id: number }>(sql`select id from payment_methods where kind <> 'credit' order by id limit 1`);
        h.session = { user: { ...user, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        return await saveSaleTx(tx as never, h.session as Session, saleSchema.parse({ status: "final", subType: "pos", contactId: null, locationId: Number(loc!.id), docDate: null, clientKey: crypto.randomUUID(),
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 60, priceMode: "inclusive" }], payments: [{ paymentMethodId: Number(pm!.id), amount: qty * 60 }] }));
      } finally { h.tx = null; h.session = null; }
    });
  };
  /** The page a signed-in owner sees on the tablet (the session cookie the tablet's sign-in would set). */
  const page = async (t: Tablet, p = "/dashboard") => {
    const { issueSessionToken, SESSION_COOKIE } = await import("../src/lib/desktop/local-auth");
    const before = process.env.APP_SECRET;
    process.env.APP_SECRET = secretOf(t).app;
    try {
      const cookie = `${SESSION_COOKIE}=${await issueSessionToken(ownerAuth)}`;
      const r = await fetch(`http://127.0.0.1:${t.port}${p}`, { headers: { cookie }, redirect: "manual" });
      return { status: r.status, location: r.headers.get("location"), html: await r.text() };
    } finally { if (before === undefined) delete process.env.APP_SECRET; else process.env.APP_SECRET = before; }
  };
  const webStock = async () => Number((await web<{ q: string }[]>`select coalesce(sum(qty_on_hand), 0)::text as q from stock_levels where variation_id = (select id from variations where uid = ${variUid})`)[0]!.q);

  beforeAll(async () => {
    // ---- the website: a business with Rice in stock (40), a customer, a plan with cloud sync, an activation key
    await admin.unsafe(`create database ${webName}`);
    process.env.DATABASE_URL = dbUrl(webName);
    process.env.DATABASE_DIRECT_URL = dbUrl(webName);
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
    web = postgres(dbUrl(webName), { max: 2, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
    const { getControlDb } = await import("../src/lib/db/client");
    const lic = await import("../src/lib/services/licensing");
    const { syncPull, syncPush } = await import("../src/lib/services/sync");
    const s = await import("../src/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    await migrateDatabase(web);
    const db = await getControlDb();
    await seedPermissionRegistry(db as never);
    const [biz] = await db.insert(s.businesses).values({ name: "Cloud Shop" }).returning();
    bizId = biz!.id;
    await provisionBusiness(db as never, bizId);
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Counter" }).returning();
    const [role] = await web<{ id: number }[]>`select id from roles where business_id = ${bizId} order by id limit 1`;
    const [owner] = await db.insert(s.users).values({ authUserId: ownerAuth, businessId: bizId, username: "owner", email: ownerEmail, firstName: "O" }).returning();
    if (role) await web`insert into user_roles (user_id, role_id) values (${owner!.id}, ${role.id}) on conflict do nothing`.catch(() => {});
    const [unit] = await db.select({ id: s.units.id }).from(s.units).where(eq(s.units.businessId, bizId)).limit(1);
    const [prod] = await web<{ id: string }[]>`insert into products (business_id, name, sku, unit_id) values (${bizId}, 'Rice 1kg', 'R1', ${unit!.id}) returning id::text`;
    prodId = prod!.id;
    const [vari] = await web<{ id: string; uid: string }[]>`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bizId}, ${prodId}, 'R1', 60) returning id::text, uid::text`;
    variUid = vari!.uid;
    // opening stock through the stock engine (ledger + FIFO layer), as the website's opening-stock screen does it
    const { receiveStock } = await import("../src/lib/services/stock");
    await db.transaction(async (tx) => {
      const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${`os-${stamp}`}, ${bizId}, ${loc!.id}, 'opening_stock', 'final', now(), ${owner!.id}) returning id`);
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${prodId}, ${vari!.id}, 40) returning id`);
      await receiveStock(tx as never, { businessId: bizId, locationId: loc!.id, variationId: Number(vari!.id), productId: Number(prodId), createdBy: owner!.id, type: "opening", qty: 40, unitCost: 30, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), batch: { expiryDate: null } });
    });
    const [asha] = await web<{ uid: string }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${bizId}, 'customer', 'Asha', ${`+4477${String(stamp).slice(-8)}`}) returning uid::text`;
    ashaUid = asha!.uid;
    const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["per_pc"], checkinDays: 30, graceDays: 15, devicesIncluded: 5 }).returning();
    await db.insert(s.subscriptions).values({ businessId: bizId, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 5 });
    key = await lic.createActivationKey(bizId, { usesAllowed: 5, expiresAt: null, note: null }, null);

    site = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (cut.has(token)) { req.socket.destroy(); return; } // that tablet's internet is cut
      const out = async () => {
        switch (req.url) {
          case "/api/licence/activate": return lic.activateWithKey(body.key, { machineHash: body.machineHash, name: body.name, platform: body.platform, appVersion: body.appVersion });
          case "/api/licence/renew": return lic.renewLicence(token, { appVersion: body.appVersion ?? null });
          case "/api/sync/pull": return JSON.parse(JSON.stringify(await syncPull(token, body)));
          case "/api/sync/push": return syncPush(token, body.changes);
          default: throw new Error(`no route ${req.url}`);
        }
      };
      try { const j = { ok: true, ...(await out()) }; res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(j)); }
      catch (e) { res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: false, error: (e as Error).message })); }
    });
    const sitePort = await freePort();
    await new Promise<void>((r) => site!.listen(sitePort, "127.0.0.1", r));
    appUrl = `http://127.0.0.1:${sitePort}`;
  }, 120_000);

  afterAll(async () => {
    for (const s of socks) await s.end().catch(() => {});
    for (const x of hosts) if (x.child.exitCode == null) { x.child.kill("SIGKILL"); await x.exit; }
    site?.close();
    await web?.end();
    await sleep(300);
    await admin.unsafe(`drop database if exists ${webName} with (force)`).catch(() => {});
    await admin.end();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("a bill made on the tablet goes up under its series; a second tablet is S2 and gets both tablets' bills", async () => {
    const a = await newTablet("Tab A", "a".repeat(64));
    const b = await newTablet("Tab B", "b".repeat(64));
    expect([a.node, b.node]).toEqual(["S1", "S2"]);
    expect(await startTablet(a)).toMatchObject({ ready: true, sync: true, node: "S1" });
    expect(await startTablet(b)).toMatchObject({ ready: true, sync: true, node: "S2" });

    const ba = await bill(a, 2);
    expect(ba.docNo).toMatch(/S1/);
    // it goes up by itself within seconds (the host looks for unsent saves every 3 s)
    const up = await until(() => web`select doc_no, origin_node, status, grand_total::text as total from documents where type = 'sale'`, (r) => r.length === 1, 30_000);
    expect(up[0]).toMatchObject({ doc_no: ba.docNo, origin_node: "S1", status: "final" });
    expect(Number(up[0]!.total)).toBe(120);
    // the stock it sold is off the website's stock too, and the tablet's own levels match its ledger
    expect(await until(webStock, (q) => q === 38, 20_000)).toBe(38);
    expect(Number((await a.sql!<{ q: string }[]>`select qty_on_hand::text as q from stock_levels where variation_id = (select id from variations where uid = ${variUid})`)[0]!.q)).toBe(38);

    // the other tablet takes it down, and its own bill is numbered in its own series
    await syncNow(b);
    expect((await b.sql!`select doc_no from documents where type = 'sale'`).map((r) => r.doc_no)).toEqual([ba.docNo]);
    const bb = await bill(b, 1);
    expect(bb.docNo).toMatch(/S2/);
    expect(bb.docNo).not.toBe(ba.docNo);
    await until(() => web`select 1 from documents where doc_no = ${bb.docNo}`, (r) => r.length === 1, 30_000);
    await syncNow(a);
    expect((await a.sql!`select doc_no from documents where type = 'sale' order by doc_no`).map((r) => r.doc_no).sort()).toEqual([ba.docNo, bb.docNo].sort());
    expect(await webStock()).toBe(37);
  }, 240_000);

  it("a customer edited on both tablets while one is cut off waits for a person, nothing overwritten", async () => {
    const a = tablets["Tab A"]!, b = tablets["Tab B"]!;
    cut.add(b.token);
    await a.sql!`update contacts set display_name = 'Asha (from A)' where uid = ${ashaUid}`;
    await until(() => web`select display_name from contacts where uid = ${ashaUid}`, (r) => r[0]?.display_name === "Asha (from A)", 30_000);
    await b.sql!`update contacts set display_name = 'Asha Nair' where uid = ${ashaUid}`;
    expect((await syncNow(b)).error).toMatch(/Offline/);
    cut.delete(b.token);
    await syncNow(b);
    const [rv] = await b.sql!<{ fields: Record<string, { here: unknown; there: unknown }>; status: string }[]>`select fields, status from sync_reviews where kind = 'edit'`;
    expect(rv?.status).toBe("open");
    expect(JSON.stringify(rv?.fields)).toContain("Asha Nair");
    expect(JSON.stringify(rv?.fields)).toContain("Asha (from A)");
    // the tablet keeps its version until a person picks; the website kept A's
    expect((await b.sql!`select display_name from contacts where uid = ${ashaUid}`)[0]!.display_name).toBe("Asha Nair");
    // its version and the review go up: the website holds the review with both names, for a person to pick (docs/18 §7g)
    const onWeb = await until(() => web<{ fields: unknown; status: string }[]>`select fields, status from sync_reviews where kind = 'edit'`, (r) => r.length > 0, 30_000);
    expect(onWeb[0]?.status).toBe("open");
    expect(JSON.stringify(onWeb[0]?.fields)).toContain("Asha Nair");
    expect(JSON.stringify(onWeb[0]?.fields)).toContain("Asha (from A)");
  }, 120_000);

  it("started again with no internet it opens at once, bills, and sends the bill when the internet is back", async () => {
    const a = tablets["Tab A"]!;
    await kill(a);
    cut.add(a.token);
    const t0 = Date.now();
    const r = await startTablet(a);
    expect(r).toMatchObject({ ready: true, sync: true, node: "S1", downloaded: 0 });
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(a.host!.lines.some((l) => l.includes("Can't download"))).toBe(false);
    const off = await bill(a, 1);
    await sleep(5000);
    expect(await web`select 1 from documents where doc_no = ${off.docNo}`).toHaveLength(0);
    cut.delete(a.token);
    const up = await until(() => web`select origin_node from documents where doc_no = ${off.docNo}`, (x) => x.length === 1, 30_000);
    expect(up[0]?.origin_node).toBe("S1");
    expect(await until(webStock, (q) => q === 36, 20_000)).toBe(36);
  }, 120_000);

  it("blocked on the website: it stops syncing and, at its next renewal, turns read-only", async () => {
    const b = tablets["Tab B"]!;
    const before = await page(b);
    expect(before.status).toBe(200);
    expect(before.html).not.toMatch(/read-only/);
    const lic = await import("../src/lib/services/licensing");
    const [dev] = await web<{ id: number }[]>`select id from devices where node_code = 'S2'`;
    await lic.revokeDevice(bizId, dev!.id, null);
    expect((await syncNow(b)).error).toMatch(/blocked/);
    await b.sql!`insert into contacts (business_id, kind, display_name, mobile) select id, 'customer', 'Made after the block', '+447700900123' from businesses limit 1`;
    await syncNow(b);
    expect(await web`select 1 from contacts where display_name = 'Made after the block'`).toHaveLength(0);
    // the renewal at start brings the "revoked" licence
    await kill(b);
    await startTablet(b);
    await until(async () => fs.readFileSync(path.join(b.data, "licence.txt"), "utf8"), (t) => {
      try { return JSON.parse(Buffer.from(t.split(".")[0]!, "base64url").toString()).status === "revoked"; } catch { return false; }
    }, 20_000);
    const after = await until(() => page(b), (p) => /blocked/.test(p.html), 20_000);
    expect(after.html).toMatch(/blocked or the account suspended — read-only/);
  }, 120_000);

  it("an expired licence (offline past the grace days) turns it read-only", async () => {
    const a = tablets["Tab A"]!;
    cut.add(a.token); // can't renew
    const { signLicence, verifyLicence } = await import("../src/lib/licence/licence");
    const cur = (await verifyLicence(fs.readFileSync(path.join(a.data, "licence.txt"), "utf8"), publicKey))!;
    const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();
    fs.writeFileSync(path.join(a.data, "licence.txt"), await signLicence({ ...cur, issuedAt: ago(50), renewBy: ago(20), graceUntil: ago(5) }, process.env.LICENCE_PRIVATE_KEY!));
    const p = await until(() => page(a), (x) => /licence has ended/.test(x.html), 20_000);
    expect(p.html).toMatch(/licence has ended — read-only/);
    // back online: the renewal at start brings a fresh licence and the warning goes
    cut.delete(a.token);
    await kill(a);
    await startTablet(a);
    expect((await until(() => page(a), (x) => !/read-only/.test(x.html), 20_000)).html).not.toMatch(/read-only/);
  }, 120_000);

  it("set up on its own before activation: it says so, and once cleared (as the app clears it) it downloads the business", async () => {
    // a debug trial: no licence, the shop set up a business of its own
    const data = fs.mkdtempSync(path.join(root, "t-"));
    const port = await freePort();
    const t: Tablet = { name: "Tab C", data, machine: "e".repeat(64), token: "", node: "", port, env: envFor(data, port), host: null, sql: null };
    expect(await startTablet(t)).toMatchObject({ ready: true, sync: false });
    await t.sql!`insert into businesses (name) values ('My own shop')`;
    await kill(t);
    // then activated (Activation.kt writes the licence and hands over the token)
    const act = await activate("Tab C", t.machine);
    fs.writeFileSync(path.join(data, "licence.txt"), act.licence);
    t.token = act.token; t.env = envFor(data, port, { token: act.token, machine: t.machine });
    t.host = spawnHost(t.env); hosts.push(t.host);
    await until(async () => t.host!.lines, (l) => l.some((x) => x.includes('"ownData":true')), 30_000);
    const own = t.host.lines.find((x) => x.includes('"ownData":true'))!;
    expect(JSON.parse(own).progress).toMatch(/already has a business of its own/);
    expect(t.host.lines.some((x) => x.startsWith('{"ready"'))).toBe(false); // it never opens on the wrong business
    // "Start empty and download" (OfflineHost.restart(clearData = true)): stop, delete pg / files / run, start
    t.host.child.stdin!.end(); expect(await t.host.exit).toBe(0);
    for (const d of ["pg", "files", "run"]) fs.rmSync(path.join(data, d), { recursive: true, force: true });
    expect(fs.existsSync(path.join(data, "licence.txt")) && fs.existsSync(path.join(data, "secret"))).toBe(true);
    const r = await startTablet(t);
    expect(r).toMatchObject({ ready: true, sync: true, node: act.nodeCode, business: "Cloud Shop" });
    expect(Number(r.downloaded)).toBeGreaterThan(0);
    expect((await t.sql!`select name from businesses`).map((x) => x.name)).toEqual(["Cloud Shop"]);
    expect((await t.sql!`select count(*)::int as n from documents where type = 'sale'`)[0]!.n).toBe(3);
  }, 180_000);
});
