import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/** docs/40 phase M1, end to end on two databases: the PC's fuller report, the count on request, and a mismatch. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("a PC's report for Check for offline", () => {
  it("reports, counts only when asked, and shows a difference", async () => {
    const stamp = Date.now(), names = { web: `bo_oweb_${stamp}`, pc: `bo_opc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} }), pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const lic = await import("../src/lib/services/licensing");
      const { syncPush } = await import("../src/lib/services/sync");
      const { POST: pull } = await import("../src/app/api/sync/pull/route");
      const { runSync } = await import("../src/lib/sync/client");
      const { differences } = await import("../src/lib/platform/offline-check");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");

      await migrateDatabase(web);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      await migrateDatabase(pc);
      await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      // another business in the same website database: never counted with this one
      const [other] = await db.insert(s.businesses).values({ name: "Neighbour" }).returning();
      await provisionBusiness(db as never, biz!.id);
      await db.insert(s.locations).values({ businessId: biz!.id, name: "Counter" });
      await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      const person = (b: number, n: string) => web`insert into contacts (business_id, kind, display_name, mobile) values (${b}, 'customer', ${n}, ${"9" + n.padStart(9, "0")})`;
      await person(biz!.id, "1"); await person(other!.id, "2");

      const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["hub_sync"], devicesIncluded: 1 }).returning();
      await db.insert(s.subscriptions).values({ businessId: biz!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 86400_000 * 30), devicesAllowed: 1 });
      const a = await lic.activateWithKey(await lic.createActivationKey(biz!.id, { usesAllowed: 1, expiresAt: null, note: null }, null), { machineHash: "a".repeat(64), name: "Shop PC", platform: "win32", appVersion: "9.9.9" });
      await setNode(pc, a.nodeCode!);
      vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
        if (String(u).endsWith("/api/sync/pull")) return pull(new Request(String(u), init));
        try { return Response.json({ ok: true, ...(await syncPush(String((init.headers as Record<string, string>).Authorization).slice(7), JSON.parse(String(init.body)).changes)) }); }
        catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
      });
      const sync = async () => { const r = await runSync(pc, { appUrl: "https://erp.example.test", token: a.token }); expect(r.ok, r.error).toBe(true); return r; };
      const device = async () => (await db.select().from(s.devices).where(eq(s.devices.businessId, biz!.id)))[0]!;
      // a row goes out only when older transactions on the server have ended, so a run may need repeating
      const settle = async (ok: () => Promise<boolean>) => { for (let n = 0; n < 100; n++) { await sync(); if (await ok()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("never settled"); };

      // 1. the report comes by itself, without the count
      await settle(async () => !!(await device()).syncDetail?.caughtUp);
      let d = await device();
      expect(d.syncDetail).toMatchObject({ caughtUp: true, held: 0, refused: 0, reviews: 0, signedIn: [], lastBackupAt: null, backupPlaces: 0 });
      expect(d.syncDetail!.counted).toBeUndefined();

      // 2. the first sign-in on the PC shows up, by the user's uid
      const [u] = await pc<{ uid: string }[]>`update users set password_hash = 'x' where username = 'owner' returning uid::text`;
      await sync();
      expect((await device()).syncDetail!.signedIn).toEqual([u!.uid]);

      // 3. asked: both sides counted once, this business only
      await db.update(s.devices).set({ checkWantedAt: new Date() }).where(eq(s.devices.id, d.id));
      await settle(async () => !!(await device()).syncDetail?.counted);
      d = await device();
      expect(d.syncDetail!.counted!.web.contacts.n).toBe((await web<{ n: number }[]>`select count(*)::int as n from contacts where business_id = ${biz!.id}`)[0]!.n);
      expect(differences(d.syncDetail)).toEqual([]);
      const first = d.syncDetail!.counted!.at;
      await sync();
      expect((await device()).syncDetail!.counted!.at).toBe(first); // kept, and not counted again

      // 4. a row missing on the PC is found
      await pc`alter table contacts disable trigger all`;
      await pc`delete from contacts where display_name = '1'`;
      await pc`alter table contacts enable trigger all`;
      await db.update(s.devices).set({ checkWantedAt: new Date() }).where(eq(s.devices.id, d.id));
      await settle(async () => (await device()).syncDetail!.counted!.at !== first);
      expect(differences((await device()).syncDetail).map((x) => x.key)).toEqual(["contacts"]);

      // 5. an older app's report (no detail) still works and keeps what is known
      const old = await pull(new Request("https://x.test/api/sync/pull", { method: "POST", headers: { Authorization: `Bearer ${a.token}` }, body: JSON.stringify({ report: { pending: false, hub: true } }) }));
      expect(await old.json()).toMatchObject({ ok: true, count: false });
      expect((await device()).syncDetail?.counted).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      await web.end({ timeout: 2 }); await pc.end({ timeout: 2 });
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
