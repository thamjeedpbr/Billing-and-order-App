import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/27 §7d–7f — paying online with the shop's own Razorpay (a fake Razorpay answers `fetch`): connecting the keys,
 * an order paid online (the signature check, recorded once whichever of the check and the webhook comes first), a
 * failed payment and pay in person, cancelling a paid order (refunded through Razorpay), a staff refund, paying a bill
 * and the whole account; the permission split for existing roles; platform settings with the server's fallback.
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
type FakePayment = { id: string; order_id: string; amount: number; currency: string; status: string; method: string };

const KEY_ID = "rzp_test_AbCdEf123456", KEY_SECRET = "test_secret_0123456789", HOOK_SECRET = "hook_secret_42";

async function hmac(secret: string, text: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Razorpay, as far as the store uses it. `pay(orderId, status)` makes a payment for one of its orders. */
function fakeRazorpay() {
  const orders = new Map<string, { id: string; amount: number; currency: string }>();
  const payments = new Map<string, FakePayment>();
  const refunds: Array<{ id: string; payment_id: string; amount: number; receipt: string; status: string }> = [];
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "api.razorpay.com") throw new Error(`unexpected fetch ${url}`);
    const auth = atob(String((init?.headers as Record<string, string>).authorization).replace(/^Basic /, ""));
    if (auth !== `${KEY_ID}:${KEY_SECRET}`) return json(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const path = url.pathname.replace(/^\/v1/, "");
    const m = (re: RegExp) => re.exec(path);
    if (init?.method === "GET" && path === "/payments") return json(200, { items: [] });
    if (init?.method === "POST" && path === "/orders") { const o = { id: `order_T${String(++n).padStart(8, "0")}`, amount: body.amount, currency: body.currency, status: "created" }; orders.set(o.id, o); return json(200, o); }
    let x = m(/^\/payments\/(pay_\w+)$/);
    if (x && init?.method === "GET") { const p = payments.get(x[1]!); return p ? json(200, p) : json(400, { error: { description: "The id provided does not exist" } }); }
    x = m(/^\/payments\/(pay_\w+)\/capture$/);
    if (x) { const p = payments.get(x[1]!)!; p.status = "captured"; return json(200, p); }
    x = m(/^\/payments\/(pay_\w+)\/refunds$/);
    if (x) return json(200, { items: refunds.filter((r) => r.payment_id === x![1]) });
    x = m(/^\/payments\/(pay_\w+)\/refund$/);
    if (x) { const r = { id: `rfnd_T${String(++n).padStart(8, "0")}`, payment_id: x[1]!, amount: body.amount, receipt: body.receipt, status: "processed" }; refunds.push(r); return json(200, r); }
    return json(404, { error: { description: `no route ${path}` } });
  };
  const pay = (orderId: string, status = "captured", method = "upi") => {
    const o = orders.get(orderId)!;
    const p = { id: `pay_T${String(++n).padStart(8, "0")}`, order_id: orderId, amount: o.amount, currency: o.currency, status, method };
    payments.set(p.id, p);
    return p;
  };
  return { fetch, pay, orders, payments, refunds };
}

