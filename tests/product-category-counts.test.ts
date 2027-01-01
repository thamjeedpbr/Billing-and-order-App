import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

// the services check the session came from getSession(); a plain object stands in here
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Products list: products per category for the picker and the header count (services/products.ts
 * productCategoryCounts), and the Products column on Settings › Categories (crud/configs categories).
 * Runs on a database of its own (TEST_DATABASE_URL's server).
 */
const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("product counts per category", () => {
  it("counts products per category under the list's filters", async () => {
    const name = `bo_catcount_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const q = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { productCategoryCounts, listProducts } = await import("../src/lib/services/products");
      const { listSimple } = await import("../src/lib/crud/simple");
      const { categories: catCfg } = await import("../src/lib/crud/configs");
      const s = await import("../src/lib/db/schema");
      await migrateDatabase(q);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      const [other] = await db.insert(s.businesses).values({ name: "Other" }).returning();
      const bid = biz!.id;
      await provisionBusiness(db as never, bid);
      await provisionBusiness(db as never, other!.id);
      const [unit] = await q<{ id: string }[]>`select id::text from units where business_id = ${bid} order by id limit 1`;
      const cat = async (b: number, n: string) => (await q<{ id: string }[]>`insert into categories (business_id, name) values (${b}, ${n}) returning id::text`)[0]!.id;
      const phones = await cat(bid, "Phones"), cases = await cat(bid, "Cases"), empty = await cat(bid, "Empty"), theirs = await cat(other!.id, "Phones");
      const prod = (b: number, n: string, c: string | null, active = true, deleted = false) =>
        q`insert into products (business_id, name, sku, unit_id, category_id, is_active, deleted_at) values (${b}, ${n}, ${n}, ${unit!.id}, ${c}, ${active}, ${deleted ? new Date() : null})`;
      await prod(bid, "iPhone", phones); await prod(bid, "Pixel", phones); await prod(bid, "Old phone", phones, false); await prod(bid, "Gone", phones, true, true);
      await prod(bid, "Case", cases); await prod(bid, "Loose", null);
      await prod(other!.id, "Theirs", theirs);

      const session = { business: { id: bid }, permissions: new Set(["location.access_all"]), denied: new Set(), locationIds: [] } as never;
      const active = await productCategoryCounts(session, { status: "active" });
      expect(active.total).toBe(4);
      expect(active.uncategorized).toBe(1);
      expect(Object.fromEntries(active.categories.map((c) => [c.name, c.n]))).toEqual({ Phones: 2, Cases: 1, Empty: 0 });
      expect((await productCategoryCounts(session, { status: "all" })).total).toBe(5);
      expect((await productCategoryCounts(session, { status: "active", search: "pix" })).categories.find((c) => c.name === "Phones")!.n).toBe(1);

      // the list filters the same way: a category, or -1 for none
      expect((await listProducts(session, { status: "active", categoryId: Number(phones) })).total).toBe(2);
      expect((await listProducts(session, { status: "active", categoryId: -1 })).rows.map((r) => r.name)).toEqual(["Loose"]);

      // the search box finds a product by its maker's barcode (what a scan types), and not a deleted variation's
      await q`insert into variations (business_id, product_id, name, sku, barcode, deleted_at)
        select business_id, id, 'DEFAULT', sku, case name when 'Pixel' then '8901719134845' else '5000159407236' end, case name when 'Pixel' then null else now() end
        from products where business_id = ${bid} and name in ('Pixel', 'Case')`;
      const found = async (search: string) => (await listProducts(session, { status: "active", search })).rows.map((r) => r.name);
      expect(await found("8901719134845")).toEqual(["Pixel"]);
      expect(await found("5000159407236")).toEqual([]);
      // and so does Inventory › Stock
      const { stockReport } = await import("../src/lib/services/inventory");
      const [loc] = await q<{ id: string }[]>`insert into locations (business_id, name, code) values (${bid}, 'Till', 'TILL') returning id::text`;
      await q`insert into stock_levels (product_id, variation_id, location_id, qty_on_hand)
        select product_id, id, ${loc!.id}, 3 from variations where business_id = ${bid} and deleted_at is null`;
      const inStock = async (search: string) => (await stockReport(session, { search })).rows.map((r) => r.name);
      expect(await inStock("8901719134845")).toEqual(["Pixel"]);
      expect(await inStock("8901719134846")).toEqual([]);

      const grid = await listSimple(catCfg, session, {});
      const byName = Object.fromEntries(grid.rows.map((r) => [r.name, [r.productCount, r.inactiveCount]]));
      expect(byName).toEqual({ Phones: [2, 1], Cases: [1, 0], Empty: [0, 0] });
      void empty;
    } finally {
      await q.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
