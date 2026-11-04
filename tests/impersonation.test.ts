import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * Super admin "Log in as owner" (docs/19 §9), the way a browser goes through it: POST /admin/impersonate/start sets the
 * bo_imp cookie, then the next request (a full page load of "/") must be the owner inside their business — not Super admin again.
 * Only the request plumbing is faked: the cookie jar, the Host header and the Supabase sign-in (the super admin's).
 */
const jar = new Map<string, string>();
const host = "erp.quikpair.com";
const REAL = crypto.randomUUID(), OWNER = crypto.randomUUID();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (n: string, v: string) => { jar.set(n, v); },
    delete: (n: string) => { jar.delete(n); },
  }),
  headers: async () => new Headers({ host }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: REAL } } }) } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("log in as owner", () => {
  it("lands the super admin inside the owner's business", async () => {
    const name = `bo_imp_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_BASE_DOMAIN = "quikpair.com";
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      await migrateDatabase(sql);
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const db = await getControlDb();
      await db.insert(s.users).values({ authUserId: REAL, businessId: null, username: "root", firstName: "Root", isSuperAdmin: true });
      const [biz] = await db.insert(s.businesses).values({ name: "Owner Shop", subdomain: "ownershop" }).returning();
      const [role] = await db.insert(s.roles).values({ businessId: biz!.id, name: "Admin", isSystem: true }).returning();
      const [owner] = await db.insert(s.users).values({ authUserId: OWNER, businessId: biz!.id, username: "owner", firstName: "Owner" }).returning();
      await db.insert(s.userRoles).values({ userId: owner!.id, roleId: role!.id });

      const session = await import("../src/lib/auth/session");
      const { POST } = await import("../src/app/(admin)/admin/impersonate/start/route");
      const { NextRequest } = await import("next/server");
      const { landingPath } = await import("../src/lib/auth/landing");
      const start = (origin: string, body: unknown) => POST(new NextRequest("https://erp.quikpair.com/admin/impersonate/start", {
        method: "POST", headers: { origin, host, "content-type": "application/json" }, body: JSON.stringify(body) }));

      // before: the super admin, no business → Super admin
      const before = await session.getSession();
      expect(before?.user.isSuperAdmin).toBe(true);
      expect(await landingPath(before!)).toBe("/admin");

      // another site can't start it
      const foreign = await start("https://evil.example", { businessId: biz!.id });
      expect(foreign.status).toBe(403);
      expect(jar.has(session.IMPERSONATE_COOKIE)).toBe(false);

      const res = await start("https://erp.quikpair.com", { businessId: biz!.id });
      expect(await res.json()).toEqual({ ok: true, data: { ok: true } });
      expect(jar.has(session.IMPERSONATE_COOKIE)).toBe(true);

      // the next page load ("/"): the owner, in their business
      const after = await session.getSession();
      expect(after?.user.id).toBe(owner!.id);
      expect(after?.business?.id).toBe(biz!.id);
      expect(after?.impersonatedBy).toBeTruthy();
      expect(await landingPath(after!)).not.toBe("/admin");
    } finally {
      await sql.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
