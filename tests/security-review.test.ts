import "../src/lib/env/load";
import { describe, it, expect, vi, afterEach } from "vitest";
import postgres from "postgres";
import { hashSecret, verifySecret } from "@/lib/desktop/local-auth";
import { clientIp } from "@/lib/licence/http";

/**
 * The 2026-10-23 security review's findings, ported to main: a damaged desktop password hash, the address the failure
 * caps count by, and the PC first-sign-in password check (only a registered PC, only its own business's logins — for
 * synced PCs and setup D PCs alike).
 */

describe("desktop password hash", () => {
  it("a damaged hash is a wrong password, never a thrown error", async () => {
    const good = await hashSecret("counter-pass-1");
    expect(await verifySecret("counter-pass-1", good)).toBe(true);
    const [kind, n, r, p, salt, key] = good.split("$");
    for (const bad of [
      [kind, "", r, p, salt, key], [kind, "abc", r, p, salt, key], [kind, "1000", r, p, salt, key], // N missing / not a number / not a power of two
      [kind, n, "0", p, salt, key], [kind, n, r, "-1", salt, key], [kind, n, r, p, salt, ""], [kind, n, r, p, "", key],
      [kind, "1099511627776", r, p, salt, key], // too large for scrypt's memory limit: scrypt throws, we say "wrong"
    ]) expect(await verifySecret("counter-pass-1", bad.join("$"))).toBe(false);
  });
});

describe("client address for the failure caps", () => {
  const req = (h: Record<string, string>) => new Request("https://x.test/api", { headers: h });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("never trusts a caller's own x-forwarded-for", () => {
    vi.stubEnv("VERCEL", ""); vi.stubEnv("TRUST_PROXY", "");
    expect(clientIp(req({ "x-forwarded-for": "1.2.3.4" }))).toBe("unknown");
    expect(clientIp(req({ "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" }))).toBe("5.6.7.8");
  });
  it("Vercel: its x-forwarded-for", () => {
    vi.stubEnv("VERCEL", "1"); vi.stubEnv("TRUST_PROXY", "");
    expect(clientIp(req({ "x-forwarded-for": "1.2.3.4, 9.9.9.9" }))).toBe("1.2.3.4");
  });
  it("behind our nginx (TRUST_PROXY=1): X-Real-IP only — a sent cf-connecting-ip or x-forwarded-for is ignored", () => {
    vi.stubEnv("TRUST_PROXY", "1");
    expect(clientIp(req({ "x-real-ip": "10.0.0.7", "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" }))).toBe("10.0.0.7");
    expect(clientIp(req({ "cf-connecting-ip": "5.6.7.8" }))).toBe("unknown");
  });
});

describe("/api/sync/login without a device token", () => {
  it("is refused before anything else (no open password check)", async () => {
    const { POST } = await import("../src/app/api/sync/login/route");
    const res = await POST(new Request("https://x.test/api/sync/login", { method: "POST", body: JSON.stringify({ email: "a@b.test", password: "x" }) }));
    expect(res.status).toBe(401);
    const res2 = await POST(new Request("https://x.test/api/sync/login", { method: "POST", headers: { Authorization: "Bearer short" }, body: "{}" }));
    expect(res2.status).toBe(401);
  });
});

// Supabase Auth stands in: an email maps to an auth user id, the password must be "right"
const USERS: Record<string, string> = {
  "own@a.test": "00000000-0000-4000-8000-00000000000a",
  "other@b.test": "00000000-0000-4000-8000-00000000000b",
};
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: async ({ email, password }: { email: string; password: string }) =>
        USERS[email] && password === "right" ? { data: { user: { id: USERS[email] } }, error: null } : { data: { user: null }, error: { message: "Invalid login" } },
      signOut: async () => ({}),
    },
  }),
}));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("PC first sign-in: only a registered PC, only its own business", () => {
  it("confirms the PC's own business's logins (sync and setup D plans) and answers 'wrong' for everyone else", async () => {
    const name = `bo_secrev_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const before = { u: process.env.DATABASE_URL, d: process.env.DATABASE_DIRECT_URL, k: process.env.LICENCE_PRIVATE_KEY };
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const lic = await import("../src/lib/services/licensing");
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      await migrateDatabase(sql);
      const db = await getControlDb();
      const pc = (n: number) => ({ machineHash: n.toString(16).padStart(64, "c"), name: `PC ${n}`, platform: "win32", appVersion: "0.2.9" });

      // business A on setup D (no cloud sync in its plan), business B on setup B
      const [a] = await db.insert(s.businesses).values({ name: "A" }).returning();
      const [b] = await db.insert(s.businesses).values({ name: "B" }).returning();
      const [planD] = await db.insert(s.plans).values({ name: "D", setups: ["direct", "offline_hub"], checkinDays: 30, graceDays: 15, devicesIncluded: 2 }).returning();
      const [planB] = await db.insert(s.plans).values({ name: "B", setups: ["hub_sync"], checkinDays: 30, graceDays: 15, devicesIncluded: 2 }).returning();
      const end = new Date(Date.now() + 365 * 86400_000);
      await db.insert(s.subscriptions).values([
        { businessId: a!.id, planId: planD!.id, status: "active", periodEnd: end, devicesAllowed: 2 },
        { businessId: b!.id, planId: planB!.id, status: "active", periodEnd: end, devicesAllowed: 2 },
      ]);
      await db.insert(s.loginDirectory).values([{ authUserId: USERS["own@a.test"]!, businessId: a!.id }, { authUserId: USERS["other@b.test"]!, businessId: b!.id }]);
      const tokA = (await lic.activateWithKey(await lic.createActivationKey(a!.id, { usesAllowed: 1, expiresAt: null, note: null }, null), pc(1))).token;
      const tokB = (await lic.activateWithKey(await lic.createActivationKey(b!.id, { usesAllowed: 1, expiresAt: null, note: null }, null), pc(2))).token;

      // setup D PC (plan without sync): its own business's login is confirmed
      expect(await lic.checkLoginForPc(tokA, "own@a.test", "right")).toEqual({ authUserId: USERS["own@a.test"] });
      // another business's correct password: "wrong", exactly like a wrong password
      await expect(lic.checkLoginForPc(tokA, "other@b.test", "right")).rejects.toThrow("Wrong email or password");
      await expect(lic.checkLoginForPc(tokA, "own@a.test", "nope")).rejects.toThrow("Wrong email or password");
      // synced PC of B: its own login only
      expect(await lic.checkLoginForPc(tokB, "other@b.test", "right")).toEqual({ authUserId: USERS["other@b.test"] });
      await expect(lic.checkLoginForPc(tokB, "own@a.test", "right")).rejects.toThrow("Wrong email or password");
      // an unknown token, and a blocked PC: refused
      await expect(lic.checkLoginForPc("x".repeat(43), "own@a.test", "right")).rejects.toThrow(/isn't registered/);
      const [devA] = await db.select().from(s.devices).where((await import("drizzle-orm")).eq(s.devices.businessId, a!.id));
      await lic.revokeDevice(a!.id, devA!.id, null);
      await expect(lic.checkLoginForPc(tokA, "own@a.test", "right")).rejects.toThrow(/isn't registered/);
    } finally {
      await sql.end();
      process.env.DATABASE_URL = before.u; process.env.DATABASE_DIRECT_URL = before.d; process.env.LICENCE_PRIVATE_KEY = before.k;
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
