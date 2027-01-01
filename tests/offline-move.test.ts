import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/** docs/40 phases M2 and M3, end to end: close the website, the PC takes the rest, cancel, finish; months later back online — shared and own database. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
vi.mock("../src/lib/auth/session", async (real) => ({ ...(await real<object>()), requireSuperAdmin: async () => ({ user: { id: null }, business: null }) }));

run.each([["shared", false], ["own", true]] as const)("move to offline, %s database", (kind, own) => {
  it("closes, cancels, and finishes only when the PC holds everything", async () => {
    const stamp = Date.now(), names = { web: `bo_mweb_${kind}_${stamp}`, own: `bo_mown_${kind}_${stamp}`, pc: `bo_mpc_${kind}_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    process.env.DB_CRED_KEY ??= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    vi.resetModules(); // a fresh database client for each case
    const control = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} }), pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    const data = own ? postgres(dbUrl(names.own), { max: 2, onnotice: () => {} }) : control;
    try {
      const { migrateDatabase, SCHEMA_VERSION } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb, getDb } = await import("../src/lib/db/client");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const lic = await import("../src/lib/services/licensing");
      const { syncPush } = await import("../src/lib/services/sync");
      const { POST: pull } = await import("../src/app/api/sync/pull/route");
      const { runSync } = await import("../src/lib/sync/client");
      const { offlineCheckOf } = await import("../src/lib/services/offline-check");
      const { startOfflineMove, cancelOfflineMove, finishOfflineMove } = await import("../src/lib/services/offline-move");
      const { setCompanySetup } = await import("../src/lib/services/platform");
      const { recordTenant, markTenant } = await import("../src/lib/services/tenants");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const { eq, sql } = await import("drizzle-orm");

      await migrateDatabase(control);
      if (own) await migrateDatabase(data);
      await migrateDatabase(pc);
      const db = await getControlDb(), ddb = drizzle(data, { schema: s, casing: "snake_case" });
      for (const d of new Set([db, ddb, drizzle(pc, { schema: s, casing: "snake_case" })])) await seedPermissionRegistry(d as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      const [other] = await db.insert(s.businesses).values({ name: "Neighbour" }).returning();
      const id = biz!.id;
      if (own) {
        await data`insert into businesses (id, name) overriding system value values (${id}, 'Shop')`;
        await recordTenant(id, "cloud", dbUrl(names.own), null);
        await markTenant(id, "ready", SCHEMA_VERSION, null);
      }
      await provisionBusiness(ddb as never, id);
      await ddb.insert(s.locations).values({ businessId: id, name: "Counter" });
      const person = (q: postgres.Sql, b: number, n: string) => q`insert into contacts (business_id, kind, display_name, mobile) values (${b}, 'customer', ${n}, ${n.padStart(10, "9")})`;
      await person(data, id, "1");

      const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["cloud", "hub_sync"], devicesIncluded: 3 }).returning();
      await db.insert(s.subscriptions).values({ businessId: id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 86400_000 * 30), devicesAllowed: 3 });
      const activate = async (m: string, name: string) => lic.activateWithKey(await lic.createActivationKey(id, { usesAllowed: 1, expiresAt: null, note: null }, null), { machineHash: m.repeat(64), name, platform: "win32", appVersion: "9.9.9" });
      const a = await activate("a", "Shop PC");
      await activate("b", "Old PC"); // registered, never synced
      await setNode(pc, a.nodeCode!);
      vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
        if (String(u).endsWith("/api/sync/pull")) return pull(new Request(String(u), init));
        if (!String(u).endsWith("/api/sync/push")) return Response.json({ ok: false, error: "no" }, { status: 404 });
        try { return Response.json({ ok: true, ...(await syncPush(String((init.headers as Record<string, string>).Authorization).slice(7), JSON.parse(String(init.body)).changes)) }); }
        catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
      });
      const sync = async () => runSync(pc, { appUrl: "https://erp.example.test", token: a.token });
      const [dev] = await db.select().from(s.devices).where(eq(s.devices.nodeCode, a.nodeCode!));
      const look = async () => { const r = await offlineCheckOf(id, dev!.id); if (!r || r.offline || r.unreadable) throw new Error("not readable"); return r; };
      const blocks = async () => (await look()).checks.filter((c) => c.level === "block").map((c) => c.key);
      const until = async (want: string[]) => { let got: string[] = []; for (let n = 0; n < 100; n++) { const r = await sync(); expect(r.ok, r.error).toBe(true); got = await blocks(); if (got.join() === want.join()) return; if (!(await look()).move && got.includes("counts")) await ask(); await new Promise((x) => setTimeout(x, 100)); } expect(got).toEqual(want); };
      const ask = () => db.update(s.devices).set({ checkWantedAt: new Date() }).where(eq(s.devices.id, dev!.id));
      const backup = async (h: number) => { const [b] = await pc<{ id: string }[]>`select id::text from businesses`; await pc`insert into pc_backup_files ${pc({ business_id: b!.id, name: `b${h}`, path: `/b${h}`, kind: "manual", bytes: 1, sha256: "x", made_at: new Date(Date.now() - h * 3600_000).toISOString() })}`; };

      // 1. refused while something is missing; nothing is closed
      expect(await startOfflineMove({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: false });
      expect(await data`select 1 from sync_closed`).toHaveLength(0);
      await sync(); await backup(5); await ask(); await until([]);

      // 2. a save begun just before closing must still reach the PC
      let finishLate!: () => void, began!: () => void;
      const started = new Promise<void>((r) => { began = r; });
      const late = data.begin(async (tx) => { await person(tx as never, id, "2"); began(); await new Promise<void>((r) => { finishLate = r; }); });
      await started;
      expect(await startOfflineMove({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: true });
      expect(await startOfflineMove({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: false });
      await sync();
      expect(await blocks()).toContain("closed"); // still running
      finishLate(); await late;

      // 3. closed: no page opens, no write lands, no job runs; the neighbour is untouched
      await expect(withBusiness(id, () => getDb())).rejects.toMatchObject({ reason: "moving" });
      await expect(person(data, id, "3")).rejects.toThrow("BUSINESS_CLOSED");
      await expect(data`update contacts set display_name = 'x' where business_id = ${id}`).rejects.toThrow("BUSINESS_CLOSED");
      await expect(data`delete from contacts where business_id = ${id} and display_name = '1'`).rejects.toThrow("BUSINESS_CLOSED");
      if (!own) await person(data, other!.id, "4");
      await data`insert into jobs (kind, class, business_id) values ('t', 'light', ${id}), ('t', 'light', ${other!.id}), ('t', 'light', null)`;
      expect((await data<{ b: number | null }[]>`select business_id::int as b from claim_jobs('light', 'test', 10)`).map((r) => r.b).sort()).toEqual([other!.id, null].sort());
      await expect(activate("c", "New PC")).rejects.toThrow("moving");
      expect(await setCompanySetup({ businessId: id, setups: ["cloud"], force: true })).toMatchObject({ ok: false });

      // 4. the PC keeps billing and takes the rest; only a new backup is missing
      await person(pc, (await pc<{ id: number }[]>`select id::int from businesses`)[0]!.id, "5");
      await ask(); await until(["backup"]);
      expect((await pc`select 1 from contacts where display_name = '2'`)).toHaveLength(1);
      expect((await data`select 1 from contacts where display_name = '5'`)).toHaveLength(1);
      expect(await finishOfflineMove({ businessId: id, name: "Shop" })).toMatchObject({ ok: false });

      // 5. cancel: open again, nothing lost
      expect(await cancelOfflineMove({ businessId: id })).toMatchObject({ ok: true });
      await withBusiness(id, () => getDb());
      await person(data, id, "6");
      await ask(); await until([]);
      expect((await pc`select 1 from contacts where display_name = '6'`)).toHaveLength(1);

      // 6. again, to the end: the name must match, and two presses finish once
      expect(await startOfflineMove({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: true });
      await backup(0); await ask(); await until([]);
      expect(await finishOfflineMove({ businessId: id, name: "Other" })).toMatchObject({ ok: false, error: { fieldErrors: { name: [expect.any(String)] } } });
      const both = await Promise.all([finishOfflineMove({ businessId: id, name: "Shop" }), finishOfflineMove({ businessId: id, name: "Shop" })]);
      expect(both.filter((r) => r.ok)).toHaveLength(1);

      // 7. after it: offline, the address of the old copy kept, other PC removed, sync refused, the licence offline
      const [t] = await db.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, id));
      expect(t).toMatchObject({ kind: "offline", status: "ready" });
      expect(!!t!.urlSealed).toBe(own);
      expect((await db.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, other!.id)))).toHaveLength(0);
      const left = await db.select({ name: s.devices.name }).from(s.devices).where(sql`business_id = ${id} and revoked_at is null`);
      expect(left).toEqual([{ name: "Shop PC" }]);
      expect(await cancelOfflineMove({ businessId: id })).toMatchObject({ ok: false });
      await expect(withBusiness(id, () => getDb())).rejects.toMatchObject({ reason: "offline_only" });
      expect((await sync()).ok).toBe(false);
      const { licence } = await lic.checkLicence(a.token, { appVersion: null, lid: null });
      expect(licence).toBeTruthy();
      const [l] = await db.select({ p: s.licences.payload }).from(s.licences).orderBy(sql`id desc`).limit(1);
      expect(l!.p).toMatchObject({ cloud: false, setups: ["offline_hub"], status: "active", node: a.nodeCode });

      // 8. the PC holds what the website held, and carries on
      const { countRecords } = await import("../src/lib/sync/pc-check");
      const local = (await pc<{ id: number }[]>`select id::int from businesses`)[0]!.id;
      expect(await countRecords(pc, local)).toEqual(await countRecords(data, id));
      await person(pc, local, "7");

      // ---- M3: months later, back online ----
      const { offlineReturnOf, startOfflineReturn, cancelOfflineReturn, finishOfflineReturn } = await import("../src/lib/services/offline-return");
      const { pruneSync, prunedUpTo, isBehind } = await import("../src/lib/sync/prune");
      const { syncPull } = await import("../src/lib/services/sync");
      const { SNAP_START } = await import("../src/lib/sync/engine");
      const home = async () => { const r = await offlineReturnOf(id, null); if (!r || r.unreadable) throw new Error("not readable"); return r; };
      const left2 = async () => (await home()).checks.filter((c) => c.level === "block").map((c) => c.key);
      const kindNow = async () => (await db.select({ k: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, id)))[0]?.k ?? null;

      // 9. while away: the PC adds, edits and deletes; the platform notes things on its business row; the website's log is trimmed
      const long = postgres(dbUrl(names.web), { max: 1, onnotice: () => {} }); // another company's long transaction must not matter
      await long.unsafe("begin"); await long`select pg_current_xact_id()`;
      for (let n = 10; n < 360; n++) await person(pc, local, String(n)); // more than one upload page
      await pc`update contacts set display_name = 'One' where display_name = '1'`;
      await pc`delete from contacts where display_name = '6'`;
      await pc`update businesses set tax_number_1 = 'PC-TAX' where id = ${local}`;
      await data`update businesses set tax_number_1 = 'OLD' where id = ${id}`;
      await data`insert into jobs (kind, class, business_id) values ('old_reminder', 'light', ${id})`;
      await data`insert into sync_changes (tbl, uid, op) values ('units', gen_random_uuid(), 'u')`;
      await data`update sync_changes set at = now() - interval '60 days'`;
      await data`update sync_peers set at = now() - interval '60 days'`;
      await pruneSync(data);
      const st = async () => JSON.parse((await pc<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`)[0]!.v) as { pull: { x: string; s: string }; push: { x: string; s: string } };
      expect(isBehind((await st()).pull, await prunedUpTo(data))).toBe(true); // an ordinary PC would be told to set up again
      if (own) {
        // the data was restored on a replacement PC by an app that did not number the log again
        await pc`update sync_changes set xid = (xid::text::bigint + 9000000000)::text::xid8 where (xid, seq) <= (${(await st()).push.x}::xid8, ${(await st()).push.s}::bigint)`;
        await pc`update sync_meta set value = jsonb_set(value::jsonb, '{push,x}', to_jsonb(((value::jsonb #>> '{push,x}')::bigint + 9000000000)::text))::text where key = 'sync.state'`;
        await db.update(s.tenantDatabases).set({ schemaVersion: 1 }).where(eq(s.tenantDatabases.businessId, id)); // left out of updates meanwhile
      }
      const spare = await activate("d", "Spare PC");

      // 10. start: the PC may sync again, nobody else gets in; an empty or another PC is refused
      expect(await setCompanySetup({ businessId: id, setups: ["cloud"], force: true })).toMatchObject({ ok: false });
      expect((await home()).returning).toBe(false);
      expect(await startOfflineReturn({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: true });
      await long`commit`; await long.end();
      expect(await startOfflineReturn({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: false });
      expect(await startOfflineMove({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: false });
      await expect(withBusiness(id, () => getDb())).rejects.toMatchObject({ reason: "returning" });
      await expect(person(data, id, "8")).rejects.toThrow("BUSINESS_CLOSED");
      await expect(syncPull(a.token, { snap: SNAP_START })).rejects.toThrow("no data");
      await expect(syncPush(spare.token, [])).rejects.toThrow("Another PC");
      await expect(syncPull(spare.token, { cursor: { x: "0", s: "0" } })).rejects.toThrow("Another PC");
      expect(await left2()).toContain("online");
      expect(await finishOfflineReturn({ businessId: id })).toMatchObject({ ok: false });

      // 11. cancelled half way: offline exactly as before; then again
      const half = await sync(); expect(half.ok, half.error).toBe(true);
      expect(await cancelOfflineReturn({ businessId: id })).toMatchObject({ ok: true });
      expect(await kindNow()).toBe("offline");
      expect((await sync()).ok).toBe(false);
      await expect(withBusiness(id, () => getDb())).rejects.toMatchObject({ reason: "offline_only" });
      await person(pc, local, "400");
      expect(await startOfflineReturn({ businessId: id, deviceId: dev!.id })).toMatchObject({ ok: true });
      let got: string[] = [];
      for (let n = 0; n < 100; n++) { const r = await sync(); expect(r.ok, r.error).toBe(true); got = await left2(); if (!got.length) break; await new Promise((x) => setTimeout(x, 100)); }
      expect(got).toEqual([]);

      // 12. the website holds what the PC holds, the PC's own settings included; opened once
      expect(await countRecords(data, id)).toEqual(await countRecords(pc, local));
      const names2 = async (q: postgres.Sql, b: number) => (await q<{ n: string }[]>`select display_name as n from contacts where business_id = ${b} order by 1`).map((r) => r.n);
      expect(await names2(data, id)).toEqual(await names2(pc, local));
      expect(await names2(data, id)).toEqual(expect.arrayContaining(["One", "359", "400"]));
      expect(await names2(data, id)).not.toContain("6");
      expect((await data`select tax_number_1 as t from businesses where id = ${id}`)[0]!.t).toBe("PC-TAX");
      const opened = await Promise.all([finishOfflineReturn({ businessId: id }), finishOfflineReturn({ businessId: id })]);
      expect(opened.filter((r) => r.ok)).toHaveLength(1);
      expect(await offlineReturnOf(id, null)).toBeNull();
      expect(await kindNow()).toBe(own ? "cloud" : null);
      expect(await data`select 1 from jobs where business_id = ${id} and kind = 'old_reminder'`).toHaveLength(0);
      expect((await db.select({ name: s.devices.name }).from(s.devices).where(sql`business_id = ${id} and revoked_at is null`))).toEqual([{ name: "Shop PC" }]);

      // 13. an ordinary cloud + hub company again, both ways, with its old setups; it could move once more
      await withBusiness(id, () => getDb());
      await person(data, id, "500"); await person(pc, local, "501");
      for (let n = 0; n < 50 && !(await names2(pc, local)).includes("500"); n++) { const r = await sync(); expect(r.ok, r.error).toBe(true); }
      expect(await names2(pc, local)).toEqual(await names2(data, id));
      await lic.checkLicence(a.token, { appVersion: null, lid: null });
      const [l2] = await db.select({ p: s.licences.payload }).from(s.licences).orderBy(sql`id desc`).limit(1);
      expect(l2!.p).toMatchObject({ cloud: true, setups: ["cloud", "hub_sync"], status: "active" });
      expect((await look()).move).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      await control.end({ timeout: 2 }); await pc.end({ timeout: 2 }); if (own) await data.end({ timeout: 2 });
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 240_000);
});
