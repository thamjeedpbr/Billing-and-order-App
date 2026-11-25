import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { eq } from "drizzle-orm";

/**
 * docs/27 — the Online store screens' services: settings, category / product listings with offers, banners and Store
 * API keys. A fresh database on the test server; the session is a plain object (the actions' permission checks are
 * covered by the action() wrapper's own tests).
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));
// pictures go to Supabase Storage in the app; here they only need a key
vi.mock("../src/lib/files/storage", () => ({ uploadFile: async (_b: string, key: string) => key, deleteFile: async () => {}, readFile: async () => null, signedUrl: async () => "" }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const run = testUrl ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

run("Online store services", () => {
  const name = `bo_store_svc_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let svc: typeof import("../src/lib/services/store");
  let keys: typeof import("../src/lib/services/store-keys");
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let session: any;
  const ids = { cat: 0, sub: 0, one: 0, two: 0, other: 0, loc: 0 };

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    svc = await import("../src/lib/services/store");
    keys = await import("../src/lib/services/store-keys");
    const [biz] = await db.insert(s.businesses).values({ name: "Corner Bakes", enabledModules: { ecommerce: true } }).returning();
    const [loc] = await db.insert(s.locations).values({ businessId: biz!.id, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    const [user] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "Owner" }).returning();
    const [unit] = await db.insert(s.units).values({ businessId: biz!.id, name: "Pieces", shortName: "pcs" }).returning();
    const [cat] = await db.insert(s.categories).values({ businessId: biz!.id, name: "Cakes" }).returning();
    const [sub] = await db.insert(s.categories).values({ businessId: biz!.id, name: "Cup cakes", parentId: cat!.id }).returning();
    const product = async (nm: string, categoryId: number | null, n: number) => {
      const [p] = await db.insert(s.products).values({ businessId: biz!.id, name: nm, sku: nm.replace(/\W/g, ""), unitId: unit!.id, categoryId }).returning();
      for (let i = 0; i < n; i++) await db.insert(s.variations).values({ businessId: biz!.id, productId: p!.id, sku: `${p!.sku}-${i}`, sellPriceInc: String(100 + i * 10) });
      return p!.id;
    };
    ids.one = await product("Black Forest", cat!.id, 1);
    ids.two = await product("Cake Box", cat!.id, 2);
    ids.other = await product("Bread", null, 1);
    Object.assign(ids, { cat: cat!.id, sub: sub!.id, loc: loc!.id });
    session = { user: { id: user!.id }, business: { id: biz!.id, timeZone: "Asia/Kolkata", currencyPrecision: 2, settings: {} } };
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  const settingsInput = (over: Record<string, unknown> = {}) => ({ ...(JSON.parse(JSON.stringify({
    live: false, locationId: null, name: "", tagline: "", primaryColor: "#2563eb", phone: "", email: "", whatsapp: "", address: "", notice: "",
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed: false, open: "09:00", close: "21:00" })),
    delivery: { enabled: true, charge: "30", freeAbove: "", minOrder: "" }, pickup: { enabled: true }, payments: { cod: true, payAtPickup: true }, showStock: "status",
    secondaryColor: "", corners: "rounded", font: "inter", cards: "grid", seoTitle: "", seoDescription: "",
    social: { instagram: "", facebook: "", youtube: "", website: "" }, pages: { about: "", delivery: "", privacy: "", terms: "" },
  }))), ...over });

  it("saves the store settings; refuses a store that can't take an order", async () => {
    const saved = await db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ live: true, locationId: ids.loc, email: "shop@example.com" }) as never));
    expect(saved).toMatchObject({ live: true, locationId: ids.loc, delivery: { charge: "30" } });
    const [b] = await sql<{ e: { live: boolean } }[]>`select settings->'ecommerce' as e from businesses where id = ${session.business.id}`;
    expect(b!.e.live).toBe(true);
    await expect(db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ live: true, delivery: { enabled: false, charge: "", freeAbove: "", minOrder: "" }, pickup: { enabled: false } }) as never))).rejects.toThrow(/delivery or pickup/);
    await expect(db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ locationId: 999999 }) as never))).rejects.toThrow(/shops/);
    await expect(db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ email: "nope" }) as never))).rejects.toThrow(/email/);
  });

  it("categories: switch on, and a new one made from the store is shown at once", async () => {
    await db.transaction((tx) => svc.setCategoryListingTx(tx, session, { categoryId: ids.cat, isVisible: true, sortOrder: 3 }));
    await db.transaction((tx) => svc.setCategoryListingTx(tx, session, { categoryId: ids.cat, isVisible: false }));
    const made = await db.transaction((tx) => svc.createOnlineCategoryTx(tx, session, { name: "Gifts", parentId: null }));
    const rows = await svc.listCategoryListings(session);
    expect(rows.find((r) => r.categoryId === ids.cat)).toMatchObject({ isVisible: false, sortOrder: 3 });
    expect(rows.find((r) => r.categoryId === made.id)).toMatchObject({ name: "Gifts", isVisible: true });
    expect(rows.find((r) => r.categoryId === ids.sub)).toMatchObject({ listingId: null, isVisible: false, depth: 1, parentName: "Cakes" });
    await expect(db.transaction((tx) => svc.createOnlineCategoryTx(tx, session, { name: "Gifts", parentId: null }))).rejects.toThrow(/already there/);
  });

  it("adds a whole category's products once; offers are checked", async () => {
    const r = await db.transaction((tx) => svc.addProductListingsTx(tx, session, { productIds: [], categoryId: ids.cat }));
    expect(r).toEqual({ added: 2, skipped: 0, categoriesOn: [], categoriesHidden: ["Cakes"] }); // hidden by the test above: stays hidden
    const again = await db.transaction((tx) => svc.addProductListingsTx(tx, session, { productIds: [ids.one, ids.other], categoryId: null }));
    expect(again).toEqual({ added: 1, skipped: 1, categoriesOn: [], categoriesHidden: [] }); // Bread has no category
    const list = await svc.listProductListings(session, {});
    expect(list.total).toBe(3);
    const box = list.rows.find((x) => x.productId === ids.two)!;
    expect(box).toMatchObject({ price: "100.0000", priceTo: "110.0000", variations: 2 });
    const base = { isVisible: true, title: null, description: null, isFeatured: false, alwaysAvailable: false, maxQty: null, sortOrder: 0, offerFrom: null, offerTo: null };
    await expect(db.transaction((tx) => svc.saveProductListingTx(tx, session, { ...base, id: box.id, offerKind: "price", offerValue: "90" }))).rejects.toThrow(/% off/);
    await db.transaction((tx) => svc.saveProductListingTx(tx, session, { ...base, id: box.id, title: "Gift box", offerKind: "percent", offerValue: "10", isFeatured: true }));
    const after = (await svc.listProductListings(session, { show: "offers" })).rows;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ title: "Gift box", offerPrice: "90.00", isFeatured: true });
    expect((await svc.searchProductsToAdd(session, {})).rows).toHaveLength(0); // all three are in the store now
    const hidden = await db.transaction((tx) => svc.setProductListingsVisibleTx(tx, session, [box.id], false));
    expect(hidden.changed).toBe(1);
    expect((await svc.listProductListings(session, { show: "hidden" })).rows.map((x) => x.id)).toEqual([box.id]);
    await db.transaction((tx) => svc.removeProductListingTx(tx, session, box.id));
    expect((await svc.searchProductsToAdd(session, { search: "box" })).rows.map((x) => x.id)).toEqual([ids.two]);
  });

  it("stock as the shop front sees it, the tab counts and the overview", async () => {
    // Black Forest has free stock at the store's shop; Bread has none, then is made to order
    const [v] = await sql<{ id: number }[]>`select id from variations where product_id = ${ids.one}`;
    await sql`insert into stock_levels (variation_id, location_id, product_id, qty_on_hand, qty_reserved) values (${v!.id}, ${ids.loc}, ${ids.one}, 5, 2)`;
    const rows = (await svc.listProductListings(session, {})).rows;
    expect(rows.find((r) => r.productId === ids.one)).toMatchObject({ inStock: true, managesStock: true });
    expect(rows.find((r) => r.productId === ids.other)).toMatchObject({ inStock: false });
    expect((await svc.listProductListings(session, { show: "out" })).rows.map((r) => r.productId)).toEqual([ids.other]);
    expect(await svc.productListingCounts(session)).toMatchObject({ all: 2, visible: 2, hidden: 0, out: 1 });
    const bread = rows.find((r) => r.productId === ids.other)!;
    await db.transaction((tx) => svc.saveProductListingTx(tx, session, { id: bread.id, isVisible: true, title: null, description: null, isFeatured: false, alwaysAvailable: true, maxQty: null, sortOrder: 0, offerKind: null, offerValue: null, offerFrom: null, offerTo: null }));
    expect((await svc.productListingCounts(session)).out).toBe(0);
    const o = await svc.storeOverview(session);
    expect(o).toMatchObject({ products: 2, outOfStock: 0, location: { id: ids.loc } });
  });

  it("look & pages: social links must be https; the logo and the daily code limit survive a save", async () => {
    await sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'), '{ecommerce}', coalesce(settings->'ecommerce', '{}') || ${sql.json({ logoKey: `${session.business.id}/store/brand/55555555-5555-5555-5555-555555555555.png`, otpDailyLimit: 50 })}::jsonb) where id = ${session.business.id}`;
    const saved = await db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ font: "serif", social: { instagram: "https://instagram.com/x", facebook: "", youtube: "", website: "" }, pages: { about: "  Hi\r\nthere  ", delivery: "", privacy: "", terms: "" } }) as never));
    expect(saved).toMatchObject({ font: "serif", social: { instagram: "https://instagram.com/x" }, pages: { about: "Hi\nthere" }, otpDailyLimit: 50 });
    expect(saved.logoKey).toMatch(/brand\/5{8}/);
    await expect(db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ social: { instagram: "http://instagram.com/x", facebook: "", youtube: "", website: "" } }) as never))).rejects.toThrow(/https/);
    const bare = await db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ social: { instagram: "", facebook: "facebook.com/cornerbakes", youtube: "", website: "" } }) as never));
    expect(bare.social.facebook).toBe("https://facebook.com/cornerbakes");
  });

  it("store phone numbers are kept with their country code", async () => {
    const saved = await db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ phone: "98765 43210", whatsapp: "+971 50 123 4567" }) as never));
    expect(saved).toMatchObject({ phone: "+919876543210", whatsapp: "+971501234567" });
    await expect(db.transaction((tx) => svc.saveStoreSettingsTx(tx, session, settingsInput({ phone: "12ab" }) as never))).rejects.toThrow(/digits/);
  });

  it("product pictures: add, make main, remove — at most 8", async () => {
    const [l] = await sql<{ id: number }[]>`select id from ecom_product_listings where product_id = ${ids.one}`;
    const file = () => new File([new Uint8Array([1, 2, 3])], "a.jpg", { type: "image/jpeg" });
    const a = await db.transaction((tx) => svc.changeProductImagesTx(tx, session, { id: Number(l!.id), add: file() }));
    const b = await db.transaction((tx) => svc.changeProductImagesTx(tx, session, { id: Number(l!.id), add: file() }));
    expect(b.images).toHaveLength(2);
    const second = b.images[1]!.key;
    expect(second).toMatch(new RegExp(`^${session.business.id}/store/product/[0-9a-f-]{36}\\.jpg$`));
    const c = await db.transaction((tx) => svc.changeProductImagesTx(tx, session, { id: Number(l!.id), makeMain: second }));
    expect(c.images[0]!.key).toBe(second);
    const d = await db.transaction((tx) => svc.changeProductImagesTx(tx, session, { id: Number(l!.id), remove: a.images[0]!.key }));
    expect(d.images.map((x) => x.key)).toEqual([second]);
    await expect(db.transaction((tx) => svc.changeProductImagesTx(tx, session, { id: Number(l!.id), add: new File(["x"], "a.gif", { type: "image/gif" }) }))).rejects.toThrow(/JPG, PNG or WebP/);
  });

  it("banners: a picture to start with, links checked", async () => {
    const pic = new File([new Uint8Array([1])], "b.png", { type: "image/png" });
    const base = { id: null, title: "Diwali", subtitle: null, linkType: "category" as const, linkRef: String(ids.cat), startsOn: null, endsOn: null, sortOrder: 0, isActive: true };
    await expect(db.transaction((tx) => svc.saveBannerTx(tx, session, { ...base, file: null }))).rejects.toThrow(/picture/);
    const made = await db.transaction((tx) => svc.saveBannerTx(tx, session, { ...base, file: pic }));
    await expect(db.transaction((tx) => svc.saveBannerTx(tx, session, { ...base, id: made.id, linkType: "url", linkRef: "http://x.com", file: null }))).rejects.toThrow(/https/);
    await expect(db.transaction((tx) => svc.saveBannerTx(tx, session, { ...base, id: made.id, linkType: "product", linkRef: "999999", file: null }))).rejects.toThrow(/not found/);
    await expect(db.transaction((tx) => svc.saveBannerTx(tx, session, { ...base, id: made.id, startsOn: "2026-12-02", endsOn: "2026-12-01", file: null }))).rejects.toThrow(/ends before/);
    expect((await svc.listBanners(session))[0]).toMatchObject({ title: "Diwali", linkType: "category" });
    await db.transaction((tx) => svc.deleteBannerTx(tx, session, made.id));
    expect(await svc.listBanners(session)).toHaveLength(0);
  });

  it("API keys: shown once, stored hashed, addresses checked, revocable", async () => {
    const { id, key } = await keys.createStoreKey(session, { name: "Website", channel: "website", mode: "live", allowedOrigins: ["shop.example.com/", "https://shop.example.com", "https://www.example.com"] });
    expect(key).toMatch(/^bo_pk_live_[A-Za-z0-9_-]{43}$/);
    const [row] = await sql<{ key_hash: string; allowed_origins: string[]; key_prefix: string }[]>`select key_hash, allowed_origins, key_prefix from store_api_keys where id = ${id}`;
    expect(row!.key_hash).not.toContain(key.slice(11));
    expect(row!.allowed_origins).toEqual(["https://shop.example.com", "https://www.example.com"]);
    expect(row!.key_prefix).toBe(`${key.slice(0, 15)}…`);
    await expect(keys.createStoreKey(session, { name: "x", channel: "website", mode: "live", allowedOrigins: ["http://localhost:3000"] })).rejects.toThrow(/test keys/);
    const up = await keys.updateStoreKey(session, { id, name: "Website", allowedOrigins: ["https://example.com"] });
    expect(up.allowedOrigins).toEqual(["https://example.com"]);
    await keys.revokeStoreKey(session, id);
    await expect(keys.updateStoreKey(session, { id, name: "Website", allowedOrigins: [] })).rejects.toThrow(/revoked/);
    await expect(keys.revokeStoreKey({ ...session, business: { ...session.business, id: session.business.id + 1 } }, id)).rejects.toThrow(/isn't in this business/);
  });

  it("products added online bring their categories (and parents) online, once", async () => {
    const [bakery] = await db.insert(s.categories).values({ businessId: session.business.id, name: "Bakery" }).returning();
    const [rolls] = await db.insert(s.categories).values({ businessId: session.business.id, name: "Rolls", parentId: bakery!.id }).returning();
    const [unit] = await db.select().from(s.units).where(eq(s.units.businessId, session.business.id));
    const [bun] = await db.insert(s.products).values({ businessId: session.business.id, name: "Bun", sku: "BUN", unitId: unit!.id, categoryId: bakery!.id, subCategoryId: rolls!.id }).returning();
    const [cup] = await db.insert(s.products).values({ businessId: session.business.id, name: "Cup cake", sku: "CUP", unitId: unit!.id, categoryId: ids.cat, subCategoryId: ids.sub }).returning();
    const r = await db.transaction((tx) => svc.addProductListingsTx(tx, session, { productIds: [bun!.id, cup!.id], categoryId: null }));
    expect(r).toEqual({ added: 2, skipped: 0, categoriesOn: ["Bakery", "Cup cakes", "Rolls"], categoriesHidden: ["Cakes"] });
    const rows = await svc.listCategoryListings(session);
    for (const id of [bakery!.id, rolls!.id, ids.sub]) expect(rows.find((x) => x.categoryId === id)).toMatchObject({ isVisible: true });
    expect(rows.find((x) => x.categoryId === ids.cat)).toMatchObject({ isVisible: false });
    // switched off later, it stays off when more products come in
    await db.transaction((tx) => svc.setCategoryListingTx(tx, session, { categoryId: rolls!.id, isVisible: false }));
    const bunRow = (await svc.listProductListings(session, { search: "Bun" })).rows[0]!;
    await db.transaction((tx) => svc.removeProductListingTx(tx, session, bunRow.id));
    const back = await db.transaction((tx) => svc.addProductListingsTx(tx, session, { productIds: [bun!.id], categoryId: null }));
    expect(back).toMatchObject({ categoriesOn: [], categoriesHidden: ["Rolls"] });
  });
});
