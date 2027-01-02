import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { DEFAULT_ORDER, guestStage, matchLines, payments, qrOrderSchema, qrOrderSettings, readyIn, type GuestOrder } from "../src/lib/qr-menu/order";
import { meCookie, meHeader, readMe } from "../src/lib/qr-menu/me";

/** docs/41 §5, §6, §9 — ordering from a table's code: the rules, then the service on a database of its own. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
const pinged = vi.hoisted(() => [] as unknown[]);
const pulled = vi.hoisted(() => ({ n: 0 }));
vi.mock("../src/lib/sync/ping", () => ({ pingSync: (b: unknown) => void pinged.push(b) }));
vi.mock("../src/lib/sync/client", () => ({ rememberDeviceToken: () => {}, runSync: async () => ({ ok: true, phase: "synced", pulled: pulled.n }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

describe("QR ordering rules", () => {
  it("keeps one way to pay on, and falls back to the usual choices", () => {
    expect(qrOrderSchema.safeParse({ ...DEFAULT_ORDER, payLater: false, cash: false }).success).toBe(false);
    expect(qrOrderSchema.safeParse({ ...DEFAULT_ORDER, on: false, payLater: false, cash: false }).success).toBe(true);
    // test keys are not a way to be paid
    expect(["on", "test"].map((online) => qrOrderSchema.safeParse({ ...DEFAULT_ORDER, payLater: false, cash: false, online }).success)).toEqual([true, false]);
    expect(payments({ payLater: true, cash: true, online: "on" })).toEqual(["online", "later", "cash"]); expect(payments({ payLater: true, cash: false, online: "test" })).toEqual(["later", "online"]);
    expect(qrOrderSettings(undefined)).toEqual(DEFAULT_ORDER); expect(qrOrderSettings({ name: "must" })).toEqual({ ...DEFAULT_ORDER, name: "must" }); expect(qrOrderSettings({ name: "nonsense" })).toEqual(DEFAULT_ORDER);
  });
  it("refuses what the menu doesn't show, sold out items and old prices", () => {
    const item = (id: number, over = {}) => ({ id, name: `I${id}`, description: "", image: null, categoryId: 0, popular: false, soldOut: false, choices: [{ id, name: "x", price: "180.0000", soldOut: false, ...over }] });
    const menu = { items: [item(1), item(2, { soldOut: true })] }, line = (id: number, price = "180") => ({ id, qty: 2, note: "", price });
    expect(matchLines(menu, [line(1)])).toMatchObject({ ok: true, lines: [{ id: 1, qty: 2, price: "180.0000" }] });
    for (const l of [line(9), line(2), line(1, "1")]) expect(matchLines(menu, [l]).ok).toBe(false);
  });
  it("charges the price group's price, never more than the guest was shown", () => {
    const menu = { items: [{ id: 1, name: "I1", description: "", image: null, categoryId: 0, popular: false, soldOut: false, choices: [{ id: 1, name: "x", price: "180.0000", soldOut: false }] }] };
    const pay = (shown: string, own?: string) => { const r = matchLines(menu, [{ id: 1, qty: 1, note: "", price: shown }], own ? new Map([[1, own]]) : undefined); return r.ok ? Number(r.lines[0]!.price) : null; };
    expect([pay("150", "150"), pay("180", "150"), pay("180", "200"), pay("200", "200"), pay("180"), pay("150"), pay("149", "150")]).toEqual([150, 150, 180, 200, 180, null, null]);
  });
  it("keeps a guest signed in by a cookie of the shop's own, and ignores a broken one", () => {
    const me = { name: "Asha", phone: "+919876543210", device: "device-0000-000001" }, line = meHeader("12-abc", me, true), [name, value] = line.split(";")[0]!.split("=");
    expect(name).toBe(meCookie("12-xyz")); expect(readMe(value)).toEqual(me); expect(line).toMatch(/Path=\/m\/; .*HttpOnly; SameSite=Lax; Secure/); expect(meHeader("12-abc", null)).toMatch(/Max-Age=0/);
    for (const bad of [undefined, "", "%%%", "e30", "x".repeat(2000), Buffer.from(JSON.stringify({ ...me, device: "x" })).toString("base64url")]) expect(readMe(bad)).toBeNull();
  });
  it("tells the guest the stage and the time", () => {
    const st = (status: string, kitchenStatus: string | null = null, deliveryStatus: string | null = null) => guestStage({ status, kitchenStatus, deliveryStatus });
    expect([st("draft"), st("confirmed", "sent"), st("confirmed", "ready"), st("ready"), st("invoiced", "preparing"), st("invoiced"), st("invoiced", "ready", "delivered"), st("cancelled")])
      .toEqual(["waiting", "accepted", "ready", "ready", "accepted", "done", "done", "cancelled"]);
    const t = new Date("2026-12-31T12:20:00Z").getTime();
    expect(readyIn("2026-12-31T12:40:00Z", t)).toBe("in about 20 minutes"); expect(readyIn("2026-12-31T12:21:00Z", t)).toBe("in about 1 minute"); expect(readyIn("2026-12-31T12:10:00Z", t)).toBeNull(); expect(readyIn("2026-12-31T13:50:00Z", t)).toBe("in about 1 h 30 min");
  });
});

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("QR orders", () => {
  const name = `bo_qr_orders_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql, s: typeof import("../src/lib/db/schema"), qr: typeof import("../src/lib/services/qr-order"), svc: typeof import("../src/lib/services/qr-menu"), flow: typeof import("../src/lib/services/order-flow");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let me: any, other: any;
  const id = { tea: 0, half: 0, full: 0, hidden: 0, loc: 0 }; let table = "", second = "", shop = "", theirs = "";
  let n = 0;
  const key = () => `key-0000-0000-${String(++n).padStart(6, "0")}`;
  const cart = (over = {}) => ({ lines: [{ id: id.half, qty: 2, note: "less spicy", price: "180" }], name: "", phone: "", payment: "later", key: key(), device: `device-0000-${String(n).padStart(6, "0")}`, ...over });
  const placed = async (token: string, body: unknown): Promise<GuestOrder> => { const r = await qr.placeTableOrder(token, body); if (!r.ok) throw new Error(r.message); return r.order; };
  const refused = async (token: string, body: unknown) => { const r = await qr.placeTableOrder(token, body); return r.ok ? null : r; };
  const settings = (order: object) => db.transaction((t) => svc.saveMenuSettingsTx(t, me, { shopName: "", tagline: "", install: true, order: { ...DEFAULT_ORDER, ...order } }));
  const doc = async (o: GuestOrder) => (await db.select().from(s.documents).where(eq(s.documents.publicId, o.id)))[0]!;
  const poll = async () => { const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, me.business.id)); return flow.orderPoll({ ...me, business: b }); };
  const clear = () => db.update(s.documents).set({ status: "cancelled" }).where(eq(s.documents.status, "draft"));

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/qr-menu"); qr = await import("../src/lib/services/qr-order"); flow = await import("../src/lib/services/order-flow");
    const business = async (nm: string) => {
      const [b] = await db.insert(s.businesses).values({ name: nm, enabledModules: { qr_menu: true }, timeZone: "Asia/Kolkata" }).returning();
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: b!.id, username: nm, firstName: nm }).returning();
      const [unit] = await db.insert(s.units).values({ businessId: b!.id, name: "Plate", shortName: "pl" }).returning();
      const [loc] = await db.insert(s.locations).values({ businessId: b!.id, name: "Main" } as typeof s.locations.$inferInsert).returning();
      const session = { user: { id: u!.id }, business: { ...b! }, permissions: new Set(["location.access_all"]), denied: new Set(), locationIds: [] };
      const product = async (nm2: string, vars: string[]) => {
        const [p] = await db.insert(s.products).values({ businessId: b!.id, name: nm2, sku: nm2, unitId: unit!.id }).returning();
        return [p!.id, ...(await db.insert(s.variations).values(vars.map((x, i) => ({ businessId: b!.id, productId: p!.id, name: x, sku: `${nm2}-${i}`, sellPriceInc: String(180 + i * 140) }))).returning()).map((x) => x.id)];
      };
      const biryani = await product("Biryani", ["Half", "Full"]), tea = await product("Tea", ["DEFAULT"]), secret = await product("Secret", ["DEFAULT"]);
      await db.insert(s.qrMenuItems).values([{ businessId: b!.id, productId: biryani[0]!, isVisible: true }, { businessId: b!.id, productId: tea[0]!, isVisible: true }, { businessId: b!.id, productId: secret[0]!, isVisible: false }]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
      await db.transaction((t) => svc.addTablesTx(t, session as any, { kind: "table", locationId: loc!.id, name: "Table", from: 1, to: 2 }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
      return { session, biryani, tea, secret, loc: loc!.id, tables: await svc.listTables(session as any) };
    };
    const a = await business("Spice"), o = await business("Rival");
    me = a.session; other = o.session;
    Object.assign(id, { half: a.biryani[1], full: a.biryani[2], tea: a.tea[1], hidden: a.secret[1], loc: a.loc });
    table = a.tables[0]!.token!; second = a.tables[1]!.token!; theirs = o.tables[0]!.token!;
    shop = (await svc.arrangedMenu(me.business.id)).settings.shopToken!;
  }, 120_000);
  afterAll(async () => { await sql?.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  it("makes a waiting order for the table, at the shop's own price, on the walk-in customer", async () => {
    const o = await placed(table, cart({ name: " Asha " }));
    expect(o).toMatchObject({ stage: "waiting", table: "Table 1", payment: "later", paid: false, canCancel: true, items: [{ name: "Biryani - Half", qty: "2", note: "less spicy" }] }); expect(Number(o.total)).toBe(360);
    const d = await doc(o), [c] = await db.select().from(s.contacts).where(eq(s.contacts.id, d.contactId!));
    expect(d).toMatchObject({ type: "sales_order", status: "draft", source: "web", orderType: "dine_in", locationId: id.loc }); expect(d.tableId).toBeTruthy(); expect(c!.isDefault).toBe(true);
    expect((await poll()).orders).toMatchObject([{ table: "Table 1", customer: "Asha", online: true, toAccept: true, payment: "later", items: ["Biryani - Half 2 pl (less spicy)"] }]);
  });
  it("one cart makes one order, also when sent twice at once", async () => {
    const body = cart(), [a, b] = await Promise.all([placed(table, body), placed(table, body)]);
    expect(a.id).toBe(b.id); await clear();
  });
  it("refuses hidden, foreign and re-priced items, and a cart without a table", async () => {
    expect(await refused(table, cart({ lines: [{ id: id.hidden, qty: 1, note: "", price: "180" }] }))).toMatchObject({ reload: true });
    expect(await refused(table, cart({ lines: [{ id: id.half, qty: 1, note: "", price: "1" }] }))).toMatchObject({ reload: true });
    expect(await refused(theirs, cart())).toMatchObject({ reload: true });
    expect((await refused(shop, cart()))!.message).toMatch(/Scan the code/); expect(await refused("9999-nonsensenonsensenonsense", cart())).toBeTruthy(); expect(await refused(table, null)).toBeTruthy();
    expect(await refused(table, cart({ lines: [{ id: id.half, qty: -1, note: "", price: "180" }] }))).toBeTruthy();
  });
  it("matches the customer by phone, makes a new one once, and never changes theirs", async () => {
    const a = await doc(await placed(table, cart({ name: "Ravi", phone: "98765 43210" }))); const b = await doc(await placed(second, cart({ name: "Someone else", phone: "+919876543210" })));
    expect(a.contactId).toBe(b.contactId);
    const [c] = await db.select().from(s.contacts).where(eq(s.contacts.id, a.contactId!)); expect(c).toMatchObject({ displayName: "Ravi", mobile: "+919876543210", isDefault: false });
    expect(await refused(table, cart({ phone: "12" }))).toMatchObject({ field: "phone" });
    await db.update(s.contacts).set({ isActive: false }).where(eq(s.contacts.id, c!.id)); expect((await refused(table, cart({ phone: "9876543210" })))!.message).toMatch(/ask the staff/); await clear();
  });
  it("signs a guest in with a name and a number: one customer, a separate order each time, and only this browser's orders back", async () => {
    const gst = await import("../src/lib/services/qr-guest"), device = "device-asha-000001", typed = { name: "  Asha   K ", phone: "98111 22233", device };
    const r = await gst.guestSignIn(table, typed); if (!r.ok) throw new Error(r.message);
    expect(r.me).toEqual({ name: "Asha K", phone: "+919811122233", device });
    const people = () => db.select().from(s.contacts).where(eq(s.contacts.mobile, "+919811122233"));
    expect(await people()).toMatchObject([{ displayName: "Asha K", businessId: me.business.id, isDefault: false }]);
    expect(await gst.guestHistory(table, r.me)).toEqual([]);
    expect((await gst.guestSignIn(shop, { ...typed, name: "Other" })).ok).toBe(true); expect(await people()).toMatchObject([{ displayName: "Asha K" }]);

    const a = await qr.placeTableOrder(table, cart({ ...typed })); if (!a.ok) throw new Error(a.message); expect(a.me).toEqual(r.me);
    const b = await placed(table, cart({ ...typed, lines: [{ id: id.tea, qty: 1, note: "", price: "180" }] }));
    expect(b.id).not.toBe(a.order.id); expect((await doc(a.order)).contactId).toBe((await doc(b)).contactId); expect((await doc(b)).contactId).toBe((await people())[0]!.id);
    expect(await gst.guestHistory(shop, r.me)).toMatchObject([{ id: b.id, stage: "waiting", items: "1 × Tea" }, { id: a.order.id, items: "2 × Biryani - Half" }]);
    // the number alone opens nothing, nor does the browser with another number, nor another shop
    expect(await gst.guestHistory(table, { ...r.me, device: "device-thief-00001" })).toEqual([]); expect(await gst.guestHistory(table, { ...r.me, phone: "+919811199999" })).toEqual([]);
    expect(await gst.guestHistory(theirs, r.me)).toEqual([]); expect(await gst.guestHistory(table, null)).toBeNull();

    expect(await gst.guestSignIn(table, { ...typed, name: "" })).toMatchObject({ ok: false, field: "name" }); expect(await gst.guestSignIn(table, { ...typed, name: "123" })).toMatchObject({ field: "name" }); expect(await gst.guestSignIn(table, { ...typed, phone: "12" })).toMatchObject({ field: "phone" });
    const g = await qr.placeTableOrder(second, cart({ name: "No number" })); expect(g.ok && g.me).toBeFalsy();
    await settings({ phone: "off" }); expect((await gst.guestSignIn(table, typed)).ok).toBe(false); await settings({}); await clear();
  });
  it("shows and charges a customer's price group, their own or their customer group's", async () => {
    const pub = await import("../src/lib/services/qr-menu-public"), bid = me.business.id, who = { name: "Meera", phone: "+919822233344", device: "device-meera-00001" };
    const [g] = await db.insert(s.priceGroups).values({ businessId: bid, name: "Staff" }).returning(), [cg] = await db.insert(s.customerGroups).values({ businessId: bid, name: "Regulars", priceGroupId: g!.id }).returning();
    await db.insert(s.variationPrices).values([{ variationId: id.half, priceGroupId: g!.id, priceType: "fixed", value: "150" }, { variationId: id.full, priceGroupId: g!.id, priceType: "percentage", value: "10" }]);
    const [c] = await db.insert(s.contacts).values({ businessId: bid, kind: "customer", firstName: "Meera", displayName: "Meera", mobile: who.phone, code: "C-MEERA", customerGroupId: cg!.id }).returning();
    const seen = async (w: typeof who | null) => { const p = await pub.guestPage(table, w); if (p?.kind !== "menu") throw new Error("no menu"); return Object.fromEntries(p.menu.items.flatMap((i) => i.choices.map((x) => [x.id, [Number(x.price), x.special === true]]))); };
    const usual = { [id.half]: [180, false], [id.full]: [320, false], [id.tea]: [180, false] }, special = { [id.half]: [150, true], [id.full]: [288, true], [id.tea]: [180, false] };
    expect(await seen(null)).toEqual(usual); expect(await seen(who)).toEqual(special); expect(await seen({ ...who, phone: "+919800000001" })).toEqual(usual);
    const lines = (price: string) => [{ id: id.half, qty: 2, note: "", price }];
    for (const price of ["150", "180"]) { const o = await placed(table, cart({ ...who, lines: lines(price) })), d = await doc(o); expect(Number(o.total)).toBe(300); expect(d.priceGroupId).toBe(g!.id); expect((d.meta as { groupSaving?: string }).groupSaving).toBe("60.00"); }
    // somebody else can't send the special price
    expect(await refused(table, cart({ lines: lines("150") }))).toMatchObject({ reload: true }); expect(await refused(table, cart({ name: "X", phone: "9800000002", lines: lines("150") }))).toMatchObject({ reload: true });
    await db.update(s.contacts).set({ customerGroupId: null, priceGroupId: g!.id }).where(eq(s.contacts.id, c!.id)); expect(await seen(who)).toEqual(special);
    await db.update(s.priceGroups).set({ isActive: false }).where(eq(s.priceGroups.id, g!.id)); expect(await seen(who)).toEqual(usual); await clear();
  });
  it("follows the settings", async () => {
    await settings({ name: "must", phone: "must" }); expect(await refused(table, cart())).toMatchObject({ field: "name" }); expect(await refused(table, cart({ name: "Asha" }))).toMatchObject({ field: "phone" });
    await settings({ name: "off", phone: "off", payLater: false }); expect(await refused(table, cart())).toMatchObject({ reload: true });
    const d = await doc(await placed(table, cart({ payment: "cash", name: "Asha", phone: "9876500000" }))); expect((d.meta as { online: object }).online).toMatchObject({ name: "", payment: "cash" }); expect(JSON.stringify(d.meta)).not.toContain("98765");
    await settings({ on: false }); expect(await refused(table, cart())).toMatchObject({ reload: true });
    await settings({}); await clear();
  });
  it("stops a phone at 3 waiting orders and a table at 6", async () => {
    const device = "device-same-000000"; for (let i = 0; i < 3; i++) await placed(table, cart({ device }));
    expect((await refused(table, cart({ device })))!.message).toMatch(/still waiting/);
    for (let i = 0; i < 3; i++) await placed(table, cart());
    expect(await refused(table, cart())).toBeTruthy(); expect(await refused(second, cart())).toBeNull(); await clear();
  });
  it("shows Accept with the time, then no cancelling; a refusal shows only the shop's own reasons", async () => {
    const o = await placed(table, cart()), d = await doc(o);
    await db.transaction((t) => flow.acceptOrderTx(t, me.business.id, d.id, { userId: me.user.id, readyMinutes: 20 }));
    const now = await qr.guestOrder(table, o.id); expect(now).toMatchObject({ stage: "accepted", canCancel: false }); expect(now!.token).toBeTruthy(); expect(readyIn(now!.readyAt, new Date(now!.now).getTime())).toBe("in about 20 minutes");
    expect(await qr.cancelTableOrder(table, o.id)).toMatchObject({ ok: false }); expect((await poll()).orders).toEqual([]);
    const { orderAcceptOf } = await import("../src/lib/order-alerts"), known = orderAcceptOf({}).reasons[0]!;
    for (const [reason, seen] of [[known, known], ["Rude guest, do not serve", null]] as const) {
      const x = await placed(table, cart()); await db.update(s.documents).set({ status: "cancelled", cancelledReason: reason }).where(eq(s.documents.publicId, x.id));
      expect((await qr.guestOrder(table, x.id))!.ended).toEqual({ by: "refused", reason: seen });
    }
  });
  it("the guest cancels while it waits; the alarm stops", async () => {
    const o = await placed(table, cart()); expect((await poll()).orders).toHaveLength(1);
    expect(await qr.cancelTableOrder(table, o.id)).toMatchObject({ ok: true, order: { stage: "cancelled", ended: { by: "guest" } } }); expect((await poll()).orders).toEqual([]);
    await settings({ cancel: false }); const p = await placed(table, cart()); expect(p.canCancel).toBe(false); expect(await qr.cancelTableOrder(table, p.id)).toMatchObject({ ok: false }); await settings({}); await clear();
  });
  it("an order opens only with its own id, in its own shop, even after the table's code is replaced", async () => {
    const o = await placed(second, cart());
    expect(await qr.guestOrder(theirs, o.id)).toBeNull(); expect(await qr.guestOrder(second, second)).toBeNull(); expect(await qr.guestOrder(second, String((await doc(o)).id))).toBeNull();
    expect(JSON.stringify(o)).not.toMatch(/contact|mobile|phone/i);
    await db.update(s.tables_).set({ qrToken: null }).where(eq(s.tables_.qrToken, second)); expect(await qr.guestOrder(second, o.id)).toMatchObject({ stage: "waiting" }); expect(await refused(second, cart())).toBeTruthy();
    void other;
  });

  it("a menu link: its group's prices or the normal ones, its agent on the order, picked up", async () => {
    await clear();
    const bid = me.business.id, group = async (name: string, b = bid) => (await db.insert(s.priceGroups).values({ businessId: b, name }).returning())[0]!.id;
    const whole = await group("Wholesale"), secret = await group("VIP secret"), foreign = await group("Foreign", other.business.id);
    await db.insert(s.variationPrices).values([{ variationId: id.half, priceGroupId: whole, priceType: "percentage", value: "10" }, { variationId: id.full, priceGroupId: whole, priceType: "fixed", value: "250" }, { variationId: id.half, priceGroupId: secret, priceType: "fixed", value: "1" }]);
    const [rahul] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: bid, username: "rahul", firstName: "Rahul" }).returning();
    const agents = async (agentMode: string, on = true) => {
      const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
      const v = { settings: { ...(b!.settings as object), commissions: { agentMode } }, enabledModules: { ...b!.enabledModules, commissions: on } };
      await db.update(s.businesses).set(v).where(eq(s.businesses.id, bid)); Object.assign(me.business, v);
    };
    const save = (over = {}) => db.transaction((t) => svc.saveLinkTx(t, me, { id: null, name: "Rahul wholesale", locationId: id.loc, priceGroupId: whole, agentId: null, enabled: true, ...over }));
    // agents off: none can be given to a link
    await expect(save({ agentId: rahul!.id })).rejects.toThrow(/sales agent/);
    await agents("selected_user");
    await expect(save({ priceGroupId: foreign })).rejects.toThrow(/price group/); await expect(save({ name: "table 1" })).rejects.toThrow(/already/);
    const made = await save({ agentId: rahul!.id }), link = made.token!, plain = (await save({ name: "Plain", priceGroupId: null })).token!;

    const pub = await import("../src/lib/services/qr-menu-public");
    const page = async (t: string) => { const p = await pub.guestPage(t); if (p?.kind !== "menu") throw new Error("closed"); return p; };
    const seen = await page(link), choices = seen.menu.items.flatMap((i) => i.choices);
    expect(seen.link).toBe(true); expect(seen.menu.group).toBe("Wholesale");
    expect([id.half, id.full, id.tea].map((v) => Number(choices.find((c) => c.id === v)!.group))).toEqual([162, 250, 180]); // no price in the group = the normal one
    expect(JSON.stringify(seen)).not.toMatch(/VIP secret|"agent/i);
    for (const t of [plain, table]) { const p = await page(t); expect(p.menu.group).toBeNull(); expect(JSON.stringify(p.menu)).not.toMatch(/Wholesale|"group":"/); }

    const who = { name: "Asha", phone: "9876511111" }, line = (price: string) => [{ id: id.half, qty: 2, note: "", price }];
    // a link asks who as the settings say
    await settings({ name: "must", phone: "must" }); expect(await refused(link, cart({ prices: "group", lines: line("162") }))).toMatchObject({ field: "name" });
    await settings({}); await placed(link, cart({ prices: "group", lines: line("162") })); await clear();
    expect(seen.order).toMatchObject({ name: "optional", phone: "optional", country: { dialCode: "91", phoneValidation: { length: 10 } } });
    expect((await refused(link, cart({ ...who, phone: "12345" })))!).toMatchObject({ field: "phone", message: expect.stringMatching(/10 digits for India/) });
    const o = await placed(link, cart({ ...who, prices: "group", lines: line("162") })), d = await doc(o);
    expect(o.table).toBeNull(); expect(Number(o.total)).toBe(324);
    expect(d).toMatchObject({ orderType: "takeaway", priceGroupId: whole, commissionAgentId: rahul!.id, status: "draft" });
    expect((await poll()).orders).toMatchObject([{ table: "Rahul wholesale", customer: "Asha", orderType: "takeaway" }]);
    const normal = await doc(await placed(link, cart({ ...who, prices: "normal" }))); expect(normal).toMatchObject({ priceGroupId: null, commissionAgentId: rahul!.id }); expect(Number(normal.grandTotal)).toBe(360);
    const { COUNTRIES } = await import("../src/lib/countries"), [was] = await db.select({ c: s.businesses.countryId }).from(s.businesses).where(eq(s.businesses.id, me.business.id));
    await db.update(s.businesses).set({ countryId: COUNTRIES.find((c) => c.code === "SA")!.id }).where(eq(s.businesses.id, me.business.id));
    expect((await page(link)).order!.country).toMatchObject({ dialCode: "966" }); expect(await refused(link, cart(who))).toMatchObject({ field: "phone" });
    await db.update(s.businesses).set({ countryId: was!.c }).where(eq(s.businesses.id, me.business.id));
    // every other choice in Settings counts on the link too
    const cash = async () => placed(link, cart({ payment: "cash" }));
    await settings({ name: "off", phone: "off", payLater: false, cancel: false, notify: false }); expect((await page(link)).order).toMatchObject({ name: "off", phone: "off", payments: ["cash"], cancel: false, push: null, offers: false });
    expect(await refused(link, cart())).toMatchObject({ reload: true }); expect((await cash()).canCancel).toBe(false); await clear();
    await settings({ on: false }); expect((await page(link)).order).toBeNull(); expect(await refused(link, cart())).toMatchObject({ reload: true }); await settings({}); expect((await cash()).canCancel).toBe(true); await clear();
    // installed: the link opens itself again, a table the menu's own address
    const manifest = async (token: string) => (await (await import("../src/app/(guest)/m/[token]/manifest.webmanifest/route")).GET(new Request("http://x"), { params: Promise.resolve({ token }) })).json();
    expect(await manifest(link)).toMatchObject({ id: `/m/${link}`, start_url: `/m/${link}` }); expect(await manifest(table)).toMatchObject({ id: `/m/shop/${me.business.id}`, start_url: `/m/${shop}` });
    // signed in with a price group of their own: the link's prices while chosen, else their own; what is shown is what is charged
    const mine = await group("Mine"), vip = { name: "Vimal", phone: "+919876522222", device: "device-vimal-00001" };
    await db.insert(s.variationPrices).values({ variationId: id.half, priceGroupId: mine, priceType: "fixed", value: "150" });
    await db.insert(s.contacts).values({ businessId: bid, kind: "customer", firstName: "Vimal", displayName: "Vimal", mobile: vip.phone, code: "C-VIMAL", priceGroupId: mine });
    const his = await pub.guestPage(link, vip); if (his?.kind !== "menu") throw new Error("closed");
    const { pricedMenu } = await import("../src/lib/qr-menu/rules"), half = (g: boolean) => pricedMenu(his.menu, g).items.flatMap((i) => i.choices).find((c) => c.id === id.half)!;
    expect([half(true), half(false)].map((c) => [Number(c.price), !!c.special])).toEqual([[162, false], [150, true]]);
    const byLink = await doc(await placed(link, cart({ ...vip, prices: "group", lines: line("162") }))), byOwn = await doc(await placed(link, cart({ ...vip, prices: "normal", lines: line("150") })));
    expect(byLink).toMatchObject({ priceGroupId: whole, commissionAgentId: rahul!.id }); expect(Number(byLink.grandTotal)).toBe(324);
    expect(byOwn).toMatchObject({ priceGroupId: mine, commissionAgentId: rahul!.id }); expect(Number(byOwn.grandTotal)).toBe(300); await clear();
    // the group's price without asking for the group, or from a code that has none
    expect(await refused(link, cart({ ...who, lines: line("162") }))).toMatchObject({ reload: true });
    expect(await refused(table, cart({ prices: "group", lines: line("162") }))).toMatchObject({ reload: true });
    await clear();

    // agents off, or the group off: the link goes on without them
    await agents("logged_in_user"); await db.update(s.priceGroups).set({ isActive: false }).where(eq(s.priceGroups.id, whole));
    expect((await page(link)).menu.group).toBeNull();
    expect(await doc(await placed(link, cart({ ...who, prices: "group" })))).toMatchObject({ priceGroupId: null, commissionAgentId: null }); await clear();
    // what it carries may stay while it is switched off; off = closed
    await save({ id: made.id, agentId: rahul!.id, enabled: false }); expect(await pub.guestPage(link)).toMatchObject({ kind: "closed", why: "link" });
    expect((await refused(link, cart(who)))!.message).toMatch(/link/);
    await expect(db.transaction((t) => svc.saveLinkTx(t, other, { id: made.id, name: "x", locationId: id.loc, priceGroupId: null, agentId: null, enabled: true }))).rejects.toThrow();
  });

  it("rings on a shop's PC: a guest's order wakes the PCs, and the PC tells its own screens what came down", async () => {
    pinged.length = 0;
    const first = cart(); await placed(table, first); expect(pinged).toEqual([me.business.id]);
    await placed(table, first); expect(pinged).toHaveLength(1); // the same order sent twice
    await clear();

    vi.stubEnv("APP_RUNTIME", "desktop"); vi.stubEnv("JOB_RUNNER_SECRET", "test-runner-secret"); vi.stubEnv("APP_SECRET", "test-app-secret-0123456789");
    try {
      const { liveBus } = await import("../src/lib/desktop/bus"), { liveTopic } = await import("../src/lib/live"), { POST } = await import("../src/app/api/sync/run/route");
      const heard: string[] = [];
      for (const kind of ["orders", "repairs"] as const) liveBus().on((await liveTopic(id.loc, kind)).topic, () => heard.push(kind));
      const run = async () => (await POST(new Request("http://127.0.0.1/api/sync/run", { method: "POST", headers: { authorization: "Bearer test-runner-secret" }, body: JSON.stringify({ appUrl: "https://erp.example.com", token: "t".repeat(44) }) }))).status;
      expect(await run()).toBe(200); expect(heard).toEqual([]); // nothing came down
      pulled.n = 3;
      expect(await run()).toBe(200); expect(heard.sort()).toEqual(["orders", "repairs"]);
    } finally { vi.unstubAllEnvs(); }
  });
});
