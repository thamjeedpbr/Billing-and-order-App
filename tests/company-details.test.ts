import "../src/lib/env/load";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * docs/39 §12.6 (V2): an offline company's details kept in Super admin travel inside its PCs' licences. Saving them
 * raises the version and makes the next check sign a new licence; an unchanged company doesn't (jsonb key order
 * included). On the PC a newer version is applied to the business and its registered shop, an older one is not.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const machine = (n: number) => n.toString(16).padStart(64, "b");

async function freshDb(prefix: string) {
  const name = `${prefix}_${Date.now()}`;
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  process.env.DATABASE_URL = dbUrl(name);
  process.env.DATABASE_DIRECT_URL = dbUrl(name);
  const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
  const { migrateDatabase } = await import("../src/lib/db/migrate");
  await migrateDatabase(sql);
  return { sql, drop: async () => { await sql.end(); await new Promise((r) => setTimeout(r, 300)); await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {}); await admin.end(); } };
}

run("company details (V2)", () => {
  // one database for both (the control client is kept per process); the PC's business is the first one in it
  let t: Awaited<ReturnType<typeof freshDb>>;
  beforeAll(async () => { t = await freshDb("bo_cd"); }, 60_000);
  afterAll(async () => { await t?.drop(); });

  it("the PC applies a newer version to its business and registered shop", async () => {
    {
      const { applyCompanyDetails } = await import("../src/lib/desktop/company-details");
      const { getControlDb } = await import("../src/lib/db/client");
      const { countryByCode } = await import("../src/lib/countries");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getControlDb();
      const [b] = await db.insert(s.businesses).values({ name: "Gamma Stores", countryId: countryByCode("IN")!.id, taxNumber1: "OLD" }).returning();
      const [other] = await db.insert(s.locations).values({ businessId: b!.id, code: "A", name: "First", country: "IN" }).returning();
      const [loc] = await db.insert(s.locations).values({ businessId: b!.id, code: "MAIN", name: "Gamma Main", country: "IN" }).returning();
      await db.update(s.businesses).set({ settings: { setup: "offline_hub", registeredV: 1, registeredLocationId: loc!.id } }).where(eq(s.businesses.id, b!.id));
      const c = { v: 2, name: "Gamma Stores LLC", country: "IN", taxNumber: "32ABCDE1234F1Z5", shopType: "general", shopName: "Gamma MG Road", address: "14 MG Road",
        phone: "+919847012345", state: "Kerala", stateCode: "32", ownerName: "Anil", ownerEmail: "anil@example.com" };

      expect(await applyCompanyDetails(c)).toBe(true);
      const [nb] = await db.select().from(s.businesses).where(eq(s.businesses.id, b!.id));
      expect(nb).toMatchObject({ name: "Gamma Stores LLC", taxNumber1: "32ABCDE1234F1Z5" });
      expect((nb!.settings as Record<string, unknown>)).toMatchObject({ setup: "offline_hub", registeredV: 2, registeredLocationId: loc!.id });
      const [nl] = await db.select().from(s.locations).where(eq(s.locations.id, loc!.id));
      expect(nl).toMatchObject({ name: "Gamma MG Road", addressLine1: "14 MG Road", mobile: "+919847012345", state: "Kerala", stateCode: "32" });
      expect((await db.select().from(s.locations).where(eq(s.locations.id, other!.id)))[0]?.name).toBe("First"); // only the registered shop

      // the same or an older version: nothing happens
      expect(await applyCompanyDetails(c)).toBe(false);
      expect(await applyCompanyDetails({ ...c, v: 1, name: "Old" })).toBe(false);
      expect((await db.select().from(s.businesses).where(eq(s.businesses.id, b!.id)))[0]?.name).toBe("Gamma Stores LLC");
    }
  }, 120_000);
  it("Super admin's details go into the licence, and a change makes a new one", async () => {
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    process.env.LICENCE_PRIVATE_KEY = b64(await crypto.subtle.exportKey("pkcs8", privateKey));
    const PUB = b64(await crypto.subtle.exportKey("raw", publicKey));
    {
      const lic = await import("../src/lib/services/licensing");
      const { saveCompanyDetailsIn, detailsOnPcs } = await import("../src/lib/services/company-details");
      const { verifyLicence } = await import("../src/lib/licence/licence");
      const { getControlDb } = await import("../src/lib/db/client");
      const { countryByCode } = await import("../src/lib/countries");
      const s = await import("../src/lib/db/schema");
      const db = await getControlDb();
      const IN = countryByCode("IN")!, SA = countryByCode("SA")!;

      const [b] = await db.insert(s.businesses).values({ name: "Gamma Stores", countryId: IN.id }).returning();
      await db.insert(s.tenantDatabases).values({ businessId: b!.id, kind: "offline", status: "ready" });
      const [plan] = await db.insert(s.plans).values({ name: "Desk", setups: ["offline_hub"], checkinDays: 30, graceDays: 15, devicesIncluded: 2 }).returning();
      await db.insert(s.subscriptions).values({ businessId: b!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 2 });

      const input = { businessId: b!.id, name: "Gamma Stores", countryId: IN.id, taxNumber: "32ABCDE1234F1Z4", shopName: "Gamma Main", address: "12 MG Road, Kochi",
        phone: "9847012345", state: "Kerala", stateCode: "32", ownerName: "Anil Kumar", ownerEmail: "anil@example.com" };
      expect(await saveCompanyDetailsIn(db, input, null)).toEqual({ v: 1 });

      // a website company keeps its details in its own Settings › Business
      const [web] = await db.insert(s.businesses).values({ name: "Web Co", countryId: IN.id }).returning();
      await expect(saveCompanyDetailsIn(db, { ...input, businessId: web!.id }, null)).rejects.toThrow(/only for offline/);

      const key = await lic.createActivationKey(b!.id, { usesAllowed: 5, expiresAt: null, note: null }, null);
      const a = await lic.activateWithKey(key, { machineHash: machine(1), name: "SHOP-PC", platform: "win32", appVersion: "0.1.0" });
      const p1 = await verifyLicence(a.licence, PUB);
      expect(p1?.company).toMatchObject({ v: 1, name: "Gamma Stores", country: "IN", taxNumber: "32ABCDE1234F1Z4", shopName: "Gamma Main", phone: "+919847012345", state: "Kerala", stateCode: "32" });

      // nothing changed → the check signs nothing new (the stored payload's keys come back reordered by jsonb)
      const same = await lic.checkLicence(a.token, { appVersion: "0.1.0", lid: p1!.lid });
      expect(same.licence).toBeNull();

      // a PC has activated: the country is locked
      await expect(saveCompanyDetailsIn(db, { ...input, countryId: SA.id }, null)).rejects.toThrow(/country can't change/);
      expect(await saveCompanyDetailsIn(db, { ...input, name: "Gamma Stores LLC", taxNumber: "32ABCDE1234F1Z5" }, null)).toEqual({ v: 2 });
      expect((await detailsOnPcs(db, b!.id))[0]).toMatchObject({ v: 1 });
      const changed = await lic.checkLicence(a.token, { appVersion: "0.1.0", lid: p1!.lid });
      const p2 = await verifyLicence(changed.licence, PUB);
      expect(p2).toMatchObject({ business: "Gamma Stores LLC", company: { v: 2, name: "Gamma Stores LLC", taxNumber: "32ABCDE1234F1Z5" } });
      expect((await detailsOnPcs(db, b!.id))[0]).toMatchObject({ v: 2, node: "S1" });
    }
  }, 120_000);

});
