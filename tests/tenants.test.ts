import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * A database per business (docs/20): a control database plus two business databases on the test server — migrations,
 * the "is this database usable" check, creating a business in its database, and routing: withBusiness() opens the right
 * database and neither business can see the other's data. All three databases are created and dropped here.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("database per business", () => {
  it("migrates, checks, creates and routes — and keeps businesses apart", async () => {
    const stamp = Date.now();
    const names = { ctl: `bo_ctl_${stamp}`, a: `bo_a_${stamp}`, b: `bo_b_${stamp}`, other: `bo_x_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    // the control database for this test, and the key that seals stored addresses
    process.env.DATABASE_URL = dbUrl(names.ctl);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    try {
      const { migrateDatabase, schemaVersion, SCHEMA_VERSION } = await import("../src/lib/db/migrate");
      const { checkDatabase, createBusinessInDatabase, recordTenant, markTenant, tenantsToMigrate, migrateTenant } = await import("../src/lib/services/tenants");
      const { seal, open } = await import("../src/lib/db/secret-box");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const { getDb, getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");

      // sealed addresses round-trip and never contain the password in clear
      const sealed = await seal("postgres://u:secret@h:5432/d");
      expect(sealed).not.toContain("secret");
      expect(await open(sealed)).toBe("postgres://u:secret@h:5432/d");

      // the control database
      const ctl = postgres(dbUrl(names.ctl), { max: 1, onnotice: () => {} });
      expect((await migrateDatabase(ctl)).version).toBe(SCHEMA_VERSION);
      expect((await migrateDatabase(ctl)).applied).toBe(0); // again: nothing to do
      await ctl.end();

      // a database with someone else's tables is refused; an empty one is accepted
      const other = postgres(dbUrl(names.other), { max: 1, onnotice: () => {} });
      await other`create table their_stuff (id int)`;
      await other.end();
      const refused = await checkDatabase(dbUrl(names.other));
      expect(refused.ok).toBe(false);
      expect(await checkDatabase(dbUrl(names.a))).toMatchObject({ ok: true, fresh: true });
      expect((await checkDatabase("not a url")).ok).toBe(false);

      // two businesses in the control directory, each with its own database
      const control = await getControlDb();
      const [ba] = await control.insert(s.businesses).values({ name: "Shop A" }).returning();
      const [bb] = await control.insert(s.businesses).values({ name: "Shop B" }).returning();
      for (const [b, n] of [[ba!, names.a], [bb!, names.b]] as const) {
        await recordTenant(b.id, "cloud", dbUrl(n), null);
        const { version } = await createBusinessInDatabase(dbUrl(n), { businessId: b.id, name: b.name, shopName: "Main", state: "Kerala", stateCode: "32", owner: { authUserId: crypto.randomUUID(), name: "Owner", email: `${n}@test.local` } });
        expect(version).toBe(SCHEMA_VERSION);
        await markTenant(b.id, "ready", version, null);
      }
      // up to date: nothing to migrate. Custom SQL changed since a database last ran it (the sync rules' local tables
      // — no new numbered migration): that database is migrated again, and then it is up to date
      expect((await tenantsToMigrate()).map((t) => t.businessId)).toEqual([]);
      await control.update(s.tenantDatabases).set({ customSqlHash: "older" }).where((await import("drizzle-orm")).eq(s.tenantDatabases.businessId, ba!.id));
      expect((await tenantsToMigrate()).map((t) => t.businessId)).toEqual([ba!.id]);
      expect((await migrateTenant(ba!.id)).ok).toBe(true);
      expect(await tenantsToMigrate()).toEqual([]);

      // creating the same business again is a no-op; the database now holds a business, so another is refused
      await createBusinessInDatabase(dbUrl(names.a), { businessId: ba!.id, name: "Shop A", shopName: "Main", state: "Kerala", stateCode: "32", owner: { authUserId: crypto.randomUUID(), name: "Owner", email: "x@test.local" } });
      expect((await checkDatabase(dbUrl(names.a), 999_999)).ok).toBe(false);

      // routing: each scope sees its own business only, with the same id as in the control database
      const see = (bid: number) => withBusiness(bid, async () => (await getDb()).select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses));
      expect(await see(ba!.id)).toEqual([{ id: ba!.id, name: "Shop A" }]);
      expect(await see(bb!.id)).toEqual([{ id: bb!.id, name: "Shop B" }]);
      // a product written in A is invisible in B
      await withBusiness(ba!.id, async () => {
        const db = await getDb();
        const [unit] = await db.select({ id: s.units.id }).from(s.units).limit(1);
        await db.insert(s.products).values({ businessId: ba!.id, name: "Only in A", sku: "A1", unitId: unit!.id });
      });
      const productsIn = (bid: number) => withBusiness(bid, async () => (await getDb()).select({ name: s.products.name }).from(s.products));
      expect((await productsIn(ba!.id)).map((p) => p.name)).toContain("Only in A");
      expect(await productsIn(bb!.id)).toEqual([]);
      // businesses without their own database stay in the control database
      expect((await withBusiness(null, async () => (await getDb()).select({ id: s.businesses.id }).from(s.businesses))).length).toBe(2);

      // a business behind the current version is not opened (the app shows "being updated")
      await control.update(s.tenantDatabases).set({ schemaVersion: SCHEMA_VERSION - 1 }).where((await import("drizzle-orm")).eq(s.tenantDatabases.businessId, bb!.id));
      const { tenantById } = await import("../src/lib/db/tenant");
      void tenantById; // (per-request cache — a fresh call below reads the new version)
      await expect(withBusiness(bb!.id, async () => getDb())).rejects.toMatchObject({ reason: "updating" });

      // Supabase's Direct connection (IPv6 only) is refused before anything is opened; its pooler and other hosts aren't
      const { checkSameBusiness, checkDeviceLogin, directAddressError } = await import("../src/lib/services/tenants");
      const { checkLogDatabase } = await import("../src/lib/services/log-databases");
      const directUrl = "postgres://postgres:pw@db.abcdefghijklmnopqrst.supabase.co:5432/postgres";
      const refusal = { ok: false, error: expect.stringMatching(/Direct connection/) };
      expect(await checkDatabase(directUrl)).toMatchObject(refusal);
      expect(await checkSameBusiness(directUrl, ba!.id)).toMatchObject(refusal);
      expect(await checkDeviceLogin(directUrl, ba!.id)).toMatchObject(refusal);
      expect(await checkLogDatabase(directUrl, ba!.id)).toMatchObject(refusal);
      expect(directAddressError("postgres://postgres.abc:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres")).toBeNull();
      expect(directAddressError(dbUrl(names.a))).toBeNull();
      // a move opens one address only, but refuses either of them
      const { moveBusiness } = await import("../src/lib/services/tenant-move");
      const [bc] = await control.insert(s.businesses).values({ name: "Shop C" }).returning();
      await expect(moveBusiness(bc!.id, directUrl, dbUrl(names.other))).rejects.toMatchObject({ field: "databaseUrl", message: expect.stringMatching(/Direct connection/) });
      await expect(moveBusiness(bc!.id, dbUrl(names.other), directUrl)).rejects.toMatchObject({ field: "directUrl" });

      // an update that can't connect changes nothing, so the business stays open on this version — but it is reported,
      // stays on the list for the next run, and a newer build (one more migration) wouldn't open it
      const { eq } = await import("drizzle-orm");
      const rowA = async () => (await control.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, ba!.id)))[0]!;
      const updatesVia = async (to: string) => control.update(s.tenantDatabases).set({ directUrlSealed: await seal(to), customSqlHash: "older" }).where(eq(s.tenantDatabases.businessId, ba!.id));
      await updatesVia("postgres://u:pw@127.0.0.1:1/none");
      expect(await migrateTenant(ba!.id)).toMatchObject({ ok: false, version: SCHEMA_VERSION, error: expect.stringMatching(/Couldn't connect.*ECONNREFUSED/) });
      expect(await rowA()).toMatchObject({ status: "ready", schemaVersion: SCHEMA_VERSION, lastError: expect.stringMatching(/Couldn't connect/) });
      expect(await see(ba!.id)).toEqual([{ id: ba!.id, name: "Shop A" }]);
      expect((await tenantsToMigrate()).map((t) => t.businessId)).toContain(ba!.id);
      const { tenantReady } = await import("../src/lib/db/tenant");
      expect(tenantReady({ businessId: ba!.id, kind: "cloud", url: null, status: "ready", schemaVersion: SCHEMA_VERSION - 1 })).toMatchObject({ reason: "updating" });

      // an update that connects and then fails still closes the business
      const clash = postgres(dbUrl(names.other), { max: 1, onnotice: () => {} });
      await clash`create table businesses (id int)`;
      await clash.end();
      await updatesVia(dbUrl(names.other));
      expect((await migrateTenant(ba!.id)).ok).toBe(false);
      expect((await rowA()).status).toBe("needs_attention");
      await expect(withBusiness(ba!.id, async () => getDb())).rejects.toMatchObject({ reason: "updating" });
      // reached again: open, and the error is gone
      await updatesVia(dbUrl(names.a));
      expect((await migrateTenant(ba!.id)).ok).toBe(true);
      expect(await rowA()).toMatchObject({ status: "ready", lastError: null });

      const verB = postgres(dbUrl(names.b), { max: 1, onnotice: () => {} });
      expect(await schemaVersion(verB)).toBe(SCHEMA_VERSION);
      await verB.end();
    } finally {
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
