import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Desktop licences (docs/19 §4–6) on a control database of its own: activation by key, the signature, the PC limit,
 * reinstalling on the same PC, renewal, blocking a PC, an ended plan, and tampering. (Activation by sign-in uses
 * Supabase Auth and is not run here.)
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const machine = (n: number) => n.toString(16).padStart(64, "a");

run("desktop licences", () => {
  it("activates, limits PCs, renews, blocks and can't be forged", async () => {
    const name = `bo_lic_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    process.env.LICENCE_PRIVATE_KEY = b64(await crypto.subtle.exportKey("pkcs8", privateKey));
    const PUB = b64(await crypto.subtle.exportKey("raw", publicKey));
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const lic = await import("../src/lib/services/licensing");
      const { verifyLicence, licenceState } = await import("../src/lib/licence/licence");
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");
      const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
      await migrateDatabase(sql);
      const db = await getControlDb();

      const [b] = await db.insert(s.businesses).values({ name: "Licence Shop" }).returning();
      const pc = (n: number) => ({ machineHash: machine(n), name: `PC ${n}`, platform: "win32", appVersion: "0.1.0" });
      // no plan yet → refused
      const key0 = await lic.createActivationKey(b!.id, { usesAllowed: 5, expiresAt: null, note: null }, null);
      await expect(lic.activateWithKey(key0, pc(1))).rejects.toThrow(/No plan/);

      const [plan] = await db.insert(s.plans).values({ name: "Desk 1", setups: ["offline_hub"], checkinDays: 30, graceDays: 15, devicesIncluded: 1 }).returning();
      await db.insert(s.subscriptions).values({ businessId: b!.id, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 1 });

      // activate PC 1 with a key (typed in lower case with spaces — still fine)
      const a1 = await lic.activateWithKey(` ${key0.toLowerCase()} `, pc(1));
      expect(a1.nodeCode).toBe("S1");
      const p1 = await verifyLicence(a1.licence, PUB);
      expect(p1).toMatchObject({ bid: b!.id, machine: machine(1), status: "active", node: "S1", plan: "Desk 1" });
      expect(licenceState(p1!).state).toBe("valid");
      // renew-by is the plan's 30 days, grace 15 more
      expect(Math.round((new Date(p1!.renewBy).getTime() - Date.now()) / 86400_000)).toBe(30);

      // the plan allows 1 PC: a second PC is refused; the same PC again (reinstall) keeps its slot and series
      await expect(lic.activateWithKey(key0, pc(2))).rejects.toThrow(/All 1 PC/);
      const again = await lic.activateWithKey(key0, pc(1));
      expect(again.nodeCode).toBe("S1");
      expect((await lic.devicesOf(b!.id)).filter((d) => !d.revokedAt)).toHaveLength(1);

      // renew with the device token
      const r = await lic.renewLicence(again.token, { appVersion: "0.1.1" });
      expect((await verifyLicence(r.licence, PUB))?.status).toBe("active");
      await expect(lic.renewLicence(a1.token, { appVersion: null })).rejects.toThrow(/isn't registered/); // the old token was replaced

      // blocking the PC: its next licence is "revoked" → read-only at once; the slot is free for another PC
      const [dev] = await db.select().from(s.devices).where(eq(s.devices.businessId, b!.id));
      await lic.revokeDevice(b!.id, dev!.id, null);
      const blocked = await verifyLicence((await lic.renewLicence(again.token, { appVersion: null })).licence, PUB);
      expect(blocked?.status).toBe("revoked");
      expect(licenceState(blocked!).state).toBe("read_only");
      const a2 = await lic.activateWithKey(key0, pc(2));
      expect(a2.nodeCode).toBe("S2"); // a new PC never reuses a series

      // an ended plan: renewal says "expired" (read-only); a new activation is refused
      await db.update(s.subscriptions).set({ periodEnd: new Date(Date.now() - 40 * 86400_000) }).where(eq(s.subscriptions.businessId, b!.id));
      expect((await verifyLicence((await lic.renewLicence(a2.token, { appVersion: null })).licence, PUB))?.status).toBe("expired");
      await expect(lic.activateWithKey(key0, pc(3))).rejects.toThrow(/plan has ended/);

      // keys: used up / withdrawn
      const one = await lic.createActivationKey(b!.id, { usesAllowed: 1, expiresAt: null, note: null }, null);
      await db.update(s.subscriptions).set({ periodEnd: new Date(Date.now() + 30 * 86400_000), devicesAllowed: 5 }).where(eq(s.subscriptions.businessId, b!.id));
      await lic.activateWithKey(one, pc(4));
      await expect(lic.activateWithKey(one, pc(5))).rejects.toThrow(/isn't valid/);
      await expect(lic.activateWithKey("BOAPP-NOPE-NOPE-NOPE", pc(5))).rejects.toThrow(/isn't valid/);
      // the server can't sign (no private key): refused, and a one-use key is NOT spent — it works once the key is set
      const spare = await lic.createActivationKey(b!.id, { usesAllowed: 1, expiresAt: null, note: null }, null);
      const saved = process.env.LICENCE_PRIVATE_KEY;
      delete process.env.LICENCE_PRIVATE_KEY;
      await expect(lic.activateWithKey(spare, pc(4))).rejects.toThrow(/Licensing isn't set up/);
      process.env.LICENCE_PRIVATE_KEY = saved;
      expect((await lic.activateWithKey(spare, pc(4))).nodeCode).toBeTruthy();
      await expect(lic.activateWithKey(spare, pc(4))).rejects.toThrow(/isn't valid/);

      // offline activation: a PC code in, an activation code out; the licence runs for the plan's offline period
      await db.update(s.plans).set({ offlineLicenceDays: 200 }).where(eq(s.plans.id, plan!.id));
      await db.update(s.subscriptions).set({ periodEnd: new Date(Date.now() + 365 * 86400_000) }).where(eq(s.subscriptions.businessId, b!.id));
      const pcCode = `BOPC-${Buffer.from(JSON.stringify({ v: 1, m: machine(9), n: "0123456789ab", h: "Back office", p: "win32", a: "0.2.0" })).toString("base64url")}`;
      const off = await lic.activateOffline(b!.id, `${pcCode.slice(0, 30)}\n ${pcCode.slice(30)}`, null); // broken over lines by a chat app
      expect(off.code).toMatch(/^BOACT-/);
      const back = JSON.parse(Buffer.from(off.code.slice(6), "base64url").toString());
      expect(back.n).toBe("0123456789ab");
      const offLic = await verifyLicence(back.l, PUB);
      expect(offLic).toMatchObject({ machine: machine(9), status: "active" });
      expect(Math.round((new Date(offLic!.renewBy).getTime() - Date.now()) / 86400_000)).toBe(200);
      expect((await lic.renewLicence(back.t, { appVersion: null })).licence).toBeTruthy(); // its token renews online too
      await expect(lic.activateOffline(b!.id, "BOPC-garbage", null)).rejects.toThrow(/PC code/);

      // forging: a changed payload or another key fails the signature
      const [body, sig] = a2.licence.split(".");
      const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), status: "active", renewBy: "2099-01-01T00:00:00Z" })).toString("base64url");
      expect(await verifyLicence(`${forged}.${sig}`, PUB)).toBeNull();
      const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
      expect(await verifyLicence(a2.licence, b64(await crypto.subtle.exportKey("raw", other.publicKey)))).toBeNull();
      await sql.end();
    } finally {
      await new Promise((r) => setTimeout(r, 300));
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
