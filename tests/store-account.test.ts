import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/27 §7c — the customer's account through the Store API's route: only after the WhatsApp code; what is due (the
 * same figure as the statement), bills online and at the counter (never drafts or another customer's), one bill with
 * its payments and a UPI link, payments, the statement, the bill an online order became, and the shop's switches.
 * A fresh database is made on the test server and migrated.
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

run("Store API v1 (the customer's account)", () => {
  const name = `bo_storeacc_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let route: Record<"GET" | "POST", Handler>;
  let testKey = "", bizId = 0, token = "";
  let ip = 0;
  const pid = { counterDue: "", online: "", paid: "", draft: "", other: "", order: "" };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of several shapes, checked by the assertions
  const call = async (method: "GET" | "POST", path: string, o: { body?: unknown; token?: string } = {}): Promise<{ res: Response; body: any }> => {
    const headers: Record<string, string> = { "x-store-key": testKey, "x-real-ip": `10.2.0.${++ip}` };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(`https://erp.example.com/api/store/v1${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const segs = new URL(req.url).pathname.replace("/api/store/v1/", "").split("/");
    const res = await route[method](req, { params: Promise.resolve({ path: segs }) });
    return { res, body: await res.json() };
  };
  const setStore = (patch: Record<string, unknown>) => sql`update businesses set settings = jsonb_set(settings, '{ecommerce}', settings->'ecommerce' || ${sql.json(patch as never)}) where id = ${bizId}`;

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const db = await (await import("../src/lib/db/client")).getControlDb();
    const s = await import("../src/lib/db/schema");
    const { newToken, sha256Hex } = await import("../src/lib/mcp/tokens");

    const [biz] = await db.insert(s.businesses).values({
      name: "Fresh Cuts", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹",
      settings: { ecommerce: { live: true, checkout: "both" } },
    }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    const [user] = await db.insert(s.users).values({ authUserId: "11111111-2222-3333-4444-555555555555", businessId: bizId, firstName: "Owner", username: "owner", defaultLocationId: loc!.id }).returning();
    const [unit] = await db.insert(s.units).values({ businessId: bizId, name: "Kilogram", shortName: "kg" }).returning();
    const [p] = await db.insert(s.products).values({ businessId: bizId, name: "Broiler", sku: "BROILER", unitId: unit!.id, soldByWeight: true, manageStock: false }).returning();
    const [v] = await db.insert(s.variations).values({ businessId: bizId, productId: p!.id, name: "DEFAULT", sku: "BROILER-0", sellPriceInc: "200", sellPriceExc: "200" }).returning();
    const [asha] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Asha Menon", firstName: "Asha", mobile: "+919876543210", code: "CU0001", ecomTest: true }).returning();
    const [bob] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Bob", firstName: "Bob", mobile: "+919800000001", code: "CU0002", ecomTest: true }).returning();
    await sql`insert into payment_accounts (business_id, name, upi_id) values (${bizId}, 'Shop UPI', 'freshcuts@upi')`;
    const [cash] = await sql<{ id: number }[]>`insert into payment_methods (business_id, name, code, kind, is_cash) values (${bizId}, 'Cash', 'cash', 'cash', true) returning id`;

    const doc = async (o: { type: string; status: string; contact: number; total: string; paid?: string; days: number; parent?: number; no: string; source?: string; meta?: unknown }) => {
      const [d] = await sql<{ id: number; public_id: string }[]>`
        insert into documents (business_id, location_id, type, status, contact_id, doc_no, doc_date, grand_total, paid_total, created_by, public_id, parent_id, source, meta, notes)
        values (${bizId}, ${loc!.id}, ${o.type}, ${o.status}, ${o.contact}, ${o.no}, now() - make_interval(days => ${o.days}), ${o.total}, ${o.paid ?? "0"}, ${user!.id},
                ${`${bizId}-${crypto.randomUUID().replace(/-/g, "").slice(0, 26)}`}, ${o.parent ?? null}, ${o.source ?? null}, ${sql.json((o.meta ?? {}) as never)}, 'staff only: slow payer')
        returning id, public_id`;
      await sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_inc, line_total) values (${d!.id}, 1, ${p!.id}, ${v!.id}, '1', ${o.total}, ${o.total})`;
      return d!;
    };
    const pay = async (contact: number, amount: string, days: number, dir: "in" | "out", doc?: number, refund = false) => {
      const [x] = await sql<{ id: number }[]>`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by, is_refund, note)
        values (${bizId}, ${loc!.id}, ${contact}, ${dir}, ${cash!.id}, ${amount}, now() - make_interval(days => ${days}), ${user!.id}, ${refund}, 'staff note') returning id`;
      if (doc) await sql`insert into payment_allocations (payment_id, document_id, amount) values (${x!.id}, ${doc}, ${amount})`;
    };
    // at the counter: paid in full, then a return against it, paid back
    const paid = await doc({ type: "sale", status: "final", contact: asha!.id, total: "260", paid: "260", days: 20, no: "INV-0850" });
    await pay(asha!.id, "260", 20, "in", paid.id);
    const ret = await doc({ type: "sale_return", status: "final", contact: asha!.id, total: "60", days: 19, parent: paid.id, no: "CN-0012" });
    await pay(asha!.id, "60", 19, "out", ret.id, true);
    // at the counter, nothing paid
    const counterDue = await doc({ type: "sale", status: "final", contact: asha!.id, total: "1000", days: 6, no: "INV-0902" });
    // an online order that became a bill, part paid on delivery
    const online = await doc({ type: "sale", status: "final", contact: asha!.id, total: "740", paid: "500", days: 3, no: "INV-0918" });
    await pay(asha!.id, "500", 3, "in", online.id);
    const order = await doc({ type: "sales_order", status: "invoiced", contact: asha!.id, total: "722", days: 3, parent: online.id, no: "SO-0131", source: "web", meta: { online: { guest: false, test: true, payment: "cod" } } });
    // never shown: a draft bill, and another customer's
    const draft = await doc({ type: "sale", status: "draft", contact: asha!.id, total: "999", days: 1, no: "INV-DRAFT" });
    const other = await doc({ type: "sale", status: "final", contact: bob!.id, total: "555", days: 2, no: "INV-BOB" });
    Object.assign(pid, { counterDue: counterDue.public_id, online: online.public_id, paid: paid.public_id, draft: draft.public_id, other: other.public_id, order: order.public_id });

    testKey = newToken("bo_pk_test_");
    await db.insert(s.storeApiKeys).values({ businessId: bizId, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_x…", keyHash: await sha256Hex(testKey) });
    route = await import("../src/app/api/store/v1/[...path]/route") as unknown as typeof route;
    const sent = await call("POST", "/auth/otp", { body: { phone: "9876543210" } });
    token = (await call("POST", "/auth/verify", { body: { phone: "9876543210", code: sent.body.testCode } })).body.token as string;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("only after the code: guests and the order link get nothing of the account", async () => {
    for (const path of ["/me/account", "/me/bills", `/me/bills/${pid.counterDue}`, "/me/payments", "/me/statement"]) {
      expect((await call("GET", path)).body.error.code).toBe("SIGN_IN_REQUIRED");
    }
    const link = (await call("GET", `/orders/${pid.order}`)).body;
    expect(link).toMatchObject({ status: "billed", bill: null, address: null });
  });

  it("the store says what the account shows", async () => {
    expect((await call("GET", "/store")).body.account).toEqual({ bills: true, statement: true, payByUpi: true, payOnline: false, showAdvance: false });
  });

  it("to pay: the statement's balance, open bills, the last payment and a UPI link", async () => {
    const a = (await call("GET", "/me/account", { token })).body;
    // billed 260 + 1000 + 740 − return 60, received 260 + 500, paid back 60
    expect(a).toMatchObject({ toPay: "1240.00", advance: null, openBills: 2, lastPayment: { amount: "500.00", method: "Cash" } });
    const upi = new URL(a.payByUpi.replace("upi://", "https://"));
    expect(Object.fromEntries(upi.searchParams)).toMatchObject({ pa: "freshcuts@upi", am: "1240.00", cu: "INR" });
  });

  it("bills: online and at the counter, never drafts or another customer's", async () => {
    const all = (await call("GET", "/me/bills", { token })).body;
    expect(all.items.map((b: { number: string; status: string; due: string | null; onlineOrder: string | null }) => [b.number, b.status, b.due, b.onlineOrder]))
      .toEqual([["INV-0918", "part_paid", "240.00", "SO-0131"], ["INV-0902", "due", "1000.00", null], ["CN-0012", "return", null, null], ["INV-0850", "paid", "0.00", null]]);
    expect(all.items[2]).toMatchObject({ kind: "return", against: "INV-0850" });
    expect((await call("GET", "/me/bills?status=due", { token })).body.items.map((b: { number: string }) => b.number)).toEqual(["INV-0918", "INV-0902"]);
  });

  it("one bill: lines, payments, the printable bill and a UPI link for what is due", async () => {
    const b = (await call("GET", `/me/bills/${pid.online}`, { token })).body;
    expect(b).toMatchObject({ number: "INV-0918", total: "740.00", paid: "500.00", due: "240.00", payments: [{ amount: "500.00", method: "Cash" }] });
    expect(b.items).toEqual([{ title: "Broiler", variation: null, unit: "kg", quantity: "1", unitPrice: "740.00", lineTotal: "740.00" }]);
    expect(b.printUrl).toBe(`https://erp.example.com/i/${pid.online}`);
    expect(b.payByUpi).toContain("am=240.00");
    expect(JSON.stringify(b)).not.toContain("staff");
    expect((await call("GET", `/me/bills/${pid.paid}`, { token })).body.payByUpi).toBeNull();
    for (const id of [pid.other, pid.draft, pid.order]) expect((await call("GET", `/me/bills/${id}`, { token })).body.error.code).toBe("NOT_FOUND");
  });

  it("payments received and paid back", async () => {
    const p = (await call("GET", "/me/payments", { token })).body;
    expect(p.items.map((x: { kind: string; amount: string; bills: string[] }) => [x.kind, x.amount, x.bills]))
      .toEqual([["received", "500.00", ["INV-0918"]], ["paid_back", "60.00", ["CN-0012"]], ["received", "260.00", ["INV-0850"]]]);
    expect(JSON.stringify(p)).not.toContain("staff");
  });

  it("the statement ends on the same balance as To pay", async () => {
    const st = (await call("GET", "/me/statement", { token })).body;
    expect(st).toMatchObject({ opening: "0.00", closing: "1240.00" });
    expect(st.rows.map((r: { kind: string }) => r.kind)).toEqual(["bill", "payment", "return", "refund", "bill", "bill", "payment"]);
    expect(st.rows.at(-1)).toMatchObject({ paid: "500.00", balance: "1240.00" });
    expect(JSON.stringify(st)).not.toContain("staff");
    // paged: one page of 7, the period's billed / paid add up to the closing; page 2 is empty with the same figures
    expect(st).toMatchObject({ page: 1, pageSize: 100, total: 7, hasMore: false });
    expect(Number(st.opening) + Number(st.billed) - Number(st.paid)).toBeCloseTo(Number(st.closing), 2);
    const p2 = (await call("GET", "/me/statement?page=2", { token })).body;
    expect(p2).toMatchObject({ page: 2, rows: [], total: 7, closing: "1240.00", billed: st.billed, paid: st.paid, hasMore: false });
    // a later window folds the earlier rows into the opening balance
    const day = new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10);
    expect((await call("GET", `/me/statement?from=${day}`, { token })).body).toMatchObject({ opening: "1000.00", closing: "1240.00" });
    expect((await call("GET", "/me/statement?from=yesterday", { token })).body.error).toMatchObject({ code: "BAD_PARAMETER", field: "from" });
  });

  it("an online order shows the bill it became, to its owner", async () => {
    const list = (await call("GET", "/orders", { token })).body;
    expect(list.items[0]).toMatchObject({ number: "SO-0131", status: "billed", bill: { id: pid.online, number: "INV-0918", total: "740.00", paid: "500.00", due: "240.00" } });
    expect((await call("GET", `/orders/${pid.order}`, { token })).body.bill).toMatchObject({ number: "INV-0918", due: "240.00" });
  });

  it("the shop's switches: bills off, statement off, the advance", async () => {
    await setStore({ accountBills: false });
    expect((await call("GET", "/me/account", { token })).body.error.code).toBe("NOT_FOUND");
    expect((await call("GET", "/me/bills", { token })).body.error.code).toBe("NOT_FOUND");
    expect((await call("GET", "/orders", { token })).body.items[0].bill).toBeNull();
    expect((await call("GET", "/store")).body.account).toMatchObject({ bills: false, payByUpi: false });
    await setStore({ accountBills: true, accountStatement: false });
    expect((await call("GET", "/me/statement", { token })).body.error.code).toBe("NOT_FOUND");
    expect((await call("GET", "/me/payments", { token })).body.error.code).toBe("NOT_FOUND");
    await setStore({ accountStatement: true, accountUpi: false });
    expect((await call("GET", "/me/account", { token })).body.payByUpi).toBeNull();
    // the customer pays ahead: an advance shows only when the shop turns it on
    await sql`insert into payments (business_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
      select ${bizId}, contact_id, 'in', (select id from payment_methods where business_id = ${bizId} limit 1), 1540, now(), created_by from documents where public_id = ${pid.online}`;
    expect((await call("GET", "/me/account", { token })).body).toMatchObject({ toPay: "0.00", advance: null });
    await setStore({ accountAdvance: true });
    expect((await call("GET", "/me/account", { token })).body).toMatchObject({ toPay: "0.00", advance: "300.00" });
  });
});
