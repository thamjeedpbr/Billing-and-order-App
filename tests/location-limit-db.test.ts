import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";

/** Super admin sets a company's location limit (docs/19 §14), against a real database of its own. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const h = vi.hoisted(() => ({ userId: null as number | null }));
vi.mock("../src/lib/auth/session", async (real) => ({ ...(await real<object>()), requireSuperAdmin: async () => ({ user: { id: h.userId }, business: null }) }));
vi.mock("next/cache", async (real) => ({ ...(await real<object>()), revalidatePath: () => {} }));

run("setCompanyLocations", () => {
  it("stores the limit, keeps it through a module change, and clears back to the plan", { timeout: 60_000 }, async () => {
    const name = `bo_loclimit_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const u = new URL(url!); u.pathname = `/${name}`;
    const before = { a: process.env.DATABASE_URL, b: process.env.DATABASE_DIRECT_URL };
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = u.toString();
    vi.resetModules();
    const client = postgres(u.toString(), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");
      const { setCompanyLocations, setCompanyModules } = await import("../src/lib/services/platform");
      const { locationLimit, subscriptionState } = await import("../src/lib/platform/subscription");
      const { locations } = await import("../src/lib/crud/configs");
      await migrateDatabase(client);
      const db = await getControlDb();
      const [b] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      const id = b!.id;
      const [user] = await db.insert(s.users).values({ businessId: id, username: "root", firstName: "Root", isSuperAdmin: true }).returning();
      h.userId = user!.id;
      expect(await setCompanyLocations({ businessId: id, max: 5 })).toMatchObject({ ok: false, error: { message: expect.stringContaining("on a plan first") } });

      const [plan] = await db.insert(s.plans).values({ name: "Shop", setups: ["cloud"], features: { modules: ["printer"], maxLocations: 1 } }).returning();
      await db.insert(s.subscriptions).values({ businessId: id, planId: plan!.id, status: "active", moduleOverrides: { setupsAdd: ["per_pc"] } });
      const sub = async () => (await db.select().from(s.subscriptions).where(eq(s.subscriptions.businessId, id)))[0]!;
      const session = async () => { const x = await sub(); return { business: { id }, sub: subscriptionState(x, plan!) } as never; };
      const add = async () => db.transaction(async (tx) => { await locations.guardInsert!(tx as never, await session(), {}); await tx.insert(s.locations).values({ businessId: id, name: "L" }); });

      await add(); await add();
      await expect(add()).rejects.toThrow("You can have 2 locations");
      expect(await locations.createLimit!(await session()).catch((e) => e)).toMatchObject({ used: 2, max: 2, full: expect.any(String) });

      expect(await setCompanyLocations({ businessId: id, max: "3" })).toMatchObject({ ok: true, data: { limit: 3 } });
      await add();
      await expect(add()).rejects.toThrow("You can have 3 locations");

      expect(await setCompanyModules({ businessId: id, modules: ["printer", "rental"] })).toMatchObject({ ok: true });
      expect((await sub()).moduleOverrides).toMatchObject({ maxLocations: 3, setupsAdd: ["per_pc"], add: ["rental"] });

      for (const bad of ["0", "-1", "2.5", "abc"]) expect(await setCompanyLocations({ businessId: id, max: bad })).toMatchObject({ ok: false });
      expect(await setCompanyLocations({ businessId: id, max: "" })).toMatchObject({ ok: true, data: { limit: 2 } });
      expect((await sub()).moduleOverrides).not.toHaveProperty("maxLocations");
      expect(locationLimit(subscriptionState(await sub(), plan!))).toBe(2);
      await expect(add()).rejects.toThrow("You can have 2 locations"); // three exist: they stay, no fourth
    } finally {
      process.env.DATABASE_URL = before.a; process.env.DATABASE_DIRECT_URL = before.b;
      await client.end({ timeout: 2 });
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end({ timeout: 2 });
    }
  });
});
