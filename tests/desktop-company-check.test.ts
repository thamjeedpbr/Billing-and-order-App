import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { ago, changesBetween, setupLabel, standingOf, type LicenceTerms } from "../desktop/src/company-check-core";

/**
 * docs/39 §12 (V1) — the company check with Quikpair: what the PC says changed (desktop/src/company-check-core.ts) and
 * the website's check (/api/licence/check → checkLicence): a new licence only when Super admin changed something.
 */
const DAY = 86400_000;
const base: LicenceTerms = {
  business: "Alpha Traders", plan: "Shop", setups: ["offline_hub"], features: { modules: ["printer"], maxUsers: 3, maxLocations: 1 },
  status: "active", renewBy: new Date(Date.now() + 10 * DAY).toISOString(), graceUntil: new Date(Date.now() + 25 * DAY).toISOString(),
  paidUntil: "2026-12-31T00:00:00.000Z",
};

describe("company check — what changed", () => {
  it("lists the changes from Super admin in the shop's words", () => {
    expect(changesBetween(base, { ...base, renewBy: new Date(Date.now() + 30 * DAY).toISOString() })).toEqual([]); // a renewal alone isn't a change
    expect(changesBetween(null, base)).toEqual([]);
    const now: LicenceTerms = { ...base, business: "Alpha Traders LLC", plan: "Shop Pro", setups: ["offline_hub", "hub_sync"], features: { modules: ["printer", "kitchen", "delivery"], maxUsers: 10, maxLocations: 1 }, paidUntil: "2027-12-31T00:00:00.000Z" };
    expect(changesBetween(base, now)).toEqual([
      "Name: Alpha Traders → Alpha Traders LLC",
      "Plan: Shop → Shop Pro",
      "Setup: This PC keeps the data (A) → Shop PC + cloud sync (B)",
      "Modules: + Kitchen, + Delivery",
      "Users: 3 → 10",
      "Valid until: 31 Dec 2026 → 31 Dec 2027",
    ]);
    expect(changesBetween(base, { ...base, status: "suspended" })).toEqual(["Status: Active → Suspended"]);
    expect(changesBetween(base, { ...base, features: { maxUsers: 3, maxLocations: 1 } })).toEqual(["Modules: all modules"]);
    expect(changesBetween(base, { ...base, features: { modules: [], maxUsers: null, maxLocations: 1 } })).toEqual(["Modules: − Printer", "Users: 3 → no limit"]);
    // an older licence without the paid period: its first appearance isn't a change
    const old: LicenceTerms = { ...base };
    delete old.paidUntil;
    expect(changesBetween(old, base)).toEqual([]);
  });

  it("works out valid / grace / read-only like the app server", () => {
    expect(standingOf(base)).toMatchObject({ plan: "Shop", state: "valid", setup: "This PC keeps the data (A)", paidUntil: base.paidUntil });
    expect(standingOf({ ...base, renewBy: new Date(Date.now() - DAY).toISOString() }).state).toBe("grace");
    expect(standingOf({ ...base, renewBy: new Date(Date.now() - 2 * DAY).toISOString(), graceUntil: new Date(Date.now() - DAY).toISOString() }).state).toBe("read_only");
    expect(standingOf({ ...base, status: "suspended" }).state).toBe("read_only");
    expect(setupLabel(["direct"])).toBe("Your own database (D)");
    expect(setupLabel([])).toBe("Website only");
  });

  it("says when it last checked", () => {
    const now = new Date(2026, 11, 8, 18, 0).getTime();
    expect(ago(null, now)).toBe("never");
    expect(ago(now - 30_000, now)).toBe("just now");
    expect(ago(now - 12 * 60_000, now)).toBe("12 min ago");
    expect(ago(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(ago(new Date(2026, 11, 7, 9, 2).getTime(), now)).toBe("yesterday 09:02");
    expect(ago(new Date(2026, 11, 1, 9, 2).getTime(), now)).toBe("1 Dec 2026");
  });
});

// the website's check, on a control database of its own (like tests/licensing.test.ts)
const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("company check — the website", () => {
  it("signs a new licence only when Super admin changed something", async () => {
    const name = `bo_chk_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const keep = { u: process.env.DATABASE_URL, d: process.env.DATABASE_DIRECT_URL, k: process.env.LICENCE_PRIVATE_KEY };
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    process.env.LICENCE_PRIVATE_KEY = b64(await crypto.subtle.exportKey("pkcs8", privateKey));
    const PUB = b64(await crypto.subtle.exportKey("raw", publicKey));
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const lic = await import("../src/lib/services/licensing");
      const { verifyLicence } = await import("../src/lib/licence/licence");
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");
      await migrateDatabase(sql);
      const db = await getControlDb();

      const [b] = await db.insert(s.businesses).values({ name: "Alpha Traders" }).returning();
      const [plan] = await db.insert(s.plans).values({ name: "Shop", setups: ["offline_hub"], checkinDays: 30, graceDays: 15, devicesIncluded: 2, features: { modules: ["printer"], maxUsers: 3 } }).returning();
      const periodEnd = new Date(Date.now() + 365 * DAY);
      await db.insert(s.subscriptions).values({ businessId: b!.id, planId: plan!.id, status: "active", periodEnd, devicesAllowed: 2 });
      const key = await lic.createActivationKey(b!.id, { usesAllowed: 1, expiresAt: null, note: null }, null);
      const a = await lic.activateWithKey(key, { machineHash: "a".repeat(64), name: "PC 1", platform: "darwin", appVersion: "0.2.0" });
      const first = (await verifyLicence(a.licence, PUB))!;
      expect(first.paidUntil).toBe(periodEnd.toISOString());

      // nothing changed: no new licence, one small answer with the PC count
      const same = await lic.checkLicence(a.token, { appVersion: "0.2.1", lid: first.lid });
      expect(same.licence).toBeNull();
      expect(same.pcs).toEqual({ used: 1, allowed: 2 });
      const rows = async () => (await db.select().from(s.licences)).length;
      const n0 = await rows();
      await lic.checkLicence(a.token, { appVersion: "0.2.1", lid: first.lid });
      expect(await rows()).toBe(n0); // the hourly check adds no licence rows

      // a licence id the PC doesn't hold (or none): a fresh one
      expect((await lic.checkLicence(a.token, { appVersion: null, lid: null })).licence).toBeTruthy();
      // backups to Google Drive (docs/38 §14): our client comes with the check; half filled in or cleared = none
      const ask = async () => (await lic.checkLicence(a.token, { appVersion: null, lid: null })).gdrive;
      const was = { id: process.env.GDRIVE_CLIENT_ID, secret: process.env.GDRIVE_CLIENT_SECRET };
      try {
        delete process.env.GDRIVE_CLIENT_ID; delete process.env.GDRIVE_CLIENT_SECRET;
        expect(await ask()).toBeNull();
        process.env.GDRIVE_CLIENT_ID = "t.apps.googleusercontent.com";
        expect(await ask()).toBeNull();
        process.env.GDRIVE_CLIENT_SECRET = "s";
        expect(await ask()).toEqual({ id: "t.apps.googleusercontent.com", secret: "s" });
      } finally {
        for (const [k, v] of [["GDRIVE_CLIENT_ID", was.id], ["GDRIVE_CLIENT_SECRET", was.secret]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      expect((await lic.checkLicence(a.token, { appVersion: null, lid: 999999 })).licence).toBeTruthy();

      // Super admin changes the plan: the next check brings it
      await db.update(s.plans).set({ name: "Shop Pro", features: { modules: ["printer", "kitchen"], maxUsers: 10 } }).where(eq(s.plans.id, plan!.id));
      const held = (await verifyLicence((await lic.checkLicence(a.token, { appVersion: null, lid: null })).licence!, PUB))!;
      const before = { ...held };
      await db.update(s.plans).set({ name: "Shop Max" }).where(eq(s.plans.id, plan!.id));
      const changed = await lic.checkLicence(a.token, { appVersion: null, lid: held.lid });
      const p = (await verifyLicence(changed.licence!, PUB))!;
      expect(p).toMatchObject({ plan: "Shop Max", features: { modules: ["printer", "kitchen"], maxUsers: 10 }, status: "active" });
      expect(before.plan).toBe("Shop Pro");
      // …and then it's quiet again
      expect((await lic.checkLicence(a.token, { appVersion: null, lid: p.lid })).licence).toBeNull();

      // validity changed (a payment recorded): a new licence with the new date
      const later = new Date(Date.now() + 700 * DAY);
      await db.update(s.subscriptions).set({ periodEnd: later }).where(eq(s.subscriptions.businessId, b!.id));
      const paid = (await verifyLicence((await lic.checkLicence(a.token, { appVersion: null, lid: p.lid })).licence!, PUB))!;
      expect(paid.paidUntil).toBe(later.toISOString());

      // suspended in Super admin: read-only at the next check
      await db.update(s.subscriptions).set({ status: "suspended" }).where(eq(s.subscriptions.businessId, b!.id));
      const susp = (await verifyLicence((await lic.checkLicence(a.token, { appVersion: null, lid: paid.lid })).licence!, PUB))!;
      expect(susp.status).toBe("suspended");
      expect((await lic.checkLicence(a.token, { appVersion: null, lid: susp.lid })).licence).toBeNull(); // no new row every hour while suspended

      // the business renamed in Super admin reaches the PC
      await db.update(s.subscriptions).set({ status: "active" }).where(eq(s.subscriptions.businessId, b!.id));
      await db.update(s.businesses).set({ name: "Alpha Traders LLC" }).where(eq(s.businesses.id, b!.id));
      const renamed = (await verifyLicence((await lic.checkLicence(a.token, { appVersion: null, lid: susp.lid })).licence!, PUB))!;
      expect(renamed).toMatchObject({ business: "Alpha Traders LLC", status: "active" });

      // an unknown token is refused
      await expect(lic.checkLicence("x".repeat(43), { appVersion: null, lid: null })).rejects.toThrow(/isn't registered/);
    } finally {
      await sql.end();
      process.env.DATABASE_URL = keep.u; process.env.DATABASE_DIRECT_URL = keep.d; process.env.LICENCE_PRIVATE_KEY = keep.k;
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});

describe("company details in the Sync result (V2)", () => {
  it("lists the registered details that changed, not their first copy", async () => {
    const { changesBetween } = await import("../desktop/src/company-check-core");
    const base = { business: "Gamma Stores", plan: "Desk", status: "active", renewBy: "2027-01-01", graceUntil: "2027-01-15" };
    const c1 = { v: 1, name: "Gamma Stores", country: "IN", taxNumber: "32ABCDE1234F1Z4", shopType: "general", shopName: "Gamma Main", address: "12 MG Road",
      phone: "+919847012345", state: "Kerala", stateCode: "32", ownerName: "Anil", ownerEmail: "anil@example.com" };
    expect(changesBetween({ ...base }, { ...base, company: c1 })).toEqual([]);
    const c2 = { ...c1, v: 2, name: "Gamma Stores LLC", taxNumber: "32ABCDE1234F1Z5", address: "14 MG Road" };
    expect(changesBetween({ ...base, company: c1 }, { ...base, business: "Gamma Stores LLC", company: c2 })).toEqual([
      "Name: Gamma Stores → Gamma Stores LLC", "GSTIN: 32ABCDE1234F1Z4 → 32ABCDE1234F1Z5", "Shop address: 12 MG Road → 14 MG Road",
    ]);
  });
});
