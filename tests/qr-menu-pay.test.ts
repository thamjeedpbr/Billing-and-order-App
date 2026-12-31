import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import postgres from "postgres";
import { eq, sql as q } from "drizzle-orm";
import { DEFAULT_ORDER, UNPAID_MS, type GuestOrder } from "../src/lib/qr-menu/order";

/** docs/41 §5 — paying online from a table's code, against a stand-in for Razorpay, on a database of its own. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };
const SECRET = "test_secret_0123456789", HOOK = "hook_secret_42";
const hmac = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("hex");
type P = { id: string; order_id: string; amount: number; currency: string; status: string; method: string };

function razorpay() {
  const orders = new Map<string, { id: string; amount: number; currency: string }>(), payments: P[] = [], refunds: Array<{ id: string; payment_id: string; amount: number; receipt: string }> = [];
  let n = 0; const me = { orders, payments, refunds, down: false, modes: new Set<string>(), fetch, pay };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  async function fetch(input: RequestInfo | URL, init?: RequestInit) {
    const url = new URL(String(input)), path = url.pathname.replace("/v1", ""), body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.host !== "api.razorpay.com") throw new Error(`unexpected fetch ${url}`);
    if (me.down) return json({ error: { description: "down" } }, 503);
    me.modes.add(atob(String((init!.headers as Record<string, string>).authorization).slice(6)).split("_")[1]!);
    if (path === "/orders") { const o = { id: `order_T${String(++n).padStart(8, "0")}`, amount: body.amount, currency: body.currency }; orders.set(o.id, o); return json(o); }
    const [, kind, id, what] = path.split("/");
    if (kind === "orders") return json({ items: payments.filter((p) => p.order_id === id) });
    const p = payments.find((x) => x.id === id)!;
    if (!what) return json(p);
    if (what === "capture") { p.status = "captured"; return json(p); }
    if (what === "refunds") return json({ items: refunds.filter((r) => r.payment_id === id) });
    const r = { id: `rfnd_T${String(++n).padStart(8, "0")}`, payment_id: id!, amount: body.amount, receipt: body.receipt }; refunds.push(r); return json(r);
  }
  function pay(orderId: string, status = "captured") { const o = orders.get(orderId)!, p = { id: `pay_T${String(++n).padStart(8, "0")}`, order_id: orderId, amount: o.amount, currency: o.currency, status, method: "upi" }; payments.push(p); return p; }
  return me;
}

(testUrl ? describe : describe.skip)("QR orders paid online", () => {
  const name = `bo_qr_pay_${Date.now()}`, rz = razorpay();
  let admin: postgres.Sql, sql: postgres.Sql, s: typeof import("../src/lib/db/schema"), qr: typeof import("../src/lib/services/qr-order"), svc: typeof import("../src/lib/services/qr-menu"), flow: typeof import("../src/lib/services/order-flow"), pay: typeof import("../src/lib/services/online-pay"), keys: typeof import("../src/lib/services/online-pay-settings");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let me: any;
  let table = "", item = 0, n = 0;
  const body = (over = {}) => { const i = String(++n).padStart(6, "0"); return { lines: [{ id: item, qty: 2, note: "", price: "130" }], name: "Asha", phone: "", payment: "online", key: `key-0000-0000-${i}`, device: `device-0000-${i}`, ...over }; };
  const place = async (over = {}) => { const r = await qr.placeTableOrder(table, body(over)); if (!r.ok) throw new Error(r.message); return r; };
  const step = async (o: GuestOrder, b: object) => qr.guestStep(table, o.id, b);
  const verify = (o: GuestOrder, p: P, secret = SECRET) => step(o, { do: "verify", orderId: p.order_id, paymentId: p.id, signature: hmac(secret, `${p.order_id}|${p.id}`) });
  const settings = (order: object) => db.transaction((t) => svc.saveMenuSettingsTx(t, me, { shopName: "", tagline: "", install: true, order: { ...DEFAULT_ORDER, online: "on", ...order } }));
  const doc = async (o: GuestOrder) => (await db.select().from(s.documents).where(eq(s.documents.publicId, o.id)))[0]!;
  const rings = async () => { const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, me.business.id)); return (await flow.orderPoll({ ...me, business: b })).orders.map((o) => o.docNo); };
  const hook = async (p: P) => {
    const [a] = await db.select().from(s.ecomPaymentAccounts).where(eq(s.ecomPaymentAccounts.mode, "live")), raw = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: p } } });
    const { POST } = await import("../src/app/api/store/razorpay/[hook]/route");
    return (await POST(new Request("https://erp.example.com/x", { method: "POST", body: raw, headers: { "x-razorpay-signature": hmac(HOOK, raw) } }), { params: Promise.resolve({ hook: `${me.business.id}.${a!.webhookToken}` }) })).status;
  };
  const job = async (o: GuestOrder) => { const d = await doc(o); return (await db.select().from(s.jobs).where(q`kind = 'qr_unpaid' and (payload->>'documentId')::bigint = ${d.id}`))[0]!; };
  /** as if the guest left the payment window long ago */
  const away = (o: GuestOrder) => db.execute(q`update documents set meta = meta #- '{online,payAt}' where public_id = ${o.id}`);

  beforeAll(async () => {
    vi.stubGlobal("fetch", rz.fetch);
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.DB_CRED_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/qr-menu"); qr = await import("../src/lib/services/qr-order"); flow = await import("../src/lib/services/order-flow"); pay = await import("../src/lib/services/online-pay"); keys = await import("../src/lib/services/online-pay-settings");
    const [b] = await db.insert(s.businesses).values({ name: "Spice", enabledModules: { qr_menu: true }, timeZone: "Asia/Kolkata" }).returning();
    const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: b!.id, username: "spice", firstName: "Spice" }).returning();
    const [loc] = await db.insert(s.locations).values({ businessId: b!.id, name: "Main" } as typeof s.locations.$inferInsert).returning();
    me = { user: { id: u!.id }, business: { ...b! }, permissions: new Set(["location.access_all", "ecommerce.payments", "ecommerce.refund", "ecommerce.settings"]), denied: new Set(), locationIds: [] };
    const [unit] = await db.insert(s.units).values({ businessId: b!.id, name: "Plate", shortName: "pl" }).returning();
    const [p] = await db.insert(s.products).values({ businessId: b!.id, name: "Biryani", sku: "b", unitId: unit!.id }).returning();
    item = (await db.insert(s.variations).values({ businessId: b!.id, productId: p!.id, name: "DEFAULT", sku: "b1", sellPriceInc: "130" }).returning())[0]!.id;
    await db.insert(s.qrMenuItems).values({ businessId: b!.id, productId: p!.id, isVisible: true });
    await db.transaction((t) => svc.addTablesTx(t, me, { kind: "table", locationId: loc!.id, name: "Table", from: 1, to: 1 }));
    table = (await svc.listTables(me))[0]!.token!;
  }, 120_000);
  afterAll(async () => { vi.unstubAllGlobals(); await sql?.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  it("needs the shop's own keys, which the QR menu alone may connect", async () => {
    const { can } = await import("../src/lib/auth/session");
    expect(["ecommerce.payments", "ecommerce.refund", "ecommerce.settings"].map((k) => can(me, k))).toEqual([true, true, false]);
    await expect(settings({})).rejects.toThrow(/Connect Razorpay's live keys/); await expect(settings({ online: "test" })).rejects.toThrow(/test keys/);
    for (const mode of ["live", "test"] as const) await db.transaction((t) => keys.savePaymentAccountTx(t, me, { mode, keyId: `rzp_${mode}_AbCdEf123456`, keySecret: SECRET, webhookSecret: HOOK, onCheckout: false, onBills: false, onlineOnly: false, whenLess: "keep" }));
    await settings({});
  });
  it("rings only when the money is in, once, for the server's own amount", async () => {
    const r = await place();
    expect(r).toMatchObject({ order: { stage: "paying", paid: false, canCancel: true, online: { state: "due", test: false, instead: ["later", "cash"] } }, pay: { amount: 26000, prefill: { name: "Asha", contact: null, email: null } } });
    expect(JSON.stringify(r)).not.toMatch(/Walk-in|0000000000|secret/i); expect(await rings()).toEqual([]);
    const p = rz.pay(r.pay!.orderId, "authorized");
    expect(await verify(r.order, p, "wrong_secret_000")).toMatchObject({ ok: true, order: { stage: "paying" }, payError: expect.stringMatching(/signature/) });
    expect(await verify(r.order, p)).toMatchObject({ ok: true, order: { stage: "waiting", paid: true, online: { state: "paid" } } });
    expect(await hook(p)).toBe(200); expect(await rings()).toEqual([r.order.number]);
    expect(await db.select().from(s.payments).where(eq(s.payments.referenceNo, p.id))).toHaveLength(1); expect(Number((await doc(r.order)).paidTotal)).toBe(260);
    expect([...rz.modes]).toEqual(["live"]);
    expect((await job(r.order)).status).toBe("done"); // never waits in the job queue
    // the guest changes their mind before Accept: all of it goes back
    expect(await step(r.order, { do: "cancel" })).toMatchObject({ order: { stage: "cancelled", ended: { by: "guest" }, online: { state: "returning" } } }); expect(rz.refunds).toMatchObject([{ payment_id: p.id, amount: 26000 }]);
  });
  it("a payment for one order can't pay another", async () => {
    const a = await place(), b = await place(), p = rz.pay(a.pay!.orderId);
    expect(await verify(b.order, p)).toMatchObject({ order: { stage: "paying" }, payError: "No such payment." }); expect(await rings()).toEqual([]);
    for (const o of [a.order, b.order]) await step(o, { do: "cancel" });
  });
  it("the webhook alone is enough, and Pay again finds money already paid instead of asking twice", async () => {
    const a = await place(); await hook(rz.pay(a.pay!.orderId)); expect(await qr.guestOrder(table, a.order.id)).toMatchObject({ stage: "waiting", online: { state: "paid" } });
    const b = await place(); rz.pay(b.pay!.orderId); const again = await step(b.order, { do: "pay" });
    expect(again).toMatchObject({ order: { stage: "waiting" } }); expect("pay" in again && again.pay).toBeFalsy();
    const c = await place(), same = await step(c.order, { do: "pay" }); expect(same).toMatchObject({ pay: { orderId: c.pay!.orderId } });
    rz.down = true; const blind = await step(c.order, { do: "pay" }); rz.down = false; expect(blind).toMatchObject({ payError: expect.stringMatching(/can't reach/) }); expect("pay" in blind && blind.pay).toBeFalsy();
    for (const o of [a.order, b.order, c.order]) await step(o, { do: "cancel" });
  });
  it("the order stays when Razorpay is down, and can be paid to the staff instead", async () => {
    rz.down = true; const r = await place(); rz.down = false;
    expect(r).toMatchObject({ order: { stage: "paying" }, payError: expect.stringMatching(/isn't working/) }); expect(await rings()).toEqual([]);
    expect(await step(r.order, { do: "switch", payment: "cash" })).toMatchObject({ order: { stage: "waiting", payment: "cash", online: null } }); expect((await job(r.order)).status).toBe("done"); expect(await rings()).toEqual([r.order.number]);
    await settings({ cash: false }); const x = await place(); expect(await step(x.order, { do: "switch", payment: "cash" })).toMatchObject({ ok: false }); await settings({});
    for (const o of [r.order, x.order]) await step(o, { do: "cancel" });
  });
  it("drops an unpaid order after 30 minutes, but not one paid, being paid or accepted", async () => {
    const gone = await place(), paid = await place(), kept = await place(), j = await job(gone.order);
    expect(Math.abs(j.runAfter.getTime() - Date.now() - UNPAID_MS)).toBeLessThan(60_000);
    expect(await qr.dropUnpaidJob(j)).toMatchObject({ done: false }); // the window was opened just now
    for (const o of [gone, paid, kept]) await away(o.order);
    rz.down = true; await expect(qr.dropUnpaidJob(j)).rejects.toThrow(); rz.down = false; expect((await doc(gone.order)).status).toBe("draft");
    expect(await qr.dropUnpaidJob(j)).toMatchObject({ result: { dropped: true } }); expect(await qr.guestOrder(table, gone.order.id)).toMatchObject({ stage: "cancelled", ended: { by: "unpaid" }, online: null });
    rz.pay(paid.pay!.orderId); expect(await qr.dropUnpaidJob(await job(paid.order))).toMatchObject({ result: { paid: true } }); expect(await rings()).toEqual([paid.order.number]);
    await db.transaction(async (t) => flow.acceptOrderTx(t, me.business.id, (await doc(kept.order)).id, { userId: me.user.id }));
    expect(await qr.dropUnpaidJob(await job(kept.order))).toMatchObject({ result: { kept: true } }); expect(await qr.guestOrder(table, kept.order.id)).toMatchObject({ stage: "accepted", online: { state: "due" } });
    // paid after it was dropped: sent straight back
    const late = rz.pay(gone.pay!.orderId); expect(await hook(late)).toBe(200);
    const [op] = await db.select().from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.rzpPaymentId, late.id)); expect(op!.refunds).toMatchObject([{ amount: "260.00" }]);
    await pay.runRefund(me.business.id, op!.id, op!.refunds[0]!.paymentId); expect(rz.refunds.at(-1)).toMatchObject({ payment_id: late.id, amount: 26000 });
    await step(paid.order, { do: "cancel" });
  });
  it("a walk-in's extra money never stays behind as an advance", async () => {
    const r = await place(), p = rz.pay(r.pay!.orderId); await verify(r.order, p);
    const [op] = await db.select().from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.rzpPaymentId, p.id));
    expect(await db.transaction((t) => pay.keepExcessOf(t, me.business.id, [op!.paymentId!]))).toEqual(new Set()); // the shop keeps differences, but not a walk-in's
    // billed at the counter in the meantime: nothing left to pay
    const x = await place(); await db.update(s.documents).set({ status: "invoiced" }).where(eq(s.documents.publicId, x.order.id)); const twice = rz.pay(x.pay!.orderId); await hook(twice);
    const [o2] = await db.select().from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.rzpPaymentId, twice.id)); expect(o2!.refunds).toMatchObject([{ amount: "260.00", status: "pending" }]);
    await step(r.order, { do: "cancel" });
  });
  it("test keys are marked as a test everywhere", async () => {
    rz.modes.clear(); await settings({ online: "test" }); const r = await place(); expect(r).toMatchObject({ order: { online: { test: true } }, pay: { keyId: "rzp_test_AbCdEf123456" } }); expect([...rz.modes]).toEqual(["test"]);
    expect(((await doc(r.order)).meta as { online: object }).online).toMatchObject({ test: true, channel: "qr" });
    expect((await place({ payment: "later" })).order.online).toBeNull();
  });
});
