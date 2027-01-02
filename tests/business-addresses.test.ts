import "../src/lib/env/load";
import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { cleanDomain, maybeOwnDomain, subdomainProblem } from "@/lib/platform/address";
import { dnsProblem, ensureWildcard, namesIn, siteFile, validHost } from "../deploy/vps/domains-runner.mjs";

// docs/45 — a company's subdomain and own domain.
const own = { baseDomain: "quikpair.com", appUrl: "https://erp.quikpair.com" };

describe("address rules", () => {
  it("cleans a typed domain", () => {
    expect(cleanDomain(" https://ERP.TheirShop.com/ ", own)).toEqual({ host: "erp.theirshop.com" });
    expect(cleanDomain("theirshop.com.", own)).toEqual({ host: "theirshop.com" });
    for (const bad of ["theirshop", "10.0.0.1", "a b.com", "shop.com/path", "shop.com:8080", "x.com;return 1", "-a.com"]) expect(cleanDomain(bad, own)).toHaveProperty("problem");
    expect(cleanDomain("rahman.quikpair.com", own)).toHaveProperty("problem");
    expect(cleanDomain("erp.other.com", { appUrl: "https://erp.other.com" })).toHaveProperty("problem");
  });
  it("keeps our own names from companies", () => {
    for (const n of ["shop", "clinic", "backend", "erp", "learn", "al-hikmah", "ecom", "test22"]) expect(subdomainProblem(n)).toMatch(/used by Quikpair/);
    expect(subdomainProblem("rahmanstores")).toBeNull();
    expect(subdomainProblem("-x")).not.toBeNull();
  });
  it("looks up only hosts that could be a company's domain", () => {
    for (const h of ["erp.quikpair.com", "x.quikpair.com", "localhost:3000", "127.0.0.1:3101", "a.localhost", null]) expect(maybeOwnDomain(h, own)).toBeNull();
    expect(maybeOwnDomain("ERP.theirshop.com:443", own)).toBe("erp.theirshop.com");
  });
});

describe("the server step", () => {
  it("writes HTTPS only for names with a certificate, and refuses bad names", () => {
    const f = siteFile(["a.com", "b.com"], new Set(["b.com"]));
    expect(f.match(/listen 443 ssl/g)).toHaveLength(1);
    expect(f).toContain("/live/billing-addr-b.com/fullchain.pem");
    expect(() => siteFile(["a.com; }"], new Set())).toThrow();
    expect(validHost("a.com\nb")).toBe(false);
  });
  it("sees names other sites use", () => {
    expect([...namesIn("server { server_name shop.q.com  b.q.com; # server_name no.com;\n}")]).toEqual(["shop.q.com", "b.q.com"]);
  });
  it("explains DNS problems", () => {
    const mine = new Set(["1.2.3.4", "2a02::1"]);
    expect(dnsProblem(["1.2.3.4"], ["2a02::1"], mine, "1.2.3.4")).toBeNull();
    expect(dnsProblem([], [], mine, "1.2.3.4")).toMatch(/No DNS record/);
    expect(dnsProblem(["9.9.9.9"], [], mine, "1.2.3.4")).toMatch(/DNS only/);
    expect(dnsProblem(["1.2.3.4"], ["2b00::9"], mine, "1.2.3.4")).toMatch(/AAAA/);
  });
  it("adds the wildcard record once and never changes an existing one", async () => {
    const fake = (records: unknown[]) => {
      const posts: unknown[] = [];
      const call = async (url: string, init?: { method?: string; body?: string }) => {
        if (init?.method === "POST") posts.push(JSON.parse(init.body!));
        return Response.json({ success: true, result: url.includes("/dns_records") ? records : [{ id: "z" }] });
      };
      return { posts, call: call as unknown as typeof fetch };
    };
    const empty = fake([]);
    expect(await ensureWildcard("q.com", "1.2.3.4", "t", empty.call)).toBeNull();
    expect(empty.posts).toMatchObject([{ type: "A", name: "*.q.com", content: "1.2.3.4", proxied: false }]);
    const other = fake([{ type: "A", content: "9.9.9.9" }]);
    expect(await ensureWildcard("q.com", "1.2.3.4", "t", other.call)).toMatch(/already has/);
    expect(other.posts).toEqual([]);
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
(url ? describe : describe.skip)("addresses in the database", () => {
  it("saves, routes links only once live, and keeps companies apart", async () => {
    const name = `bo_addr_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const u = new URL(url!); u.pathname = `/${name}`;
    process.env.DATABASE_URL = u.toString();
    process.env.APP_BASE_DOMAIN = "quikpair.com"; process.env.APP_URL = "https://erp.quikpair.com";
    try {
      const ctl = postgres(u.toString(), { max: 1, onnotice: () => {} });
      await (await import("../src/lib/db/migrate")).migrateDatabase(ctl);
      await ctl.end();
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const { setAddressesTx, addressesForServer, reportAddresses, addressesOf } = await import("../src/lib/services/business-addresses");
      const { companyLinkOrigin, forgetCompanyOrigins } = await import("../src/lib/company-origin");
      const db = await getControlDb();
      const [a] = await db.insert(s.businesses).values({ name: "A", subdomain: "older" }).returning();
      const [b] = await db.insert(s.businesses).values({ name: "B" }).returning();
      // a subdomain from before the table gets its row
      expect((await addressesForServer()).hosts).toEqual([{ host: "older.quikpair.com", kind: "subdomain" }]);
      const set = async (id: number, subdomain: string | null, domain: string | null) => { const r = await db.transaction((tx) => setAddressesTx(tx, id, { subdomain, domain })); forgetCompanyOrigins(); return r; };
      await set(a!.id, "rahman", "https://erp.a.com/");
      expect((await addressesForServer()).hosts.map((h) => h.host).sort()).toEqual(["erp.a.com", "rahman.quikpair.com"]);
      await expect(set(b!.id, "rahman", null)).rejects.toThrow(/taken/);
      await expect(set(b!.id, null, "erp.a.com")).rejects.toThrow(/Another company/);
      await expect(set(b!.id, "shop", null)).rejects.toThrow(/used by Quikpair/);
      // not live yet: the shared address; then the subdomain; the own domain wins once it works
      expect(await companyLinkOrigin(a!.id)).toBe("https://erp.quikpair.com");
      await reportAddresses([{ host: "rahman.quikpair.com", live: true, error: null }, { host: "erp.a.com", live: false, error: "No DNS record yet" }]);
      expect(await companyLinkOrigin(a!.id)).toBe("https://rahman.quikpair.com");
      expect((await addressesOf(a!.id)).find((x) => x.kind === "domain")?.lastError).toBe("No DNS record yet");
      await reportAddresses([{ host: "erp.a.com", live: true, error: null }]);
      expect(await companyLinkOrigin(a!.id)).toBe("https://erp.a.com");
      expect(await companyLinkOrigin(b!.id)).toBe("https://erp.quikpair.com");
      // saving the same again keeps it live; clearing goes back
      await set(a!.id, "rahman", "erp.a.com");
      expect(await companyLinkOrigin(a!.id)).toBe("https://erp.a.com");
      await set(a!.id, null, null);
      expect(await companyLinkOrigin(a!.id)).toBe("https://erp.quikpair.com");
      await (db as unknown as { $client: { end: () => Promise<void> } }).$client.end();
    } finally {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
  }, 120_000);
});
