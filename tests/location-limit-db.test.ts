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
  it("stores the limit, keeps it through a module change, and clears back to the plan", { timeout: 90_000 }, async () => {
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
      const session = async () => { const x = await sub(); return { business: { id }, permissions: new Set(), denied: new Set(), sub: subscriptionState(x, plan!) } as never; };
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

      // the price per shop: on top of the price, for the shops beyond those it covers
      const { addCompanyShop, assignPlan, getBusinessAdmin, setCompanyPrice, setCompanyShop } = await import("../src/lib/services/platform");
      const { listBusinessesAdmin } = await import("../src/lib/services/platform-overview");
      await db.update(s.plans).set({ price: "1000" }).where(eq(s.plans.id, plan!.id));
      expect(await setCompanyLocations({ businessId: id, max: 5, price: "300.50" })).toMatchObject({ ok: true, data: { limit: 5, pays: { price: "2202.0000", shops: { base: "1000.0000", each: "300.50", charged: 4 } } } });
      expect(await setCompanyLocations({ businessId: id, included: 2 })).toMatchObject({ ok: true, data: { limit: 5, pays: { price: "1901.5000", shops: { charged: 3 } } } });
      expect(await setCompanyPrice({ subscriptionId: (await sub()).id, price: 800, period: "yearly" })).toMatchObject({ ok: true, data: { price: "1701.5000", period: "yearly" } });
      expect((await listBusinessesAdmin()).find((x) => x.id === id)).toMatchObject({ price: "1701.5000", period: "yearly", custom_price: true });
      for (const bad of ["-1", "abc"]) expect(await setCompanyLocations({ businessId: id, price: bad })).toMatchObject({ ok: false, error: { fieldErrors: { price: [expect.any(String)] } } });
      expect((await sub()).moduleOverrides).toMatchObject({ maxLocations: 5, locationPrice: "300.50", locationsIncluded: 2 });

      // add a shop from here: within the number allowed, one name once
      expect(await addCompanyShop({ businessId: id, name: "Kochi", city: "Kochi" })).toMatchObject({ ok: true });
      expect(await addCompanyShop({ businessId: id, name: "kochi" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("already has a shop") } });
      expect(await addCompanyShop({ businessId: id, name: "Thrissur" })).toMatchObject({ ok: true });
      expect(await addCompanyShop({ businessId: id, name: "Sixth" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("may have 5 locations and has 5") } });

      // off: no new bill, order or token in it, but it can be emptied; the others are untouched; on again: bills
      const { nextNumber } = await import("../src/lib/services/numbering");
      const shops = (await getBusinessAdmin(id))!.shops;
      expect(shops.map((l) => [l.name, l.on])).toEqual([["L", true], ["L", true], ["L", true], ["Kochi", true], ["Thrissur", true]]);
      const kochi = shops[3]!.id;
      const number = (docType: string, locationId: number) => db.transaction((tx) => nextNumber(tx as never, { businessId: id, locationId, docType }));
      expect(await number("sale", kochi)).toMatch(/^INV-/);
      expect(await setCompanyShop({ businessId: id, locationId: kochi, on: false })).toMatchObject({ ok: true, data: { on: false, name: "Kochi" } });
      for (const t of ["sale", "sales_order", "purchase", "repair", "rental", "expense", "token", "production", "used_buy"]) await expect(number(t, kochi), t).rejects.toThrow("turned off");
      for (const t of ["sale_return", "stock_transfer", "stock_adjustment"]) expect(await number(t, kochi), t).toBeTruthy();
      expect(await number("sale", shops[4]!.id)).toMatch(/^INV-/);
      expect((await getBusinessAdmin(id))!.shops[3]).toMatchObject({ on: false, isActive: true });
      expect(await setCompanyShop({ businessId: id, locationId: kochi, on: true })).toMatchObject({ ok: true });
      expect(await number("sale", kochi)).toMatch(/^INV-/);

      // never the last one that is on, never another company's
      for (const l of shops.slice(0, 4)) expect(await setCompanyShop({ businessId: id, locationId: l.id, on: false })).toMatchObject({ ok: true });
      expect(await setCompanyShop({ businessId: id, locationId: shops[4]!.id, on: false })).toMatchObject({ ok: false, error: { message: expect.stringContaining("only shop that is on") } });
      const [other] = await db.insert(s.businesses).values({ name: "Other" }).returning();
      const [theirs] = await db.insert(s.locations).values({ businessId: other!.id, name: "Theirs" }).returning();
      expect(await setCompanyShop({ businessId: id, locationId: theirs!.id, on: false })).toMatchObject({ ok: false, error: { message: "No such shop in this business" } });
      // its data is on its PCs: nothing to change from here
      await db.insert(s.tenantDatabases).values({ businessId: other!.id, kind: "offline", status: "ready" });
      expect(await addCompanyShop({ businessId: other!.id, name: "New one" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("only on its own PCs") } });

      // another plan: the agreed prices go, the number of shops stays
      const [big] = await db.insert(s.plans).values({ name: "Big", price: "2000", setups: ["cloud"] }).returning();
      expect(await assignPlan({ businessId: id, planId: big!.id, start: "until", until: "2030-01-01" })).toMatchObject({ ok: true });
      expect((await sub()).moduleOverrides).toMatchObject({ maxLocations: 5 });
      expect((await sub()).moduleOverrides).not.toHaveProperty("locationPrice");
      expect((await sub()).moduleOverrides).not.toHaveProperty("locationsIncluded");
    } finally {
      process.env.DATABASE_URL = before.a; process.env.DATABASE_DIRECT_URL = before.b;
      await client.end({ timeout: 2 });
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end({ timeout: 2 });
    }
  });
});
