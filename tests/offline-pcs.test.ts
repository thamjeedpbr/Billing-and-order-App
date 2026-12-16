import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/** docs/40 phase M4, end to end: PCs with their own copies (C) and PCs straight on the cloud database (D) → one offline shop PC. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
vi.mock("../src/lib/auth/session", async (real) => ({ ...(await real<object>()), requireSuperAdmin: async () => ({ user: { id: null }, business: null }) }));

run.each(["C", "D"] as const)("setup %s to one offline shop PC", (setup) => {
  it("asks each PC, waits for it, and loses nothing", async () => {
    const D = setup === "D", stamp = Date.now(), names = { web: `bo_pweb_${setup.toLowerCase()}_${stamp}`, own: `bo_pown_${setup.toLowerCase()}_${stamp}`, a: `bo_pa_${setup.toLowerCase()}_${stamp}`, b: `bo_pb_${setup.toLowerCase()}_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    process.env.DB_CRED_KEY ??= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    vi.resetModules();
    const open = (n: string) => postgres(dbUrl(n), { max: 2, onnotice: () => {} });
    const control = open(names.web), own = open(names.own), pcA = open(names.a), pcB = open(names.b);
    const data = D ? own : control, hostname = process.env.HOSTNAME;
    try {
      const { migrateDatabase, SCHEMA_VERSION } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const lic = await import("../src/lib/services/licensing");
      const { syncPush } = await import("../src/lib/services/sync");
      const { POST: pull } = await import("../src/app/api/sync/pull/route");
      const { runSync, pendingLocal } = await import("../src/lib/sync/client");
      const { countRecords } = await import("../src/lib/sync/pc-check");
      const { closeData } = await import("../src/lib/services/offline-move-state");
      const { offlineCheckOf } = await import("../src/lib/services/offline-check");
      const { offlineReturnOf } = await import("../src/lib/services/offline-return");
      const { startOfflineMove, finishOfflineMove } = await import("../src/lib/services/offline-move");
      const { makeShopPc, makeCounter, withdrawPcAsk } = await import("../src/lib/services/offline-pcs");
      const { recordTenant, markTenant, setDeviceAddress } = await import("../src/lib/services/tenants");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");

      for (const q of D ? [control, own, pcA, pcB] : [control, pcA, pcB]) await migrateDatabase(q);
      const db = await getControlDb(), ddb = drizzle(data, { schema: s, casing: "snake_case" });
      for (const q of [control, data, pcA, pcB]) await seedPermissionRegistry(drizzle(q, { schema: s, casing: "snake_case" }) as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      const id = biz!.id, pcLogin = "postgres://pcs:x@db.example.test:5432/shop";
      if (D) {
        await own`insert into businesses (id, name) overriding system value values (${id}, 'Shop')`;
        await recordTenant(id, "cloud", dbUrl(names.own), null);
        await markTenant(id, "ready", SCHEMA_VERSION, null);
        await setDeviceAddress(id, pcLogin);
      }
      await provisionBusiness(ddb as never, id);
      await ddb.insert(s.locations).values({ businessId: id, name: "Counter" });
      const person = (q: postgres.Sql, b: number, n: string) => q`insert into contacts (business_id, kind, display_name, mobile) values (${b}, 'customer', ${n}, ${n.padStart(10, "9")})`;
      await person(data, id, "1");
      const [plan] = await db.insert(s.plans).values({ name: "Plan", setups: D ? ["cloud", "direct"] : ["cloud", "per_pc"], devicesIncluded: 3 }).returning();
      await db.insert(s.subscriptions).values({ businessId: id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 86400_000 * 30), devicesAllowed: 3 });
      const activate = async (m: string, name: string) => {
        const r = await lic.activateWithKey(await lic.createActivationKey(id, { usesAllowed: 1, expiresAt: null, note: null }, null), { machineHash: m.repeat(64), name, platform: "win32", appVersion: "9.9.9" });
        const [d] = await db.select().from(s.devices).where(eq(s.devices.nodeCode, r.nodeCode!));
        return { ...r, id: d!.id };
      };
      const a = await activate("a", "Till 1"), b = await activate("b", "Till 2");
      await setNode(pcA, a.nodeCode!); await setNode(pcB, b.nodeCode!);
      vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
        if (String(u).endsWith("/api/sync/pull")) return pull(new Request(String(u), init));
        if (!String(u).endsWith("/api/sync/push")) return Response.json({ ok: false, error: "no" }, { status: 404 });
        try { return Response.json({ ok: true, ...(await syncPush(String((init.headers as Record<string, string>).Authorization).slice(7), JSON.parse(String(init.body)).changes)) }); }
        catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
      });
      const sync = async (q: postgres.Sql, pc: typeof a, hub: boolean) => {
        process.env.HOSTNAME = hub ? "0.0.0.0" : "127.0.0.1";
        let r = await runSync(q, { appUrl: "https://erp.example.test", token: pc.token });
        for (let n = 0; n < 20 && r.ok && (r.phase === "download" || r.more); n++) r = await runSync(q, { appUrl: "https://erp.example.test", token: pc.token });
        return r;
      };
      const check = (pc: typeof a) => lic.checkLicence(pc.token, { appVersion: "9.9.9", lid: null });
      const terms = async (pc: typeof a) => { await check(pc); const all = await db.select({ p: s.licences.payload, d: s.licences.deviceId, i: s.licences.id }).from(s.licences); return all.filter((l) => l.d === pc.id).sort((x, y) => y.i - x.i)[0]!.p as { setups: string[]; workAs?: string }; };
      const look = async () => { const r = await offlineCheckOf(id, a.id); if (!r || r.offline || r.unreadable) throw new Error("not readable"); return r; };
      const is = async () => Object.fromEntries((await look()).rows.map((r) => [r.id === a.id ? "a" : "b", r.is]));
      const blocks = async () => (await look()).checks.filter((c) => c.level === "block").map((c) => c.key);
      const ref = (pc: typeof a) => ({ businessId: id, deviceId: pc.id });

      // 1. one PC becomes the shop PC
      if (D) {
        expect(a.db).toBe(pcLogin);
        expect(await is()).toEqual({ a: "direct", b: "direct" });
        expect(await blocks()).toEqual(["pc"]);
        expect((await sync(pcA, a, true)).ok).toBe(false); // a D PC may not sync
        expect(await makeCounter({ ...ref(b), hubId: a.id })).toMatchObject({ ok: false }); // no shop PC yet
        expect(await makeShopPc(ref(a))).toMatchObject({ ok: true });
        expect(await makeShopPc(ref(b))).toMatchObject({ ok: false }); // only one
        expect(await is()).toEqual({ a: "becoming", b: "direct" });
        expect(await terms(a)).toMatchObject({ workAs: "hub", setups: ["cloud", "hub_sync"] });
        expect((await check(a)).db).toBeNull(); // never both the cloud login and a copy
        expect((await check(b)).db).toBe(pcLogin); // the other PC works on
        expect((await terms(b)).workAs).toBeUndefined();

        expect(await withdrawPcAsk(ref(a))).toMatchObject({ ok: true });
        expect((await check(a)).db).toBe(pcLogin);
        expect(await terms(a)).not.toHaveProperty("workAs");
        expect(await makeShopPc(ref(a))).toMatchObject({ ok: true });
        await person(own, id, "2"); // billed on the cloud database meanwhile
      } else expect(await makeShopPc(ref(a))).toMatchObject({ ok: false }); // that is for setup D
      const first = await sync(pcA, a, true);
      expect(first.ok, first.error).toBe(true);
      const idA = (await pcA<{ id: number }[]>`select id::int from businesses`)[0]!.id;
      expect(await withdrawPcAsk(ref(a))).toMatchObject({ ok: false }); // it may have billed already
      await person(pcA, idA, "3");
      if (!D) expect((await sync(pcB, b, false)).ok).toBe(true);
      expect(await is()).toEqual({ a: "shop", b: D ? "direct" : "copy" });
      expect(await blocks()).toContain(D ? "direct" : "others");

      // 2. the other PC becomes its counter, only after it sent everything
      expect(await startOfflineMove(ref(a))).toMatchObject({ ok: false });
      expect(await makeCounter({ ...ref(b), hubId: b.id })).toMatchObject({ ok: false });
      await sync(pcA, a, false);
      expect(await makeCounter({ ...ref(b), hubId: a.id })).toMatchObject({ ok: false }); // not on the Wi-Fi
      await sync(pcA, a, true);
      await expect(lic.becameCounter(b.token)).rejects.toThrow("no longer asked");
      expect(await makeCounter({ ...ref(b), hubId: a.id })).toMatchObject({ ok: true });
      expect((await check(b)).counter).toEqual({ node: a.nodeCode, name: "Till 1" });
      expect((await check(a)).counter).toBeNull();
      if (D) await person(own, id, "4"); // its last bill goes straight to the cloud database
      else {
        const idB = (await pcB<{ id: number }[]>`select id::int from businesses`)[0]!.id;
        await person(pcB, idB, "4");
        await closeData(pcB, idB); // what /api/hub/close does
        await expect(person(pcB, idB, "late")).rejects.toThrow("BUSINESS_CLOSED");
        await db.update(s.devices).set({ syncPending: true }).where(eq(s.devices.id, b.id));
        await expect(lic.becameCounter(b.token)).rejects.toThrow("not sent everything");
        // still sends while closed; like the PC itself, until nothing waits (desktop/src/counter-core.ts)
        for (let n = 0; n < 100; n++) {
          expect((await sync(pcB, b, false)).ok).toBe(true);
          if (!(await pendingLocal(pcB))) break;
          await new Promise((x) => setTimeout(x, 100));
        }
      }
      await lic.becameCounter(b.token);
      expect(await is()).toEqual({ a: "shop", b: "counter" });
      // set up to work by itself again = it counts again
      await check(b);
      expect((await is()).b).toBe(D ? "direct" : "copy");
      expect(await makeCounter({ ...ref(b), hubId: a.id })).toMatchObject({ ok: true });
      await lic.becameCounter(b.token);

      // 3. the normal move, to the end
      const [bk] = await pcA<{ id: string }[]>`select id::text from businesses`;
      const backup = (n: string) => pcA`insert into pc_backup_files ${pcA({ business_id: bk!.id, name: n, path: `/${n}`, kind: "manual", bytes: 1, sha256: "x", made_at: new Date().toISOString() })}`;
      const clear = async () => {
        let got: string[] = [];
        for (let n = 0; n < 60; n++) {
          if ((await blocks()).includes("counts")) await db.update(s.devices).set({ checkWantedAt: new Date() }).where(eq(s.devices.id, a.id));
          expect((await sync(pcA, a, true)).ok).toBe(true);
          got = await blocks();
          if (!got.length) return;
          await new Promise((x) => setTimeout(x, 100));
        }
        expect(got).toEqual([]);
      };
      await backup("one"); await clear();
      expect(await startOfflineMove(ref(a))).toMatchObject({ ok: true });
      expect(await withdrawPcAsk(ref(b))).toMatchObject({ ok: false }); // not in the middle of the move
      await expect(person(data, id, "late")).rejects.toThrow("BUSINESS_CLOSED"); // also a D PC that kept the login
      await backup("two"); await clear();
      expect(await finishOfflineMove({ businessId: id, name: "Shop" })).toMatchObject({ ok: true });

      const names4 = (await pcA<{ n: string }[]>`select display_name as n from contacts where display_name ~ '^[0-9]$' order by 1`).map((r) => r.n);
      expect(names4).toEqual(D ? ["1", "2", "3", "4"] : ["1", "3", "4"]);
      expect(await countRecords(pcA, idA)).toEqual(await countRecords(data, id));
      expect((await terms(a)).setups).toEqual(["offline_hub"]);
      expect((await check(a)).db).toBeNull();
      expect((await check(b)).db).toBeNull(); // removed at Finish: no login any more
      const home = await offlineReturnOf(id, null);
      expect(!home || home.unreadable ? null : home.checks.some((c) => c.key === "direct")).toBe(D);
    } finally {
      vi.unstubAllGlobals();
      if (hostname === undefined) delete process.env.HOSTNAME; else process.env.HOSTNAME = hostname;
      for (const q of [control, own, pcA, pcB]) await q.end({ timeout: 2 });
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end({ timeout: 2 });
      process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = url;
    }
  }, 180_000);
});
