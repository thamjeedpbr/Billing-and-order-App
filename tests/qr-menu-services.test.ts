import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { eq } from "drizzle-orm";

/** docs/41 — QR menu services: arranging, designs, table codes and what a guest is given. A database of its own on the test server. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));
vi.mock("../src/lib/files/storage", () => ({ uploadFile: async (_b: string, key: string) => key, deleteFile: async () => {}, readFile: async () => null, signedUrl: async () => "" }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("QR menu services", () => {
  const name = `bo_qr_menu_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let svc: typeof import("../src/lib/services/qr-menu"), pub: typeof import("../src/lib/services/qr-menu-public"), s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let me: any, other: any;
  const id = { biryani: 0, half: 0, full: 0, tea: 0, raw: 0, loc: 0, loc2: 0, cat: 0, theirs: 0 };
  const tx = <T,>(fn: (t: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) => db.transaction(fn);

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/qr-menu"); pub = await import("../src/lib/services/qr-menu-public");
    const business = async (nm: string) => {
      const [b] = await db.insert(s.businesses).values({ name: nm, enabledModules: { qr_menu: true } }).returning();
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: b!.id, username: nm, firstName: nm }).returning();
      const [unit] = await db.insert(s.units).values({ businessId: b!.id, name: "Plate", shortName: "pl" }).returning();
      const product = async (n: string, categoryId: number | null, vars: string[], over = {}) => {
        const [p] = await db.insert(s.products).values({ businessId: b!.id, name: n, sku: n, unitId: unit!.id, categoryId, ...over }).returning();
        const v = await db.insert(s.variations).values(vars.map((x, i) => ({ businessId: b!.id, productId: p!.id, name: x, sku: `${n}-${i}`, sellPriceInc: String(180 + i * 140) }))).returning();
        return [p!.id, ...v.map((x) => x.id)];
      };
      return { b: b!, session: { user: { id: u!.id }, business: { id: b!.id, name: nm, timeZone: "Asia/Kolkata", settings: {}, enabledModules: { qr_menu: true } }, permissions: new Set(["location.access_all"]), denied: new Set(), locationIds: [] }, product };
    };
    const a = await business("Spice"), o = await business("Rival");
    me = a.session; other = o.session;
    const [cat] = await db.insert(s.categories).values({ businessId: a.b.id, name: "Rice" }).returning(); id.cat = cat!.id;
    [id.biryani, id.half, id.full] = await a.product("Biryani", cat!.id, ["Half", "Full"]) as [number, number, number];
    [id.tea] = await a.product("Tea", null, ["DEFAULT"]) as [number];
    [id.raw] = await a.product("Flour", cat!.id, ["DEFAULT"], { notForSelling: true }) as [number];
    [id.theirs] = await o.product("Pizza", null, ["DEFAULT"]) as [number];
    const locs = await db.insert(s.locations).values([{ businessId: a.b.id, name: "Main" }, { businessId: a.b.id, name: "Second" }] as Array<typeof s.locations.$inferInsert>).returning();
    id.loc = locs[0]!.id; id.loc2 = locs[1]!.id;
  }, 120_000);
  afterAll(async () => { await sql?.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  const arrangement = async (over = {}) => {
    const a = await svc.arrangedMenu(me.business.id);
    return { bar: a.settings.bar, look: a.settings.look, note: "", sections: a.settings.sections, categories: a.categories.map((c) => ({ id: c.id, title: c.title, on: c.on })), removed: [] as number[], slides: a.slides.map((x) => x.id),
      items: a.items.map((i) => ({ productId: i.productId, title: i.title, description: i.description, on: i.on, popular: i.popular, soldOut: i.soldOut, hidden: i.choices.filter((c) => !c.on).map((c) => c.id), sold: i.choices.filter((c) => c.soldOut).map((c) => c.id) })), ...over };
  };

  it("adds only this shop's products that can be sold", async () => {
    expect(await tx((t) => svc.addMenuItemsTx(t, me, { productIds: [id.biryani, id.tea, id.raw, id.theirs], categoryId: null }))).toEqual([id.biryani, id.tea]);
    expect((await svc.searchForMenu(me, {})).rows).toEqual([]);
    const a = await svc.arrangedMenu(me.business.id);
    expect(a.items.map((i) => [i.productName, i.choices.map((c) => c.name)])).toEqual([["Biryani", ["Half", "Full"]], ["Tea", ["Tea"]]]);
    expect(a.categories.map((c) => c.name)).toEqual(["Rice", "Other"]); expect(a.settings.shopToken).toMatch(/^\d+-[0-9a-z]{26}$/);
  });

  it("saves the order, names and choices, and writes only what changed", async () => {
    const x = await arrangement({ bar: "bottom" }); x.items.reverse();
    Object.assign(x.items.find((i) => i.productId === id.biryani)!, { title: "Dum biryani", hidden: [id.half, 999999], sold: [id.full] });
    expect((await tx((t) => svc.saveArrangementTx(t, me, x))).changed).toBe(2);
    expect((await tx((t) => svc.saveArrangementTx(t, me, x))).changed).toBe(0);
    const a = await svc.arrangedMenu(me.business.id);
    expect(a.items.map((i) => i.title || i.productName)).toEqual(["Tea", "Dum biryani"]); expect(a.settings.bar).toBe("bottom");
    expect(a.items[1]!.choices).toMatchObject([{ on: false }, { on: true, soldOut: true }]);
    // yesterday's "sold out today" is over
    await db.execute(`update qr_menu_items set sold_out_variations = '[{"id":${id.full},"on":"2020-01-01"}]'`);
    expect((await svc.arrangedMenu(me.business.id)).items[1]!.choices[1]!.soldOut).toBe(false);
  });

  it("another business can't touch it", async () => {
    await expect(tx((t) => svc.setOnMenuTx(t, other, [id.biryani], false))).rejects.toThrow(/not found/);
    await tx(async (t) => svc.saveArrangementTx(t, other, { ...(await arrangement()), removed: [id.biryani, id.tea] }));
    expect((await svc.arrangedMenu(me.business.id)).items).toHaveLength(2); expect((await svc.arrangedMenu(other.business.id)).items).toHaveLength(0);
    await expect(tx((t) => svc.saveSlideTx(t, other, { id: null, kind: "slide", title: "x", subtitle: "", linkType: "product", linkId: id.tea, startsOn: null, endsOn: null, isActive: true, file: null, noImage: false }))).rejects.toThrow(/Pick the product/);
  });

  it("the product switch hides and shows without losing the arrangement", async () => {
    expect(await tx((t) => svc.setOnMenuTx(t, me, [id.biryani], false))).toEqual({ changed: 1 }); expect(await svc.isOnMenu(me, id.biryani)).toBe(false);
    expect(await tx((t) => svc.setOnMenuTx(t, me, [id.biryani], true))).toEqual({ changed: 1 });
    expect((await svc.arrangedMenu(me.business.id)).items.find((i) => i.productId === id.biryani)!.title).toBe("Dum biryani");
  });

  it("makes tables with their own codes; a new code or a switch stops the old one", async () => {
    const add = (o: object) => tx((t) => svc.addTablesTx(t, me, { kind: "table", locationId: id.loc, name: "Table", from: 1, to: 3, ...o }));
    expect(await add({})).toEqual({ added: 3 }); expect(await add({ to: 5 })).toEqual({ added: 2 });
    await expect(add({ name: "table 1", from: null, to: null })).rejects.toThrow(/already/);
    const [t1, t2] = await svc.listTables(me); expect(new Set((await svc.listTables(me)).map((t) => t.token)).size).toBe(5);
    const page = await pub.guestPage(t1!.token!);
    expect(page).toMatchObject({ kind: "menu", table: "Table 1" });
    if (page?.kind !== "menu") throw new Error("no menu");
    expect(page.menu.items.map((i) => [i.name, i.choices.map((c) => c.name)])).toEqual([["Tea", ["Tea"]], ["Dum biryani", ["Full"]]]);
    expect(JSON.stringify(page)).not.toContain("Half");
    const { token } = await tx((t) => svc.newTableCodeTx(t, me, t1!.id));
    expect(await pub.guestPage(t1!.token!)).toBeNull(); expect(await pub.guestPage(token)).toMatchObject({ table: "Table 1" });
    await tx((t) => svc.saveTableTx(t, me, { id: t2!.id, name: "Table 2", kind: "table", enabled: false })); expect(await pub.guestPage(t2!.token!)).toMatchObject({ kind: "closed", why: "table" });
    await expect(tx((t) => svc.newTableCodeTx(t, other, t1!.id))).rejects.toThrow();
    await tx((t) => svc.deleteTableTx(t, me, t2!.id)); expect(await pub.guestPage(t2!.token!)).toBeNull();
    // someone who works in the second shop only
    const second = { ...me, permissions: new Set(), locationIds: [id.loc2] }; expect(await svc.listTables(second)).toEqual([]);
    await expect(tx((t) => svc.deleteTableTx(t, second, t1!.id))).rejects.toThrow();
  });

  it("a token of one business never opens another's, and junk opens nothing", async () => {
    const [t] = await svc.listTables(me), rest = t!.token!.split("-")[1];
    for (const bad of [`${other.business.id}-${rest}`, "x", "../../etc", `999999-${rest}`, rest!, "a".repeat(500)]) expect(await pub.guestPage(bad).catch(() => "threw"), bad).toBeNull();
  });

  it("keeps designs, goes back, and refuses a bad one", async () => {
    const colors = { header: "#111111", button: "#222222", page: "#FFFFFF", card: "#FFFFFF", text: "#000000", tint: "#EEEEEE" };
    const src = (n: string) => `<qr-design version="1" name="${n}"><style>.qm-item{border-radius:0}</style><section data-block="hero"><script>1</script>Hi</section></qr-design>`;
    await expect(tx((t) => svc.saveDesignTx(t, me, { use: "source", source: "hello" }, colors))).rejects.toThrow(/not a design/);
    for (let i = 1; i <= 12; i++) await tx((t) => svc.saveDesignTx(t, me, { use: "source", source: src(`D${i}`) }, colors));
    let list = await svc.listDesigns(me); expect(list).toHaveLength(10); expect(list.filter((d) => d.isLive).map((d) => d.name)).toEqual(["D12"]);
    const first = list.at(-1)!;
    await tx((t) => svc.saveDesignTx(t, me, { use: "saved", id: first.id }, colors));
    let a = await svc.arrangedMenu(me.business.id); expect(a.design!.name).toBe("D3"); expect(a.settings.sections[0]!.key).toBe("block:hero"); expect(JSON.stringify(a.design!.clean)).not.toContain("script");
    await tx((t) => svc.saveDesignTx(t, me, { use: "source", source: src("D13") }, colors));
    list = await svc.listDesigns(me); expect(list.filter((d) => d.isLive).map((d) => d.name)).toEqual(["D13"]);
    await expect(tx((t) => svc.saveDesignTx(t, other, { use: "saved", id: list[0]!.id }, colors))).rejects.toThrow(/no longer/);
    await tx((t) => svc.saveDesignTx(t, me, { use: "standard" }, colors)); a = await svc.arrangedMenu(me.business.id);
    expect(a.design).toBeNull(); expect(a.settings.sections.some((x) => x.key.startsWith("block:"))).toBe(false); expect(a.settings.bar).toBe("bottom");
  });

  it("closes when the module or the business is switched off", async () => {
    const token = (await svc.arrangedMenu(me.business.id)).settings.shopToken!;
    expect(await pub.guestPage(token)).toMatchObject({ kind: "menu", table: null }); expect(await pub.guestShop(token)).toMatchObject({ name: "Spice" });
    await db.update(s.businesses).set({ enabledModules: {} }).where(eq(s.businesses.id, me.business.id)); expect(await pub.guestPage(token)).toEqual({ kind: "closed", shop: null, why: "shop" });
    await db.update(s.businesses).set({ enabledModules: { qr_menu: true }, isActive: false }).where(eq(s.businesses.id, me.business.id)); expect(await pub.guestPage(token)).toEqual({ kind: "closed", shop: null, why: "shop" });
    await db.update(s.businesses).set({ isActive: true }).where(eq(s.businesses.id, me.business.id));
  });
});