run("Store API v1 (paying online with Razorpay)", () => {
  const name = `bo_storepay_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let route: Record<"GET" | "POST", Handler>;
  let testKey = "", bizId = 0, token = "", userId = 0, contactId = 0;
  let ip = 0;
  const ids = { chicken: 0, bill: "", bill2: "" };
  const rz = fakeRazorpay();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services take a session; the tests need only these fields
  let session: any;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of several shapes, checked by the assertions
  const call = async (method: "GET" | "POST", path: string, o: { body?: unknown; token?: string } = {}): Promise<{ res: Response; body: any }> => {
    const headers: Record<string, string> = { "x-store-key": testKey, "x-real-ip": `10.3.0.${++ip}` };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(`https://erp.example.com/api/store/v1${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const segs = new URL(req.url).pathname.replace("/api/store/v1/", "").split("/");
    const res = await route[method](req, { params: Promise.resolve({ path: segs }) });
    return { res, body: await res.json() };
  };
  const verify = async (orderId: string, paymentId: string, secret = KEY_SECRET) =>
    call("POST", "/pay/verify", { body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: await hmac(secret, `${orderId}|${paymentId}`) } });
  const hook = async (event: string, entity: unknown, secret = HOOK_SECRET) => {
    const [a] = await sql<{ webhook_token: string }[]>`select webhook_token from ecom_payment_accounts where business_id = ${bizId} and mode = 'test'`;
    const raw = JSON.stringify({ event, payload: event.startsWith("refund") ? { refund: { entity } } : { payment: { entity } } });
    const { POST } = await import("../src/app/api/store/razorpay/[hook]/route");
    return POST(new Request("https://erp.example.com/x", { method: "POST", body: raw, headers: { "x-razorpay-signature": await hmac(secret, raw) } }), { params: Promise.resolve({ hook: `${bizId}.${a!.webhook_token}` }) });
  };
  let guests = 0; // one number per order: the guest daily limit is not what these tests are about
  const guestOrder = (extra: Record<string, unknown> = {}) => call("POST", "/orders", { body: { items: [{ variationId: ids.chicken, quantity: 1 }], orderType: "pickup", guest: { phone: `98470 2222${guests++}`, name: "Ravi" }, ...extra } });
  const docOf = async (publicId: string) => (await sql<{ id: number; paid_total: string; status: string; meta: { online?: Record<string, unknown> } }[]>`select id, paid_total::text, status, meta from documents where public_id = ${publicId}`)[0]!;

  beforeAll(async () => {
    vi.stubGlobal("fetch", rz.fetch);
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    process.env.DB_CRED_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const db = await (await import("../src/lib/db/client")).getControlDb();
    const s = await import("../src/lib/db/schema");
    const { newToken, sha256Hex } = await import("../src/lib/mcp/tokens");
    const [biz] = await db.insert(s.businesses).values({
      name: "Fresh Cuts", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹",
      settings: { ecommerce: { live: true, checkout: "both", pickup: { enabled: true } } },
    }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    const [user] = await db.insert(s.users).values({ authUserId: "11111111-2222-3333-4444-666666666666", businessId: bizId, firstName: "Owner", username: "owner", defaultLocationId: loc!.id }).returning();
    userId = user!.id;
    await sql`insert into account_types (business_id, name) values (${bizId}, 'Bank')`;
    const [unit] = await db.insert(s.units).values({ businessId: bizId, name: "Pieces", shortName: "pcs" }).returning();
    const [p] = await db.insert(s.products).values({ businessId: bizId, name: "Broiler", sku: "BROILER", unitId: unit!.id, manageStock: false }).returning();
    const [v] = await db.insert(s.variations).values({ businessId: bizId, productId: p!.id, name: "DEFAULT", sku: "BROILER-0", sellPriceInc: "642", sellPriceExc: "642" }).returning();
    ids.chicken = v!.id;
    await db.insert(s.ecomProductListings).values({ businessId: bizId, productId: p!.id, isVisible: true });
    const [asha] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Asha Menon", firstName: "Asha", mobile: "+919876543210", code: "CU0001", ecomTest: true }).returning();
    contactId = asha!.id;
    const bill = async (no: string, total: string, days: number) => (await sql<{ public_id: string }[]>`
      insert into documents (business_id, location_id, type, status, contact_id, doc_no, doc_date, grand_total, paid_total, created_by, public_id)
      values (${bizId}, ${loc!.id}, 'sale', 'final', ${asha!.id}, ${no}, now() - make_interval(days => ${days}), ${total}, 0, ${user!.id}, ${`${bizId}-${crypto.randomUUID().replace(/-/g, "").slice(0, 26)}`}) returning public_id`)[0]!.public_id;
    ids.bill = await bill("INV-0902", "450", 5);
    ids.bill2 = await bill("INV-0903", "300", 2);
    testKey = newToken("bo_pk_test_");
    await db.insert(s.storeApiKeys).values({ businessId: bizId, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_x…", keyHash: await sha256Hex(testKey) });
    route = await import("../src/app/api/store/v1/[...path]/route") as unknown as typeof route;
    const sent = await call("POST", "/auth/otp", { body: { phone: "9876543210" } });
    token = (await call("POST", "/auth/verify", { body: { phone: "9876543210", code: sent.body.testCode } })).body.token as string;
    const [b] = await db.select().from(s.businesses).where((await import("drizzle-orm")).eq(s.businesses.id, bizId));
    session = { user: { id: userId, defaultLocationId: loc!.id }, business: b, permissions: new Set(["ecommerce.refund"]), denied: new Set(), locationIds: [loc!.id] };
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("not connected: no online payment, and asking for it is refused", async () => {
    expect((await call("GET", "/store")).body.payments).toEqual({ cashOnDelivery: true, payAtPickup: true, online: null });
    expect((await guestOrder({ payment: "online" })).body.error).toMatchObject({ code: "PAYMENT_UNAVAILABLE", field: "payment" });
  });

  it("connecting: the key must match the mode, a new account needs its secret, the keys are checked", async () => {
    const { getDb } = await import("../src/lib/db/client");
    const { savePaymentAccountTx, checkPaymentAccount } = await import("../src/lib/services/online-pay-settings");
    const db = await getDb();
    const base = { mode: "test" as const, webhookSecret: HOOK_SECRET, onCheckout: true, onBills: true, onlineOnly: false, whenLess: "refund" as const };
    await expect(db.transaction((tx) => savePaymentAccountTx(tx, session, { ...base, keyId: "rzp_live_AbCdEf123456", keySecret: KEY_SECRET }))).rejects.toThrow(/live key/);
    await expect(db.transaction((tx) => savePaymentAccountTx(tx, session, { ...base, keyId: KEY_ID, keySecret: null }))).rejects.toThrow(/key secret/);
    await db.transaction((tx) => savePaymentAccountTx(tx, session, { ...base, keyId: KEY_ID, keySecret: "wrong_secret_000000" }));
    expect(await checkPaymentAccount(session, "test")).toMatchObject({ ok: false, error: expect.stringMatching(/wrong/) });
    // the right secret; the secret is stored sealed, never as typed
    await db.transaction((tx) => savePaymentAccountTx(tx, session, { ...base, keyId: KEY_ID, keySecret: KEY_SECRET }));
    expect(await checkPaymentAccount(session, "test")).toEqual({ ok: true });
    const [a] = await sql<{ key_secret: string; webhook_secret: string }[]>`select key_secret, webhook_secret from ecom_payment_accounts where business_id = ${bizId}`;
    expect(a!.key_secret).not.toContain(KEY_SECRET);
    expect(a!.key_secret.endsWith("|6789")).toBe(true);
    const [m] = await sql<{ code: string; kind: string }[]>`select code, kind from payment_methods where business_id = ${bizId} and code = 'razorpay'`;
    expect(m).toEqual({ code: "razorpay", kind: "online" });
    const st = (await call("GET", "/store")).body;
    expect(st.payments.online).toEqual({ provider: "razorpay", keyId: KEY_ID, only: false });
    expect(st.account.payOnline).toBe(true);
  });

  let paidOrder = "";
  it("an order paid online: Razorpay order for the server's total, the signature checked, recorded once", async () => {
    const placed = (await guestOrder({ payment: "online" })).body;
    expect(placed).toMatchObject({ payment: "online", paymentStatus: "pending", canPay: true, total: "642.00", payError: null });
    expect(placed.pay).toMatchObject({ provider: "razorpay", keyId: KEY_ID, amount: 64200, currency: "INR", prefill: { contact: expect.stringMatching(/^\+91984702222\d$/) } });
    paidOrder = placed.id;
    // Try again before paying: the same Razorpay order
    expect((await call("POST", `/orders/${placed.id}/pay`)).body.pay.orderId).toBe(placed.pay.orderId);
    const p = rz.pay(placed.pay.orderId);
    expect((await verify(placed.pay.orderId, p.id, "not-the-secret")).body.error.code).toBe("BAD_SIGNATURE");
    expect((await verify(placed.pay.orderId, p.id)).body).toMatchObject({ status: "paid", purpose: "order", amount: "642.00", orderId: placed.id });
    // again, and the webhook: nothing doubles
    expect((await verify(placed.pay.orderId, p.id)).body.status).toBe("paid");
    expect((await hook("payment.captured", p)).status).toBe(200);
    expect((await hook("payment.captured", p, "wrong")).status).toBe(403);
    const pays = await sql<{ amount: string; reference_no: string }[]>`select amount::text, reference_no from payments where business_id = ${bizId} and reference_no = ${p.id}`;
    expect(pays).toEqual([{ amount: "642.0000", reference_no: p.id }]);
    const d = await docOf(placed.id);
    expect(d.paid_total).toBe("642.0000");
    expect(d.meta.online).toMatchObject({ payment: "online", paymentStatus: "paid" });
    const back = (await call("GET", `/orders/${placed.id}`)).body;
    expect(back).toMatchObject({ paymentStatus: "paid", canPay: false, paidOnline: { amount: "642.00", method: "upi", reference: p.id, refunded: null } });
    expect((await call("POST", `/orders/${placed.id}/pay`)).body.error.code).toBe("ALREADY_PAID");
  });

  it("a staff refund: part, then no more than what is left; Razorpay is asked once", async () => {
    const { getDb } = await import("../src/lib/db/client");
    const { refundForOrderTx, runRefund } = await import("../src/lib/services/online-pay");
    const Decimal = (await import("decimal.js")).default;
    const db = await getDb();
    const d = await docOf(paidOrder);
    const made = await db.transaction((tx) => refundForOrderTx(tx, session, d.id, new Decimal(100), "One item short"));
    expect(made).toHaveLength(1);
    await runRefund(bizId, made[0]!.onlineId, made[0]!.refundPaymentId);
    await runRefund(bizId, made[0]!.onlineId, made[0]!.refundPaymentId);
    expect(rz.refunds.filter((r) => r.receipt === `r${made[0]!.refundPaymentId}`)).toHaveLength(1);
    expect((await docOf(paidOrder)).paid_total).toBe("542.0000");
    await expect(db.transaction((tx) => refundForOrderTx(tx, session, d.id, new Decimal(600), "Too much"))).rejects.toThrow(/At most 542.00/);
    expect((await call("GET", `/orders/${paidOrder}`)).body.paidOnline).toMatchObject({ amount: "642.00", refunded: "100.00" });
  });

  it("the customer cancels a paid order: the rest goes back through Razorpay", async () => {
    const out = (await call("POST", `/orders/${paidOrder}/cancel`, { body: {} })).body;
    expect(out).toMatchObject({ status: "cancelled", paymentStatus: "refunded", paidOnline: { refunded: "642.00" } });
    expect(rz.refunds.map((r) => r.amount)).toEqual([10000, 54200]);
    const [op] = await sql<{ refunds: Array<{ status: string }> }[]>`select refunds from ecom_online_payments where business_id = ${bizId} and status = 'paid' order by id limit 1`;
    expect(op!.refunds.map((r) => r.status)).toEqual(["sent", "sent"]);
    // the money in and out cancel: no advance left behind
    const [bal] = await sql<{ n: string }[]>`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)::text as n from payments where business_id = ${bizId} and contact_id = (select contact_id from documents where public_id = ${paidOrder}) and deleted_at is null`;
    expect(Number(bal!.n)).toBe(0);
  });

  it("a failed payment, then pay in person instead", async () => {
    const placed = (await guestOrder({ payment: "online" })).body;
    const p = rz.pay(placed.pay.orderId, "failed");
    expect((await hook("payment.failed", { ...p, error_description: "Payment declined by bank" })).status).toBe(200);
    expect((await call("GET", `/orders/${placed.id}`)).body).toMatchObject({ paymentStatus: "failed", canPay: true });
    const after = (await call("POST", `/orders/${placed.id}/pay-in-person`)).body;
    expect(after).toMatchObject({ payment: "pay_at_pickup", paymentStatus: null, canPay: false });
  });

  it("authorized only: captured, then recorded (the webhook alone, no shop-front check)", async () => {
    const placed = (await guestOrder({ payment: "online" })).body;
    const p = rz.pay(placed.pay.orderId, "authorized");
    expect((await hook("payment.authorized", p)).status).toBe(200);
    expect(rz.payments.get(p.id)!.status).toBe("captured");
    expect((await call("GET", `/orders/${placed.id}`)).body.paymentStatus).toBe("paid");
  });

  it("online only: in person is refused, and an order without `payment` is paid online", async () => {
    await sql`update ecom_payment_accounts set online_only = true where business_id = ${bizId}`;
    expect((await call("GET", "/store")).body.payments).toMatchObject({ payAtPickup: false, online: { only: true } });
    expect((await guestOrder({ payment: "in_person" })).body.error.code).toBe("PAYMENT_UNAVAILABLE");
    expect((await guestOrder()).body).toMatchObject({ payment: "online", paymentStatus: "pending" });
    await sql`update ecom_payment_accounts set online_only = false where business_id = ${bizId}`;
  });

  it("a bill and the whole account paid online (signed in)", async () => {
    expect((await call("POST", `/me/bills/${ids.bill}/pay`)).body.error.code).toBe("SIGN_IN_REQUIRED");
    expect((await call("GET", `/me/bills/${ids.bill}`, { token })).body).toMatchObject({ due: "450.00", payOnline: true });
    const one = (await call("POST", `/me/bills/${ids.bill}/pay`, { token })).body.pay;
    expect(one).toMatchObject({ amount: 45000, description: "Bill INV-0902" });
    expect((await verify(one.orderId, rz.pay(one.orderId).id)).body).toMatchObject({ status: "paid", purpose: "bill", billId: ids.bill });
    expect((await call("GET", `/me/bills/${ids.bill}`, { token })).body).toMatchObject({ status: "paid", due: "0.00", payOnline: false });
    const acc = (await call("GET", "/me/account", { token })).body;
    expect(acc).toMatchObject({ toPay: "300.00", payOnline: true });
    const all = (await call("POST", "/me/account/pay", { token })).body.pay;
    expect(all.amount).toBe(30000);
    expect((await verify(all.orderId, rz.pay(all.orderId).id)).body.status).toBe("paid");
    expect((await call("GET", "/me/account", { token })).body).toMatchObject({ toPay: "0.00", payOnline: false });
    expect((await call("POST", "/me/account/pay", { token })).body.error.code).toBe("ALREADY_PAID");
    const listed = (await call("GET", "/me/payments", { token })).body.items;
    expect(listed[0]).toMatchObject({ kind: "received", amount: "300.00", method: "Razorpay" });
    void contactId;
  });

  it("switched off for bills: no pay buttons, and the endpoints refuse", async () => {
    await sql`update ecom_payment_accounts set on_bills = false, on_checkout = false where business_id = ${bizId}`;
    const st = (await call("GET", "/store")).body;
    expect(st.payments.online).toBeNull();
    expect(st.account.payOnline).toBe(false);
    expect((await call("POST", `/me/bills/${ids.bill2}/pay`, { token })).body.error.code).toBe("PAYMENT_UNAVAILABLE");
    await sql`update ecom_payment_accounts set on_bills = true, on_checkout = true where business_id = ${bizId}`;
  });

  it("roles that had “manage the online store” get the new keys, never the sensitive ones", async () => {
    const { getDb } = await import("../src/lib/db/client");
    const { seedPermissionRegistry } = await import("../src/lib/services/provision");
    const db = await getDb();
    await seedPermissionRegistry(db as never);
    await sql`insert into permissions (key, module, action, label) values ('ecommerce.manage', 'ecommerce', 'manage', 'old') on conflict do nothing`;
    const [role] = await sql<{ id: number }[]>`insert into roles (business_id, name) values (${bizId}, 'Shop manager') returning id`;
    await sql`insert into role_permissions (role_id, permission_key) values (${role!.id}, 'ecommerce.manage'), (${role!.id}, 'ecommerce.view')`;
    await seedPermissionRegistry(db as never);
    await seedPermissionRegistry(db as never);
    const keys = (await sql<{ k: string }[]>`select permission_key as k from role_permissions where role_id = ${role!.id} order by 1`).map((r) => r.k);
    expect(keys).toEqual(["ecommerce.banners", "ecommerce.block_number", "ecommerce.catalog", "ecommerce.checkout", "ecommerce.settings", "ecommerce.view"]);
    expect((await sql`select 1 from permissions where key = 'ecommerce.manage'`).length).toBe(0);
  });

  it("platform settings: set here wins, else the server's setting; secrets are sealed", async () => {
    const { platformSettings } = await import("../src/lib/platform-settings");
    const { seal } = await import("../src/lib/db/secret-box");
    process.env.WHATSAPP_OTP_TOKEN = "from-env-token";
    delete process.env.WHATSAPP_OTP_TEMPLATE;
    expect(await platformSettings(["whatsapp_otp.token", "whatsapp_otp.template", "whatsapp_otp.phone_number_id"])).toEqual({
      "whatsapp_otp.token": "from-env-token", "whatsapp_otp.template": "verification_code", "whatsapp_otp.phone_number_id": process.env.WHATSAPP_OTP_PHONE_NUMBER_ID ?? null,
    });
    await sql`insert into platform_settings (key, value, is_secret) values ('whatsapp_otp.token', ${`${await seal("saved-token-abcd")}|abcd`}, true), ('whatsapp_otp.template', 'login_code', false)`;
    expect(await platformSettings(["whatsapp_otp.token", "whatsapp_otp.template"])).toEqual({ "whatsapp_otp.token": "saved-token-abcd", "whatsapp_otp.template": "login_code" });
    delete process.env.WHATSAPP_OTP_TOKEN;
  });
});
