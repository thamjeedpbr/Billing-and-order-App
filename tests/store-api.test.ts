import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/27 — the Store API end to end through its route: keys, CORS, the store switch and the module, the catalogue
 * (what shows, prices and offers, stock, categories, banners) and the error log. A fresh database is made on the test
 * server (TEST_DATABASE_URL, which tests/setup-db.ts puts in DATABASE_URL) and migrated; only the request plumbing is faked.
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const run = testUrl ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };
const SHOP = "https://shop.example.com";

run("Store API v1 (catalogue)", () => {
  const name = `bo_store_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let GET: (req: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;
  let OPTIONS: (req: Request) => Response;
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let liveKey = "", testKey = "", bizId = 0, liveKeyId = 0;
  const ids = { pizza: 0, shirt: 0, hidden: 0, offline: 0, veg: 0, food: 0, drinks: 0 };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of several shapes, checked by the assertions
  const call = async (path: string, key: string | null = testKey, origin: string | null = null): Promise<{ res: Response; body: any }> => {
    const headers: Record<string, string> = {};
    if (key) headers["x-store-key"] = key;
    if (origin) headers.origin = origin;
    const req = new Request(`https://erp.example.com/api/store/v1${path}`, { headers });
    const segs = new URL(req.url).pathname.replace("/api/store/v1/", "").split("/");
    const res = await GET(req, { params: Promise.resolve({ path: segs }) });
    return { res, body: await res.json() };
  };

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    const { newToken, sha256Hex } = await import("../src/lib/mcp/tokens");

    const [biz] = await db.insert(s.businesses).values({
      name: "Corner Bakes", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹",
      settings: { ecommerce: { live: false, name: "Corner Bakes Online", showStock: "status", delivery: { enabled: true, charge: "30", freeAbove: "500" } } },
    }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    const [unit] = await db.insert(s.units).values({ businessId: bizId, name: "Pieces", shortName: "pcs" }).returning();
    const [food] = await db.insert(s.categories).values({ businessId: bizId, name: "Food" }).returning();
    const [veg] = await db.insert(s.categories).values({ businessId: bizId, name: "Veg", parentId: food!.id }).returning();
    const [drinks] = await db.insert(s.categories).values({ businessId: bizId, name: "Drinks" }).returning();
    Object.assign(ids, { food: food!.id, veg: veg!.id, drinks: drinks!.id });

    const product = async (nm: string, opts: { cat?: number; sub?: number; prices: string[]; manageStock?: boolean; active?: boolean }) => {
      const [p] = await db.insert(s.products).values({ businessId: bizId, name: nm, sku: nm.toUpperCase().replace(/\W/g, ""), unitId: unit!.id, categoryId: opts.cat ?? null, subCategoryId: opts.sub ?? null, manageStock: opts.manageStock ?? true, isActive: opts.active ?? true }).returning();
      const vs = [];
      for (const [i, price] of opts.prices.entries()) {
        const [v] = await db.insert(s.variations).values({ businessId: bizId, productId: p!.id, name: opts.prices.length > 1 ? `Size ${i + 1}` : "DEFAULT", sku: `${p!.sku}-${i}`, sellPriceInc: price, sellPriceExc: price }).returning();
        vs.push(v!);
      }
      return { p: p!, vs };
    };
    const pizza = await product("Veg Pizza", { cat: food!.id, sub: veg!.id, prices: ["250"] });
    const shirt = await product("Bake Shop T-shirt", { prices: ["400", "450"] });
    const hidden = await product("Secret Cake", { cat: food!.id, prices: ["900"] });
    const offline = await product("Old Cookie", { cat: food!.id, prices: ["20"], active: false });
    const notListed = await product("Plain Bread", { cat: food!.id, prices: ["40"] });
    Object.assign(ids, { pizza: pizza.p.id, shirt: shirt.p.id, hidden: hidden.p.id, offline: offline.p.id });
    void notListed;
    // stock: pizza 3 on hand (1 reserved), shirt size 1 none, size 2 has 5
    await db.insert(s.stockLevels).values([
      { variationId: pizza.vs[0]!.id, locationId: loc!.id, productId: pizza.p.id, qtyOnHand: "3", qtyReserved: "1" },
      { variationId: shirt.vs[0]!.id, locationId: loc!.id, productId: shirt.p.id, qtyOnHand: "0" },
      { variationId: shirt.vs[1]!.id, locationId: loc!.id, productId: shirt.p.id, qtyOnHand: "5" },
    ]);
    await db.insert(s.ecomProductListings).values([
      { businessId: bizId, productId: pizza.p.id, title: "Farmhouse Veg Pizza", offerKind: "percent", offerValue: "10", isFeatured: true, sortOrder: 2, imageKeys: [`${bizId}/store/product/11111111-1111-1111-1111-111111111111.jpg`] },
      { businessId: bizId, productId: shirt.p.id, sortOrder: 1, offerKind: "percent", offerValue: "20", offerFrom: "2001-01-01", offerTo: "2001-12-31" },
      { businessId: bizId, productId: hidden.p.id, isVisible: false },
      { businessId: bizId, productId: offline.p.id },
    ]);
    await db.insert(s.ecomCategoryListings).values([
      { businessId: bizId, categoryId: food!.id, sortOrder: 1 },
      { businessId: bizId, categoryId: veg!.id, sortOrder: 1 },
      { businessId: bizId, categoryId: drinks!.id, isVisible: false },
    ]);
    await db.insert(s.ecomBanners).values([
      { businessId: bizId, imageKey: `${bizId}/store/banner/22222222-2222-2222-2222-222222222222.jpg`, title: "Diwali", linkType: "category", linkRef: String(food!.id), sortOrder: 1 },
      { businessId: bizId, imageKey: `${bizId}/store/banner/33333333-3333-3333-3333-333333333333.jpg`, title: "Over", endsOn: "2001-01-01" },
    ]);

    liveKey = newToken("bo_pk_live_");
    testKey = newToken("bo_pk_test_");
    const [lk] = await db.insert(s.storeApiKeys).values({ businessId: bizId, name: "Website", channel: "website", mode: "live", keyPrefix: "bo_pk_live_x…", keyHash: await sha256Hex(liveKey), allowedOrigins: [SHOP] }).returning();
    liveKeyId = lk!.id;
    await db.insert(s.storeApiKeys).values({ businessId: bizId, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_x…", keyHash: await sha256Hex(testKey), allowedOrigins: [] });
    const route = await import("../src/app/api/store/v1/[...path]/route");
    GET = route.GET; OPTIONS = route.OPTIONS;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("needs a real, unrevoked key", async () => {
    expect((await call("/store", null)).body.error.code).toBe("KEY_MISSING");
    expect((await call("/store", "nonsense")).body.error.code).toBe("KEY_INVALID");
    const { res, body } = await call("/store", "bo_pk_live_" + "A".repeat(43));
    expect(res.status).toBe(401);
    expect(body.error.code).toBe("KEY_INVALID");
  });

  it("a live key needs the store switched on; a test key works while it is off", async () => {
    const off = await call("/store", liveKey);
    expect(off.res.status).toBe(403);
    expect(off.body.error.code).toBe("STORE_OFFLINE");
    const t = await call("/store", testKey);
    expect(t.res.status).toBe(200);
    expect(t.body).toMatchObject({ name: "Corner Bakes Online", live: false, mode: "test", currency: { code: "INR", decimals: 2 }, orderTypes: { delivery: { enabled: true, charge: "30.00", freeAbove: "500.00" } } });
    expect(t.body.hours).toHaveLength(7);
    expect(t.body.country).toMatchObject({ dialCode: expect.stringMatching(/^\d+$/) });
  });

  it("CORS: only listed web addresses, exact; apps (no Origin) are fine", async () => {
    await sql`update businesses set settings = jsonb_set(settings, '{ecommerce,live}', 'true') where id = ${bizId}`;
    const ok = await call("/store", liveKey, SHOP);
    expect(ok.res.status).toBe(200);
    expect(ok.res.headers.get("access-control-allow-origin")).toBe(SHOP);
    expect(ok.res.headers.get("vary")).toContain("Origin");
    const bad = await call("/store", liveKey, "https://evil.example.com");
    expect(bad.res.status).toBe(403);
    expect(bad.body.error.code).toBe("ORIGIN_NOT_ALLOWED");
    expect((await call("/store", liveKey)).res.status).toBe(200);
    // test keys take any localhost port
    expect((await call("/store", testKey, "http://localhost:5173")).res.status).toBe(200);
    expect((await call("/store", testKey, SHOP)).body.error.code).toBe("ORIGIN_NOT_ALLOWED");
    const pre = OPTIONS(new Request("https://erp.example.com/api/store/v1/products", { method: "OPTIONS", headers: { origin: SHOP, "access-control-request-headers": "x-store-key" } }));
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("X-Store-Key");
  });

  it("lists what is shown online — visible, active, with offers and stock", async () => {
    const { body } = await call("/products");
    expect(body.items.map((p: { id: number }) => p.id)).toEqual([ids.pizza, ids.shirt]); // featured first; hidden and inactive left out
    expect(body).toMatchObject({ page: 1, pageSize: 24, total: 2, hasMore: false });
    const pizza = body.items[0];
    expect(pizza).toMatchObject({ title: "Farmhouse Veg Pizza", price: "250.00", maxPrice: null, offerPrice: "225.00", offerEndsOn: null, inStock: true, featured: true, unit: "pcs", variationCount: 1, category: { id: ids.food, name: "Food" } });
    expect(pizza.imageUrl).toMatch(/^https:\/\/erp\.example\.com\/api\/store\/v1\/images\/\d+\/store\/product\/1{8}-/);
    const shirt = body.items[1];
    expect(shirt).toMatchObject({ title: "Bake Shop T-shirt", price: "400.00", maxPrice: "450.00", offerPrice: null, inStock: true, images: [] }); // offer of 2001 is over
  });

  it("filters, searches, sorts and pages", async () => {
    expect((await call(`/products?category=${ids.veg}`)).body.items.map((p: { id: number }) => p.id)).toEqual([ids.pizza]);
    expect((await call("/products?q=shirt")).body.total).toBe(1);
    expect((await call("/products?featured=1")).body.items.map((p: { id: number }) => p.id)).toEqual([ids.pizza]);
    expect((await call("/products?sort=price_desc")).body.items[0].id).toBe(ids.shirt);
    const p1 = (await call("/products?pageSize=1")).body;
    expect(p1).toMatchObject({ total: 2, hasMore: true });
    const bad = await call("/products?pageSize=500");
    expect(bad.res.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: "BAD_PARAMETER", field: "pageSize" });
    expect((await call("/products?sort=cheap")).body.error.field).toBe("sort");
  });

  it("one product with its variations; hidden ones are not found", async () => {
    const { body } = await call(`/products/${ids.shirt}`);
    expect(body.variations).toHaveLength(2);
    expect(body.variations[0]).toMatchObject({ name: "Size 1", price: "400.00", offerPrice: null, inStock: false });
    expect(body.variations[1]).toMatchObject({ name: "Size 2", price: "450.00", inStock: true });
    const pizza = (await call(`/products/${ids.pizza}`)).body;
    expect(pizza.variations[0]).toMatchObject({ name: null, offerPrice: "225.00", inStock: true });
    for (const id of [ids.hidden, ids.offline, 999999]) expect((await call(`/products/${id}`)).res.status).toBe(404);
    expect((await call("/products/abc")).body.error.code).toBe("NOT_FOUND");
  });

  it("stock: out when nothing is free; hidden when the store says so", async () => {
    await sql`update stock_levels set qty_reserved = 3 where product_id = ${ids.pizza}`;
    expect((await call(`/products/${ids.pizza}`)).body.inStock).toBe(false);
    expect((await call("/products?inStock=1")).body.items.map((p: { id: number }) => p.id)).toEqual([ids.shirt]);
    await sql`update ecom_product_listings set always_available = true where product_id = ${ids.pizza}`;
    expect((await call(`/products/${ids.pizza}`)).body.inStock).toBe(true);
    await sql`update businesses set settings = jsonb_set(settings, '{ecommerce,showStock}', '"hide"') where id = ${bizId}`;
    expect((await call(`/products/${ids.pizza}`)).body.inStock).toBeNull();
  });

  it("categories as a tree; banners live today", async () => {
    const cats = (await call("/categories")).body.items;
    expect(cats).toHaveLength(1);
    expect(cats[0]).toMatchObject({ id: ids.food, name: "Food", productCount: 1, children: [{ id: ids.veg, name: "Veg", productCount: 1, children: [] }] });
    const banners = (await call("/banners")).body.items;
    expect(banners).toHaveLength(1);
    expect(banners[0]).toMatchObject({ title: "Diwali", link: { type: "category", id: ids.food } });
  });

  it("the look, SEO and footer pages the shop front shows", async () => {
    const before = (await call("/store")).body;
    expect(before).toMatchObject({ secondaryColor: null, look: { corners: "rounded", font: "inter", cards: "grid" }, seo: { title: null, description: null }, pages: [], iconUrl: null });
    await sql`update businesses set settings = jsonb_set(settings, '{ecommerce}', settings->'ecommerce' || ${sql.json({
      logoKey: `${bizId}/store/brand/44444444-4444-4444-4444-444444444444.png`, secondaryColor: "#E8743B", corners: "square", font: "poppins", cards: "list",
      seoTitle: "Corner Bakes — cakes in Kakkanad", social: { instagram: "https://instagram.com/cornerbakes", facebook: "http://not-https.example.com" },
      pages: { delivery: "## Delivery\n- Free above 500", terms: "   ", about: "We bake." },
    })}::jsonb) where id = ${bizId}`;
    const st = (await call("/store")).body;
    expect(st).toMatchObject({
      secondaryColor: "#e8743b", look: { corners: "square", font: "poppins", cards: "list" }, seo: { title: "Corner Bakes — cakes in Kakkanad", description: null },
      social: { instagram: "https://instagram.com/cornerbakes", facebook: null },
      pages: [{ slug: "about", title: "About us" }, { slug: "delivery", title: "Delivery & returns" }],
    });
    expect(st.logoUrl).toMatch(/\/api\/store\/v1\/images\/\d+\/store\/brand\/4{8}-.*\.png$/);
    expect(st.iconUrl).toBe(st.logoUrl); // no icon of its own → the logo
    const page = await call("/pages/delivery");
    expect(page.body).toEqual({ slug: "delivery", title: "Delivery & returns", text: "## Delivery\n- Free above 500", format: "simple" });
    expect((await call("/pages/terms")).body.error.code).toBe("NOT_FOUND"); // empty
    expect((await call("/pages/nope")).res.status).toBe(404);
  });

  it("module off, revoked key — and refusals are logged for the keys screen", async () => {
    await sql`update businesses set enabled_modules = '{"ecommerce": false}' where id = ${bizId}`;
    expect((await call("/store", liveKey)).body.error.code).toBe("MODULE_OFF");
    await sql`update businesses set enabled_modules = '{"ecommerce": true}' where id = ${bizId}`;
    await sql`update store_api_keys set revoked_at = now() where id = ${liveKeyId}`;
    expect((await call("/store", liveKey)).body.error.code).toBe("KEY_REVOKED");
    const logged = await sql<{ code: string }[]>`select code from store_api_errors where key_id = ${liveKeyId} order by id`;
    expect(logged.map((r) => r.code)).toEqual(expect.arrayContaining(["STORE_OFFLINE", "ORIGIN_NOT_ALLOWED", "MODULE_OFF", "KEY_REVOKED"]));
  });

  it("unknown endpoints say so", async () => {
    const { res, body } = await call("/nothing");
    expect(res.status).toBe(404);
    expect(body.error.code).toBe("NOT_FOUND");
  });
});
