import "../src/lib/env/load";
import { afterAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";

/**
 * An activated tablet in cloud sync (docs/24 §3.3f), end to end: the packed host (android/offline/payload/host.cjs) as
 * the Android app starts it, against a "website" that is the website's own licensing and sync services behind HTTP
 * (the routes' bodies; the website's database on the TEST_DATABASE_URL server). The tablet is activated with a key as
 * the Android app does it, downloads the business before it says ready, gets its own bill series, sends what it makes,
 * takes the website's changes, renews its licence, and starts again with nothing to download.
 * Needs `pnpm build:android` and TEST_DATABASE_URL; skipped otherwise.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const payload = path.join(process.cwd(), "android", "offline", "payload");
const built = fs.existsSync(path.join(payload, "host.cjs")) && fs.existsSync(path.join(payload, "app", "server.js"));
const run = url && built ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer(); s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 90_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v) || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 500)); }
}

type Host = { child: ChildProcess; lines: string[]; ready: Promise<Record<string, unknown>>; exit: Promise<number | null> };
function start(env: Record<string, string>): Host {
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

run("tablet in cloud sync", () => {
  const stamp = Date.now();
  const webName = `bo_tweb_${stamp}`;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "tablet-sync-"));
  const hosts: Host[] = [];
  let site: http.Server | null = null;
  let web: postgres.Sql | null = null;
  const admin = postgres(url ?? "postgres://x@127.0.0.1:1/x", { max: 1, onnotice: () => {} });
  afterAll(async () => {
    for (const h of hosts) if (h.child.exitCode == null) { h.child.kill("SIGKILL"); await h.exit; }
    site?.close();
    await web?.end();
    await new Promise((r) => setTimeout(r, 300));
    await admin.unsafe(`drop database if exists ${webName} with (force)`).catch(() => {});
    await admin.end();
    fs.rmSync(data, { recursive: true, force: true });
  });

  it("activates, downloads before it opens, sends and takes changes, renews, and restarts with nothing to fetch", async () => {
    // ---- the website: its database, a business with a product in stock, a plan with cloud sync, an activation key
    await admin.unsafe(`create database ${webName}`);
    process.env.DATABASE_URL = dbUrl(webName);
    process.env.DATABASE_DIRECT_URL = dbUrl(webName);
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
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
    await provisionBusiness(db as never, biz!.id);
    const [loc] = await db.insert(s.locations).values({ businessId: biz!.id, name: "Counter" }).returning();
    await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
    const [unit] = await db.select({ id: s.units.id }).from(s.units).where(eq(s.units.businessId, biz!.id)).limit(1);
    const [prod] = await web<{ id: string }[]>`insert into products (business_id, name, sku, unit_id) values (${biz!.id}, 'Rice 1kg', 'R1', ${unit!.id}) returning id::text`;
    const [vari] = await web<{ id: string; uid: string }[]>`insert into variations (business_id, product_id, sku) values (${biz!.id}, ${prod!.id}, 'R1') returning id::text, uid::text`;
    await web`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, moved_at) values (${biz!.id}, ${loc!.id}, ${vari!.id}, ${prod!.id}, 'opening', '25', now())`;
    const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["per_pc"], checkinDays: 30, graceDays: 15, devicesIncluded: 3 }).returning();
    await db.insert(s.subscriptions).values({ businessId: biz!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 3 });
    const key = await lic.createActivationKey(biz!.id, { usesAllowed: 2, expiresAt: null, note: null }, null);

    // the website's /api/licence/* and /api/sync/pull|push: the routes' bodies over real HTTP
    let renewals = 0;
    site = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const out = async () => {
        switch (req.url) {
          case "/api/licence/activate": return lic.activateWithKey(body.key, { machineHash: body.machineHash, name: body.name, platform: body.platform, appVersion: body.appVersion });
          case "/api/licence/renew": renewals++; return lic.renewLicence(token, { appVersion: body.appVersion ?? null });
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
    const appUrl = `http://127.0.0.1:${sitePort}`;

    // ---- the Android app activates the tablet (Activation.kt): POST /api/licence/activate, keep licence + token
    const machine = "c".repeat(64);
    const act = await (await fetch(`${appUrl}/api/licence/activate`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "key", key, machineHash: machine, name: "Galaxy Tab", platform: "android", appVersion: "0.1.0" }) })).json() as { ok: boolean; licence: string; token: string; nodeCode: string };
    expect(act).toMatchObject({ ok: true, nodeCode: "S1" });
    fs.writeFileSync(path.join(data, "licence.txt"), act.licence);
    const firstLicence = act.licence;

    // ---- first start: the business comes down before the app is shown
    const port = await freePort();
    const env = { PATH: process.env.PATH ?? "", HOME: data, TMPDIR: os.tmpdir(), TABLET_DATA_DIR: data, TABLET_SERVER_DIR: payload, PORT: String(port), HOSTNAME: "127.0.0.1",
      TABLET_PARENT_PIPE: "1", TABLET_APP_VERSION: "0.1.0", DESKTOP_APP_URL: appUrl, DESKTOP_DEVICE_TOKEN: act.token, LICENCE_PUBLIC_KEY: publicKey, DESKTOP_MACHINE_HASH: machine };
    const a = start(env); hosts.push(a);
    const first = await a.ready;
    expect(first).toMatchObject({ ready: true, sync: true, node: "S1", business: "Cloud Shop", updated: true });
    expect(Number(first.downloaded)).toBeGreaterThan(0);
    expect(a.lines.some((l) => l.includes('"progress"'))).toBe(true);
    // the app opens on the sign-in page, not "set up a business"
    const home = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
    expect(new URL(home.headers.get("location")!, "http://x").pathname).toBe("/login");

    const tab = postgres("postgres://postgres:postgres@localhost/postgres", { path: path.join(data, "run", "pg.sock"), max: 1, prepare: false, onnotice: () => {} });
    try {
      expect((await tab`select value from sync_meta where key = 'node'`)[0]!.value).toBe("S1");
      expect((await tab`select name from businesses`).map((r) => r.name)).toEqual(["Cloud Shop"]);
      const [lvl] = await tab<{ q: string }[]>`select qty_on_hand::text as q from stock_levels where variation_id = (select id from variations where uid = ${vari!.uid})`;
      expect(Number(lvl!.q)).toBe(25);

      // ---- what the tablet makes goes up within seconds, under its own series
      const [tb] = await tab<{ id: string }[]>`select id::text from businesses limit 1`;
      const [c] = await tab<{ uid: string }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${tb!.id}, 'customer', 'Walk-in from the tablet', ${`+4477${String(stamp).slice(-8)}`}) returning uid::text`;
      const up = await until(() => web!`select origin_node from contacts where uid = ${c!.uid}`, (r) => r.length > 0, 30_000);
      expect(up[0]?.origin_node).toBe("S1");

      // ---- the website's changes come down (the every-minute pull)
      await web`update products set name = 'Rice 1 kg bag' where id = ${prod!.id}`;
      const down = await until(() => tab`select name from products where uid = (select uid from products where sku = 'R1' limit 1)`, (r) => r[0]?.name === "Rice 1 kg bag");
      expect(down[0]?.name).toBe("Rice 1 kg bag");
    } finally { await tab.end(); }

    // ---- the licence was renewed at start (a new licence row, written over the activation's)
    expect(renewals).toBeGreaterThan(0);
    await until(async () => fs.readFileSync(path.join(data, "licence.txt"), "utf8"), (t) => t !== firstLicence, 10_000);
    expect(fs.readFileSync(path.join(data, "licence.txt"), "utf8")).not.toBe(firstLicence);

    // ---- killed and started again: the business is there, nothing to download, still syncing
    a.child.kill("SIGKILL"); await a.exit;
    const b = start(env); hosts.push(b);
    const second = await b.ready;
    expect(second).toMatchObject({ ready: true, sync: true, node: "S1", updated: false, downloaded: 0 });
    b.child.stdin!.end();
    expect(await b.exit).toBe(0);
  }, 240_000);
});
