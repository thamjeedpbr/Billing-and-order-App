import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/27 §7 / §7b — the Store API's cart and orders end to end through its route: the server's prices and charges,
 * a guest order (quietly on the customer with that number, nothing about them read back or changed), a signed-in order
 * with one of the customer's addresses (the shop's default first), the order link, cancelling, the checkout setting,
 * blocked numbers and the guest limits. A fresh database is made on the test server and migrated.
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const run = testUrl ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

type Handler = (req: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;

run("Store API v1 (cart and orders)", () => {
  const name = `bo_storeord_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let route: Record<"GET" | "POST" | "PATCH" | "DELETE", Handler>;
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let liveKey = "", testKey = "", bizId = 0;
  let ip = 0;
  const ids = { known: 0, shopAddr: 0, pizza: 0, chicken: 0, hidden: 0, soldOut: 0 };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of several shapes, checked by the assertions
  const call = async (method: "GET" | "POST", path: string, o: { key?: string; body?: unknown; token?: string; ip?: string; idem?: string } = {}): Promise<{ res: Response; body: any }> => {
    const headers: Record<string, string> = { "x-store-key": o.key ?? testKey, "x-real-ip": o.ip ?? `10.1.0.${++ip}` };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.idem) headers["idempotency-key"] = o.idem;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(`https://erp.example.com/api/store/v1${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const segs = new URL(req.url).pathname.replace("/api/store/v1/", "").split("/");
    const res = await route[method](req, { params: Promise.resolve({ path: segs }) });
    return { res, body: await res.json() };
  };
  const setStore = (patch: Record<string, unknown>) => sql`update businesses set settings = jsonb_set(settings, '{ecommerce}', settings->'ecommerce' || ${sql.json(patch as never)}) where id = ${bizId}`;
  const pin = { latitude: 9.9312, longitude: 76.2673 };
  const home = { line1: "12 Rose Villa, Seaport Rd", city: "Kakkanad", zipCode: "682030", ...pin };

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
      name: "Fresh Cuts", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹",
      settings: { ecommerce: { live: true, checkout: "both", delivery: { enabled: true, charge: "30", freeAbove: "500", minOrder: "100" } } },
    }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    await db.insert(s.users).values({ authUserId: "11111111-2222-3333-4444-555555555555", businessId: bizId, firstName: "Owner", username: "owner", defaultLocationId: loc!.id });
    const [pcs] = await db.insert(s.units).values({ businessId: bizId, name: "Pieces", shortName: "pcs" }).returning();
    const [kg] = await db.insert(s.units).values({ businessId: bizId, name: "Kilogram", shortName: "kg" }).returning();
    const product = async (nm: string, price: string, o: { unit?: number; weight?: boolean; stock?: boolean } = {}) => {
      const [p] = await db.insert(s.products).values({ businessId: bizId, name: nm, sku: nm.toUpperCase().replace(/\W/g, ""), unitId: o.unit ?? pcs!.id, soldByWeight: o.weight ?? false, manageStock: o.stock ?? true }).returning();
      const [v] = await db.insert(s.variations).values({ businessId: bizId, productId: p!.id, name: "DEFAULT", sku: `${p!.sku}-0`, sellPriceInc: price, sellPriceExc: price }).returning();
      return { p: p!, v: v! };
    };
    const pizza = await product("Veg Pizza", "250");
    const chicken = await product("Curry Cut Chicken", "280", { unit: kg!.id, weight: true, stock: false });
    const hidden = await product("Secret Cake", "900");
    const soldOut = await product("Egg Puffs", "20");
    Object.assign(ids, { pizza: pizza.v.id, chicken: chicken.v.id, hidden: hidden.v.id, soldOut: soldOut.v.id });
    await db.insert(s.stockLevels).values([
      { variationId: pizza.v.id, locationId: loc!.id, productId: pizza.p.id, qtyOnHand: "10" },
      { variationId: soldOut.v.id, locationId: loc!.id, productId: soldOut.p.id, qtyOnHand: "0" },
    ]);
    await db.insert(s.ecomProductListings).values([
      { businessId: bizId, productId: pizza.p.id, title: "Farmhouse Pizza", offerKind: "percent", offerValue: "10", maxQty: "5" },
      { businessId: bizId, productId: chicken.p.id },
      { businessId: bizId, productId: hidden.p.id, isVisible: false },
      { businessId: bizId, productId: soldOut.p.id },
    ]);
    // a customer the shop already has, with the address the shop saved as the default (test keys sign in to test customers)
    const [known] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Asha Menon", firstName: "Asha", mobile: "+919876543210", code: "CU0001", ecomTest: true }).returning();
    ids.known = known!.id;
    const [addr] = await db.insert(s.contactAddresses).values({ contactId: known!.id, label: "Home", line1: "4 Palm Grove", city: "Kochi", isDefaultShipping: true }).returning();
    ids.shopAddr = addr!.id;

    liveKey = newToken("bo_pk_live_");
    testKey = newToken("bo_pk_test_");
    await db.insert(s.storeApiKeys).values([
      { businessId: bizId, name: "App", channel: "android", mode: "live", keyPrefix: "bo_pk_live_x…", keyHash: await sha256Hex(liveKey) },
      { businessId: bizId, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_x…", keyHash: await sha256Hex(testKey) },
    ]);
    route = await import("../src/app/api/store/v1/[...path]/route") as unknown as typeof route;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("the store says how customers order", async () => {
    const { body } = await call("GET", "/store");
    expect(body.checkout).toEqual({ mode: "both", guestPin: true });
  });

  it("the quote: today's prices and offers, the delivery charge, and what stops a cart", async () => {
    let q = (await call("POST", "/cart/quote", { body: { items: [{ variationId: ids.pizza, quantity: 1 }, { variationId: ids.chicken, quantity: "0.5" }] } })).body;
    expect(q.items.map((l: { title: string; unitPrice: string; offer: boolean; lineTotal: string }) => [l.title, l.unitPrice, l.offer, l.lineTotal]))
      .toEqual([["Farmhouse Pizza", "225.00", true, "225.00"], ["Curry Cut Chicken", "280.00", false, "140.00"]]);
    expect(q).toMatchObject({ subtotal: "365.00", deliveryCharge: "30.00", total: "395.00", canOrder: true, reasons: [], minOrder: "100.00", freeDeliveryAbove: "500.00" });

    q = (await call("POST", "/cart/quote", { body: { items: [{ variationId: ids.pizza, quantity: 3 }] } })).body;
    expect(q).toMatchObject({ subtotal: "675.00", deliveryCharge: "0.00", total: "675.00" });
    q = (await call("POST", "/cart/quote", { body: { items: [{ variationId: ids.pizza, quantity: 1 }], orderType: "pickup" } })).body;
    expect(q).toMatchObject({ deliveryCharge: "0.00", total: "225.00", minOrder: null });

    q = (await call("POST", "/cart/quote", { body: { items: [
      { variationId: ids.pizza, quantity: "1.5" }, { variationId: ids.hidden, quantity: 1 }, { variationId: ids.soldOut, quantity: 1 }, { variationId: ids.chicken, quantity: "0.25" },
    ] } })).body;
    expect(q.items.map((l: { problem: string | null }) => l.problem)).toEqual(["Whole numbers only for this item", "This item isn't sold online any more", "Out of stock", null]);
    expect(q.canOrder).toBe(false);
    expect(q.reasons.join(" ")).toMatch(/can't be ordered.*Add 30\.00 more/);
    expect((await call("POST", "/cart/quote", { body: { items: [{ variationId: ids.pizza, quantity: 6 }] } })).body.items[0].problem).toBe("At most 5 pcs in one order");
    expect((await call("POST", "/cart/quote", { body: { items: [] } })).body.error).toMatchObject({ code: "BAD_FIELD", field: "items" });
  });

  it("a guest order on a new number: a new customer, a draft for the shop, followed by its link", async () => {
    const order = { items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone: "98470 11111", name: "Ravi", address: home }, note: "Ring twice" };
    // the pin is asked for; the details are checked
    expect((await call("POST", "/orders", { body: { ...order, guest: { ...order.guest, address: { line1: "x" } } } })).body.error).toMatchObject({ code: "PIN_REQUIRED" });
    expect((await call("POST", "/orders", { body: { ...order, guest: { ...order.guest, name: "" } } })).body.error).toMatchObject({ code: "BAD_FIELD", field: "guest.name" });
    expect((await call("POST", "/orders", { body: { items: order.items } })).body.error.code).toBe("SIGN_IN_REQUIRED");

    const { res, body } = await call("POST", "/orders", { body: order, idem: "cart-ravi-0001" });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "placed", statusText: "Waiting for the shop to confirm", total: "255.00", deliveryCharge: "30.00", guest: true, canCancel: true, note: "Ring twice", address: null, payment: "cod" });
    expect(body.id).toMatch(/^\d+-/);
    // a retry with the same key is the same order
    expect((await call("POST", "/orders", { body: order, idem: "cart-ravi-0001" })).body.id).toBe(body.id);

    const [d] = await sql`select d.*, c.display_name, c.mobile, c.ecom_linked_at from documents d join contacts c on c.id = d.contact_id where d.public_id = ${body.id}`;
    expect(d).toMatchObject({ type: "sales_order", status: "draft", source: "web", order_type: "delivery", grand_total: "255.0000", shipping_charges: "30.0000", display_name: "Ravi", mobile: "+919847011111", ecom_linked_at: null });
    expect(d!.delivery_address).toMatchObject({ line1: "12 Rose Villa, Seaport Rd", pincode: "682030", lat: 9.9312, lng: 76.2673, phone: "+919847011111", contactName: "Ravi" });
    expect(d!.meta.online).toMatchObject({ guest: true, phone: "+919847011111", name: "Ravi", test: true, payment: "cod" });
    expect(Number((await sql`select count(*) from documents where public_id = ${body.id} or meta->>'clientKey' like 'web:%cart-ravi-0001'`)[0]!.count)).toBe(1);
    // nothing typed by the guest is saved as an address
    expect((await sql`select count(*)::int as n from contact_addresses where contact_id = ${d!.contact_id}`)[0]!.n).toBe(0);

    const link = (await call("GET", `/orders/${body.id}`)).body;
    expect(link).toMatchObject({ id: body.id, status: "placed", address: null, items: [expect.objectContaining({ title: "Farmhouse Pizza", unitPrice: "225.00" })] });
    expect((await call("GET", `/orders/${body.id}`, { key: liveKey })).res.status).toBe(404); // a test order isn't the live store's
    expect((await call("GET", "/orders/123-nope")).res.status).toBe(404);
  });

  it("a guest order on a number the shop knows goes on that customer — quietly", async () => {
    const before = await sql`select display_name, email, (select count(*)::int from contact_addresses where contact_id = ${ids.known}) as addresses from contacts where id = ${ids.known}`;
    const { body } = await call("POST", "/orders", { body: { items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone: "9876543210", name: "Someone Else", email: "x@example.com", address: home } } });
    expect(body.status).toBe("placed");
    expect(JSON.stringify(body)).not.toMatch(/Asha|Palm Grove/);
    const [d] = await sql`select contact_id::int, meta, delivery_address from documents where public_id = ${body.id}`;
    expect(d!.contact_id).toBe(ids.known);
    expect(d!.meta.online).toMatchObject({ guest: true, name: "Someone Else", email: "x@example.com" });
    expect(d!.delivery_address.line1).toBe(home.line1);
    // the customer's name, email and saved addresses are as they were
    expect(await sql`select display_name, email, (select count(*)::int from contact_addresses where contact_id = ${ids.known}) as addresses from contacts where id = ${ids.known}`).toEqual(before);
  });

  it("signed in: the shop's default address first, picked for the order; their orders list; the address only for them", async () => {
    const sent = await call("POST", "/auth/otp", { body: { phone: "9876543210" } });
    const token = (await call("POST", "/auth/verify", { body: { phone: "9876543210", code: sent.body.testCode } })).body.token as string;
    const own = (await call("POST", "/me/addresses", { token, body: { label: "Office", line1: "Infopark Phase 1", isDefault: true, ...pin } })).body;
    // the shop's default stays the default; the customer's own "default" doesn't take over
    expect(own).toMatchObject({ label: "Office", isDefault: false, fromShop: false });
    const list = (await call("GET", "/me/addresses", { token })).body.items;
    expect(list.map((a: { label: string; isDefault: boolean; fromShop: boolean }) => [a.label, a.isDefault, a.fromShop])).toEqual([["Home", true, true], ["Office", false, false]]);

    expect((await call("POST", "/orders", { token, body: { items: [{ variationId: ids.pizza, quantity: 1 }] } })).body.error).toMatchObject({ code: "BAD_FIELD", field: "addressId" });
    expect((await call("POST", "/orders", { token, body: { items: [{ variationId: ids.pizza, quantity: 1 }], addressId: 999999 } })).res.status).toBe(404);
    const o = (await call("POST", "/orders", { token, body: { items: [{ variationId: ids.pizza, quantity: 2 }], addressId: own.id } })).body;
    expect(o).toMatchObject({ status: "placed", guest: false, total: "480.00", address: null });
    const [d] = await sql`select contact_id::int, delivery_address, meta from documents where public_id = ${o.id}`;
    expect(d).toMatchObject({ contact_id: ids.known, delivery_address: expect.objectContaining({ line1: "Infopark Phase 1", contactName: "Asha Menon" }) });
    expect(d!.meta.online.guest).toBe(false);

    // the orders list: theirs, not the guest order typed on the same number
    const mine = (await call("GET", "/orders", { token })).body;
    expect(mine.items.map((x: { id: string }) => x.id)).toEqual([o.id]);
    expect((await call("GET", `/orders/${o.id}`, { token })).body.address).toMatchObject({ line1: "Infopark Phase 1", latitude: 9.9312 });
    expect((await call("GET", `/orders/${o.id}`)).body.address).toBeNull();
    expect((await call("GET", "/orders")).body.error.code).toBe("SIGN_IN_REQUIRED");

    // pickup needs no address
    expect((await call("POST", "/orders", { token, body: { items: [{ variationId: ids.chicken, quantity: "0.5" }], orderType: "pickup" } })).body).toMatchObject({ orderType: "pickup", payment: "pay_at_pickup", total: "140.00" });
  });

  it("the cart is checked again when ordering, and the minimum order holds", async () => {
    const guest = { phone: "98470 22222", name: "Mini", address: home };
    expect((await call("POST", "/orders", { body: { items: [{ variationId: ids.soldOut, quantity: 1 }], guest } })).body.error).toMatchObject({ code: "CART_CHANGED", field: "items.0" });
    expect((await call("POST", "/orders", { body: { items: [{ variationId: ids.chicken, quantity: "0.25" }], guest } })).body.error.code).toBe("MIN_ORDER");
  });

  it("cancelling: while the shop hasn't confirmed, by the link", async () => {
    const o = (await call("POST", "/orders", { body: { items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone: "98470 33333", name: "Cee", address: home } } })).body;
    const c = (await call("POST", `/orders/${o.id}/cancel`, { body: { reason: "Ordered twice" } })).body;
    expect(c).toMatchObject({ status: "cancelled", statusText: "Cancelled by you", canCancel: false });
    const o2 = (await call("POST", "/orders", { body: { items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone: "98470 33333", name: "Cee", address: home } } })).body;
    await sql`update documents set status = 'confirmed' where public_id = ${o2.id}`;
    expect((await call("GET", `/orders/${o2.id}`)).body.status).toBe("confirmed");
    expect((await call("POST", `/orders/${o2.id}/cancel`)).body.error.code).toBe("TOO_LATE");
    // the shop cancels: the customer never sees the staff's own reason
    await sql`update documents set status = 'cancelled', cancelled_reason = 'Rude on the phone' where public_id = ${o2.id}`;
    expect((await call("GET", `/orders/${o2.id}`)).body).toMatchObject({ status: "cancelled", statusText: "Cancelled by the shop" });
  });

  it("the checkout setting: sign-in only refuses guests, guest only refuses codes", async () => {
    const guestOrder = { items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone: "98470 44444", name: "Dee", address: home } };
    await setStore({ checkout: "signin" });
    expect((await call("POST", "/orders", { body: guestOrder })).body.error.code).toBe("GUEST_CHECKOUT_OFF");
    await setStore({ checkout: "guest" });
    expect((await call("POST", "/auth/otp", { body: { phone: "98470 44444" } })).body.error.code).toBe("SIGN_IN_OFF");
    expect((await call("POST", "/orders", { body: guestOrder })).body.status).toBe("placed");
    await setStore({ checkout: "both", guestPin: false });
    expect((await call("POST", "/orders", { body: { ...guestOrder, guest: { ...guestOrder.guest, phone: "98470 45454", address: { line1: "No pin lane" } } } })).body.status).toBe("placed");
    await setStore({ guestPin: true });
  });

  it("the shop's side: New rings until reviewed, accept, prepare, the real weight, ready (modules/sales-orders.md §Order alerts)", async () => {
    const { and, eq } = await import("drizzle-orm");
    const flow = await import("../src/lib/services/order-flow");
    const [loc] = await db.select().from(s.locations).where(eq(s.locations.businessId, bizId));
    const [user] = await db.select().from(s.users).where(eq(s.users.businessId, bizId));
    await db.update(s.businesses).set({ enabledModules: { ecommerce: true, kitchen: true } }).where(eq(s.businesses.id, bizId));
    await db.insert(s.kitchenStations).values({ businessId: bizId, locationId: loc!.id, name: "Cutting" });
    const [chicken] = await db.select({ id: s.variations.productId }).from(s.variations).where(eq(s.variations.id, ids.chicken));
    await db.update(s.products).set({ requiresProcessing: true, qtyEditableInKitchen: true }).where(eq(s.products.id, chicken!.id));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- only the fields the flow reads
    const session = async (perms: string[], userId = user!.id): Promise<any> => ({ user: { ...user!, id: userId }, business: (await db.select().from(s.businesses).where(eq(s.businesses.id, bizId)))[0], permissions: new Set(["location.access_all", ...perms]), denied: new Set(), locationIds: [] });
    const all = ["sales_order.view_all", "sales_order.confirm", "kitchen.confirm_from_counter"];
    const place = async (phone: string, variationId: number, quantity: number) => {
      const { body } = await call("POST", "/orders", { body: { items: [{ variationId, quantity }], orderType: "pickup", guest: { phone, name: "Ring Test" } } });
      expect(["placed", "confirmed"]).toContain(body.status);
      return (await sql`select id, status, token_no, promised_at from documents where doc_no = ${body.orderNo ?? body.docNo ?? body.number} and business_id = ${bizId}`)[0]!;
    };
    const doc = async (id: number) => (await db.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bizId))))[0]!;

    // it rings for the shop, until somebody opens it
    const a = await place("98473 00001", ids.chicken, 1);
    let p = await flow.orderPoll(await session(all));
    expect(p.orders.find((o) => o.id === Number(a.id))).toMatchObject({ online: true, toAccept: true, customer: "Ring Test", guest: true, items: ["Curry Cut Chicken 1 kg"] });
    expect(p.waiting).toBeGreaterThan(0);
    const waiting = p.waiting;
    await db.transaction(async (tx) => flow.reviewOrdersTx(tx, await session(all), [Number(a.id)]));
    p = await flow.orderPoll(await session(all));
    expect(p.orders.some((o) => o.id === Number(a.id))).toBe(false);
    expect(p.waiting).toBe(waiting); // still in New

    // accept in 30 minutes → a token and the kitchen's ticket; a second accept is refused
    const accept = async (id: number, readyMinutes: number | null) => { const ss = await session(all); return db.transaction((tx) => flow.acceptOrderTx(tx, bizId, id, { userId: user!.id, session: ss, readyMinutes })); };
    await expect(db.transaction(async (tx) => flow.startPreparingTx(tx, await session(all), Number(a.id)))).rejects.toThrow("Accept the order first");
    await accept(Number(a.id), 30);
    let d = await doc(Number(a.id));
    expect(d).toMatchObject({ status: "confirmed", kitchenStatus: "sent" });
    expect(d.tokenNo).toBeTruthy();
    expect(Math.round((d.promisedAt!.getTime() - Date.now()) / 60_000)).toBe(30);
    await expect(accept(Number(a.id), null)).rejects.toThrow("already accepted");

    // preparing needs a kitchen permission; the real weight changes the total
    await expect(db.transaction(async (tx) => flow.startPreparingTx(tx, await session(["sales_order.confirm"]), Number(a.id)))).rejects.toThrow("kitchen.confirm_from_counter");
    await db.transaction(async (tx) => flow.startPreparingTx(tx, await session(all), Number(a.id)));
    expect((await doc(Number(a.id))).kitchenStatus).toBe("preparing");
    const [tl] = await sql`select tl.id from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id where kt.document_id = ${a.id}`;
    await db.transaction(async (tx) => flow.markReadyTx(tx, await session(all), Number(a.id), { [String(tl!.id)]: "1.05" }));
    d = await doc(Number(a.id));
    expect(d).toMatchObject({ status: "ready", kitchenStatus: "ready", grandTotal: "294.0000" });
    expect((await flow.orderPoll(await session(all))).ready.map((r) => r.id)).toContain(Number(a.id));

    // nothing for the kitchen: the order itself is started and made ready; another branch's staff can't touch it
    const b = await place("98473 00002", ids.pizza, 1);
    await accept(Number(b.id), null);
    expect(Math.round(((await doc(Number(b.id))).promisedAt!.getTime() - Date.now()) / 60_000)).toBe(20); // the usual time
    const other = { ...(await session(all)), permissions: new Set(all), locationIds: [loc!.id + 999] };
    await expect(db.transaction((tx) => flow.startPreparingTx(tx, other, Number(b.id)))).rejects.toThrow("No access to this location");
    expect((await flow.orderPoll(other)).waiting).toBe(0);
    await db.transaction(async (tx) => flow.startPreparingTx(tx, await session(all), Number(b.id)));
    expect((await doc(Number(b.id))).meta).toHaveProperty("preparingAt");
    await db.transaction(async (tx) => flow.markReadyTx(tx, await session(all), Number(b.id), {}));
    expect((await doc(Number(b.id))).status).toBe("ready");

    // "accept by itself": straight to Preparing, and still told to the shop
    await db.transaction(async (tx) => flow.saveOrderSettings(tx, await session(all), "orderAccept", { online: "auto", staff: "auto", askTime: true, minutes: 15, reasons: ["Out of stock"], walkInUnpaid: false }));
    const c = await place("98473 00003", ids.pizza, 1);
    expect(c).toMatchObject({ status: "confirmed" });
    p = await flow.orderPoll(await session(all));
    expect(p.orders.find((o) => o.id === Number(c.id))).toMatchObject({ auto: true, toAccept: false });
    // paying online: it waits in New until the money is in
    const w = await place("98473 00004", ids.pizza, 1).then((o) => Number(o.id));
    await sql`update documents set status = 'draft', meta = jsonb_set(meta - 'autoAccepted', '{online}', meta->'online' || '{"payment":"online","paymentStatus":"pending"}') where id = ${w}`;
    await flow.autoAcceptOnline(bizId, w);
    expect((await doc(w)).status).toBe("draft");
    await sql`update documents set meta = jsonb_set(meta, '{online,paymentStatus}', '"paid"') where id = ${w}`;
    await flow.autoAcceptOnline(bizId, w);
    expect((await doc(w)).status).toBe("confirmed");
    // the shop's own New keeps the rest
    await sql`update documents set status = 'draft' where id = ${w}`;

    // a staff order: its taker lands on it, which silences nobody; another person opening it does
    await db.transaction(async (tx) => flow.saveOrderSettings(tx, await session(all), "orderAlerts", { ...(await import("../src/lib/order-alerts")).DEFAULT_ALERTS, staff: true }));
    const [cashier] = await db.insert(s.users).values({ businessId: bizId, firstName: "Cashier", username: "ring-cashier" }).returning();
    await sql`update documents set source = 'pos', created_by = ${cashier!.id}, meta = meta - 'reviewed' - 'online' where id = ${w}`;
    const rings = async (uid: number) => (await flow.orderPoll(await session(all, uid))).orders.some((o) => o.id === w);
    await db.transaction(async (tx) => flow.reviewOrdersTx(tx, await session(all, cashier!.id), [w]));
    expect([await rings(user!.id), await rings(cashier!.id)]).toEqual([true, false]);
    await accept(w, null); // accepting it is a review too
    expect(await rings(user!.id)).toBe(false);
    await sql`update documents set status = 'draft' where id = ${w}`;

    // the alert switched off: nothing rings, New still counts
    await db.transaction(async (tx) => flow.saveOrderSettings(tx, await session(all), "orderAlerts", { ...(await import("../src/lib/order-alerts")).DEFAULT_ALERTS, enabled: false }));
    p = await flow.orderPoll(await session(all));
    expect(p.orders).toEqual([]);
    expect(p.waiting).toBeGreaterThan(0);
    await sql`update businesses set settings = settings - 'orderAlerts' - 'orderAccept' where id = ${bizId}`;
  });

  it("blocked numbers and the guest limits", async () => {
    await setStore({ blockedPhones: ["+919847055555"] });
    const g = (phone: string) => ({ items: [{ variationId: ids.pizza, quantity: 1 }], guest: { phone, name: "Eee", address: home } });
    expect((await call("POST", "/orders", { body: g("98470 55555") })).body.error).toMatchObject({ code: "ORDER_REFUSED", message: "We can't take this order online — please call the shop." });
    expect((await call("POST", "/auth/otp", { body: { phone: "98470 55555" } })).body.error.code).toBe("CUSTOMER_BLOCKED");
    // a customer the shop switched off gets the same answer
    await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Off", mobile: "+919847066666", isActive: false, ecomTest: true });
    expect((await call("POST", "/orders", { body: g("98470 66666") })).body.error.code).toBe("ORDER_REFUSED");

    // three an hour per number
    for (let i = 0; i < 3; i++) expect((await call("POST", "/orders", { body: g("98470 77777") })).body.status).toBe("placed");
    expect((await call("POST", "/orders", { body: g("98470 77777") })).body.error.code).toBe("ORDER_LIMIT");
    // ten a day from one connection
    const fixed = "10.9.9.9";
    for (let i = 0; i < 10; i++) expect((await call("POST", "/orders", { ip: fixed, body: g(`98471 0000${i}`) })).body.status).toBe("placed");
    expect((await call("POST", "/orders", { ip: fixed, body: g("98471 00010") })).body.error.code).toBe("ORDER_LIMIT");
    // the store's daily cap for orders without a code
    await setStore({ guestDailyLimit: 1 });
    expect((await call("POST", "/orders", { body: g("98472 00000") })).body.error.code).toBe("ORDER_LIMIT");
    await setStore({ guestDailyLimit: 50 });
  });
});
