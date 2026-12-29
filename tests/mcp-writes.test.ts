import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/26 slice 3 — changes through POST /mcp: the write catalog runs the app's own actions as the connected user.
 * Checked: confirm-before-write, no repeat of the same change, patch updates keep what isn't mentioned, a bill is
 * always a non-POS invoice, read-only connections and roles without the permission are refused, audit rows.
 * A fresh database is made, migrated and provisioned like a new business.
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("AI connector changes over /mcp", () => {
  const name = `bo_mcpw_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let POST: (req: Request) => Promise<Response>;
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let write = "", read = "", clerk = "", bizId = 0, locId = 0, cashId = 0, unitId = 0;
  const OWNER = crypto.randomUUID(), CLERK = crypto.randomUUID();

  const rpc = async (body: unknown, t: string) => {
    const res = await POST(new Request("https://erp.example.com/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t}` }, body: JSON.stringify(body) }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON-RPC replies of several shapes, checked by the assertions
    return (await res.json()) as any;
  };
  const tool = async (tname: string, args: Record<string, unknown>, t = write) => {
    const j = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tname, arguments: args } }, t);
    const r = j.result as { content: Array<{ text: string }>; isError?: boolean };
    let v: unknown = r.content[0]!.text;
    try { v = JSON.parse(r.content[0]!.text); } catch { /* text */ }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- results of many shapes
    return { isError: !!r.isError, v: v as any };
  };
  /** Run catalog action `n` ("sales.create") through its own tool ("sales_create"). */
  const act = (n: string, input: Record<string, unknown>, extra: Record<string, unknown> = { confirmed: true }, t = write) => tool(n.replace(/\./g, "_"), { ...input, ...extra }, t);

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
    const { newToken, sha256Hex, TOKEN_PREFIX, displayPrefix } = await import("../src/lib/mcp/tokens");
    const { eq, and } = await import("drizzle-orm");

    await seedPermissionRegistry(db as never);
    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹" }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    locId = loc!.id;
    await provisionBusiness(db as never, bizId);
    const adminRole = (await db.query.roles.findFirst({ where: and(eq(s.roles.businessId, bizId), eq(s.roles.name, "Admin")) }))!;
    const [clerkRole] = await db.insert(s.roles).values({ businessId: bizId, name: "AI tester", isSystem: false }).returning();
    await db.insert(s.rolePermissions).values(["ai.connect", "contact.customer.view_all", "product.view"].map((k) => ({ roleId: clerkRole!.id, permissionKey: k })));
    const [owner] = await db.insert(s.users).values({ authUserId: OWNER, businessId: bizId, username: "owner", firstName: "Owner", defaultLocationId: locId }).returning();
    const [cl] = await db.insert(s.users).values({ authUserId: CLERK, businessId: bizId, username: "clerk", firstName: "Clerk" }).returning();
    await db.insert(s.userRoles).values([{ userId: owner!.id, roleId: adminRole.id }, { userId: cl!.id, roleId: clerkRole!.id }]);
    await db.insert(s.userLocations).values([{ userId: owner!.id, locationId: locId }, { userId: cl!.id, locationId: locId }]);
    cashId = (await db.query.paymentMethods.findFirst({ where: and(eq(s.paymentMethods.businessId, bizId), eq(s.paymentMethods.code, "cash")) }))!.id;
    unitId = (await db.query.units.findFirst({ where: eq(s.units.businessId, bizId) }))!.id;

    const conn = async (userId: number, auth: string, access: "read" | "write") => {
      const t = newToken(TOKEN_PREFIX.personal);
      await db.insert(s.aiConnections).values({ businessId: bizId, userId, authUserId: auth, name: "Claude Code", type: "token", access, tokenPrefix: displayPrefix(t), accessTokenHash: await sha256Hex(t) });
      return t;
    };
    write = await conn(owner!.id, OWNER, "write");
    read = await conn(owner!.id, OWNER, "read");
    clerk = await conn(cl!.id, CLERK, "write");
    POST = (await import("../src/app/mcp/route")).POST;
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("tells a Read & write assistant the common jobs, and a read-only one only how to look", async () => {
    const init = (t: string) => rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, t);
    expect((await init(write)).result.instructions).toMatch(/Common jobs/);
    expect((await init(read)).result.instructions).not.toMatch(/Common jobs/);
    const listed = async (t: string) => ((await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, t)).result.tools as Array<{ name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean }; inputSchema: { properties: Record<string, unknown> } }>);
    const w = await listed(write);
    expect(w.map((a) => a.name)).toEqual(expect.arrayContaining(["contacts_create", "sales_create", "options_list", "expenses_create"]));
    const sale = w.find((a) => a.name === "sales_create")!;
    expect(sale.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(sale.inputSchema.properties).toHaveProperty("confirmed");
    expect(sale.inputSchema.properties).not.toHaveProperty("clientKey"); // hidden fields stay hidden
    expect((await listed(read)).some((a) => !a.annotations.readOnlyHint)).toBe(false);
    expect((await tool("get_current_user", {})).v.connection).toMatchObject({ access: "write", can_make_changes: true });
  });

  it("repair prices: read, change after the yes, and refused without the permission", async () => {
    const off = await act("repair_prices.list", {}, {});
    expect(off.isError).toBe(true); // the Repair module is off
    await sql`update businesses set enabled_modules = enabled_modules || '{"repair": true}' where id = ${bizId}`;
    const made = await act("repair_prices.set_issue", { issue: "Display change", used_for: ["All"], defaults: [{ price: 1000 }, { group: "Wholesale", price: 800 }] });
    expect(made.v).toMatchObject({ done: true, added: true });
    const change = { defaults: [{ issue: "Display change", group: "Wholesale", price: 850 }] };
    expect(JSON.stringify((await act("repair_prices.set", change, {})).v)).toContain("NOT run");
    expect((await act("repair_prices.set", change)).v).toMatchObject({ done: true, saved: 1, changes: [{ issue: "Display change", group: "Wholesale", before: "800", now: "850" }] });
    const seen = await act("repair_prices.list", {}, {});
    expect(seen.v.issues.find((i: { issue: string }) => i.issue === "Display change")).toMatchObject({ default_charges: { Normal: "1000", Wholesale: "850" }, used_for: ["All"], every_job: false });
    expect((await act("repair_prices.set", { defaults: [{ issue: "Nope", price: 1 }] })).v.error).toContain('no issue "Nope"');
    expect((await act("repair_prices.set", change, { confirmed: true }, clerk)).isError).toBe(true);
    await sql`update businesses set enabled_modules = enabled_modules - 'repair' where id = ${bizId}`;
  });

  it("gives the ids a change needs", async () => {
    const m = await act("options.list", { list: "payment_methods" }, {});
    expect(m.v.items.map((x: { name: string }) => x.name)).toContain("Cash");
    expect((await act("options.list", { list: "units" }, {})).v.items.length).toBeGreaterThan(0);
    expect((await act("options.list", { list: "technicians" }, {})).isError).toBe(true); // repair module is off
  });

  let contactId = 0;
  it("never changes anything without confirmed: true, then makes it once", async () => {
    const input = { kind: "customer", entityType: "individual", firstName: "Fatima", mobile: "9876543210", email: "f@example.com", billing: { city: "Kochi" }, shipping: { sameAsBilling: true } };
    const unconfirmed = await act("contacts.create", input, {});
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.v).toMatch(/NOT run/);
    expect(await sql`select 1 from contacts where first_name = 'Fatima'`).toHaveLength(0);

    const made = await act("contacts.create", input);
    expect(made.isError).toBe(false);
    expect(made.v).toMatchObject({ done: true, ref: expect.stringMatching(/^contact:\d+$/) });
    contactId = made.v.id;
    const [row] = await sql`select mobile, display_name from contacts where id = ${contactId}`;
    expect(row).toMatchObject({ mobile: "+919876543210", display_name: "Fatima" }); // the app's own phone rule ran

    const again = await act("contacts.create", input);
    expect(again.isError).toBe(true);
    expect(again.v).toMatch(/already succeeded \(contact:\d+\)/);
    expect(await sql`select 1 from contacts where first_name = 'Fatima'`).toHaveLength(1);
  });

  it("an update changes only what it names", async () => {
    const r = await act("contacts.update", { contactId, email: "fatima@example.com", billing: { line1: "MG Road" } });
    expect(r.v).toMatchObject({ done: true, ref: `contact:${contactId}` });
    const [c] = await sql`select email, mobile, first_name, kind from contacts where id = ${contactId}`;
    expect(c).toMatchObject({ email: "fatima@example.com", mobile: "+919876543210", first_name: "Fatima", kind: "customer" });
    const [a] = await sql`select line_1 as line1, city from contact_addresses where contact_id = ${contactId} and is_default_billing`;
    expect(a).toMatchObject({ line1: "MG Road", city: "Kochi" });
    expect((await act("contacts.update", { contactId: 999999, email: "x@example.com" })).v.error).toMatch(/No such record/);
  });

  let variationId = 0, productId = 0;
  it("creates and patches a product without switching it off or dropping its variation", async () => {
    const p = await act("products.create", { name: "Phone case", unitId, manageStock: true, isActive: true, variations: [{ sellPriceInc: 250, purchasePriceExc: 100 }] });
    expect(p.v).toMatchObject({ done: true });
    productId = p.v.id;
    const [v] = await sql`select id from variations where product_id = ${productId} and deleted_at is null`;
    variationId = Number(v!.id);
    const u = await act("products.update", { productId, name: "Phone case (black)" });
    expect(u.v).toMatchObject({ done: true });
    const [row] = await sql`select name, is_active, manage_stock from products where id = ${productId}`;
    expect(row).toMatchObject({ name: "Phone case (black)", is_active: true, manage_stock: true });
    const vars = await sql`select id, sell_price_inc from variations where product_id = ${productId} and deleted_at is null`;
    expect(vars).toHaveLength(1);
    expect(Number(vars[0]!.id)).toBe(variationId);
    expect(Number(vars[0]!.sell_price_inc)).toBe(250);
    const unknown = await act("products.update", { productId, variations: [{ id: 424242, sellPriceInc: 1 }] });
    expect(unknown.isError).toBe(true);
    expect(unknown.v).toMatch(/no variation with id 424242/);
  });

  it("a bill made by an assistant is always an invoice, never a POS sale", async () => {
    const r = await act("sales.create", { subType: "pos", stationId: 1, status: "final", contactId, locationId: locId, lines: [{ variationId, quantity: 2, unitPrice: 250 }], payments: [{ paymentMethodId: cashId, amount: 500 }] });
    expect(r.isError).toBe(false);
    expect(r.v).toMatchObject({ done: true, status: "final", ref: expect.stringMatching(/^sale:\d+$/) });
    expect(r.v.docNo).toMatch(/^INV-/);
    const [d] = await sql`select sub_type, status, payment_status, contact_id::int from documents where id = ${r.v.id}`;
    expect(d).toMatchObject({ sub_type: "invoice", status: "final", payment_status: "paid", contact_id: contactId });
    // validation errors come back as fields to fix
    const bad = await act("sales.create", { status: "final", locationId: locId, lines: [] });
    expect(bad.isError).toBe(true);
    expect(bad.v).toMatch(/lines/);
  });

  it("buys stock in, bills on credit, takes the money against what is owed, corrects stock", async () => {
    const stock = async () => Number((await sql`select coalesce(sum(qty_on_hand), 0)::text q from stock_levels where variation_id = ${variationId} and location_id = ${locId}`)[0]!.q);
    const before = await stock();
    const sup = await act("contacts.create", { kind: "supplier", entityType: "business", businessName: "Case Traders", mobile: "9000012345", billing: {}, shipping: { sameAsBilling: true } });
    const buy = await act("purchases.create", { contactId: sup.v.id, locationId: locId, docDate: "2026-11-02", receiveNow: true, lines: [{ variationId, quantity: 10, unitPrice: 100 }] });
    expect(buy.v).toMatchObject({ done: true, received: true });
    expect(await stock()).toBe(before + 10);

    const bill = await act("sales.create", { status: "final", contactId, locationId: locId, lines: [{ variationId, quantity: 1, unitPrice: 250 }] });
    expect(bill.v).toMatchObject({ done: true });
    expect(Number(bill.v.due)).toBe(250);
    const paid = await act("payments.receive", { contactId, amount: 250, paymentMethodId: cashId, paidAt: "2026-11-03" });
    expect(paid.v).toMatchObject({ done: true });
    const [d] = await sql`select payment_status from documents where id = ${bill.v.id}`;
    expect(d!.payment_status).toBe("paid");

    const reason = (await act("options.list", { list: "stock_adjustment_reasons" }, {})).v.items.find((r: { direction: string }) => r.direction === "out");
    const adj = await act("stock.adjust", { locationId: locId, reasonId: reason.id, docDate: "2026-11-03", notes: "Dropped", lines: [{ variationId, direction: "out", quantity: 1 }] });
    expect(adj.v).toMatchObject({ done: true, ref: expect.stringMatching(/^stock_adjustment:/) });
    expect(await stock()).toBe(before + 10 - 1 - 1);
  });

  it("an expense, then a patch of it", async () => {
    const cat = (await act("options.list", { list: "expense_categories" }, {})).v.items[0];
    const e = await act("expenses.create", { expenseCategoryId: cat.id, locationId: locId, docDate: "2026-11-01", amount: 300, paymentMethodId: cashId, notes: "Tea" });
    expect(e.v).toMatchObject({ done: true });
    const u = await act("expenses.update", { id: e.v.id, notes: "Tea and snacks" });
    expect(u.v).toMatchObject({ done: true });
    const [d] = await sql`select notes, grand_total, expense_category_id::int from documents where id = ${e.v.id}`;
    expect(d).toMatchObject({ notes: "Tea and snacks", expense_category_id: cat.id });
    expect(Number(d!.grand_total)).toBe(300);

    // an expense entered just after midnight in the business's zone (still the day before in UTC) keeps its day and
    // its moment when only the notes change
    const early = await act("expenses.create", { expenseCategoryId: cat.id, locationId: locId, docDate: "2026-11-04", amount: 50, paymentMethodId: cashId, notes: "Milk" });
    const [zone] = await sql`select b.time_zone from documents d join businesses b on b.id = d.business_id where d.id = ${early.v.id}`;
    await sql`update documents set doc_date = (timestamp '2026-11-04 00:20:00' at time zone ${zone!.time_zone ?? "Asia/Kolkata"}) where id = ${early.v.id}`;
    const [was] = await sql`select doc_date from documents where id = ${early.v.id}`;
    expect((await act("expenses.update", { id: early.v.id, notes: "Milk and sugar" })).v).toMatchObject({ done: true });
    const [now] = await sql`select doc_date, notes from documents where id = ${early.v.id}`;
    expect(now!.notes).toBe("Milk and sugar");
    expect(new Date(now!.doc_date).toISOString()).toBe(new Date(was!.doc_date).toISOString());

    // the payee and "spent for" stay as they were when only the notes change (paid now, and owed on credit)
    const paidTo = await act("expenses.create", { expenseCategoryId: cat.id, locationId: locId, docDate: "2026-11-02", amount: 120, paymentMethodId: cashId, contactId, notes: "Courier" });
    const owed = await act("expenses.create", { expenseCategoryId: cat.id, locationId: locId, docDate: "2026-11-02", amount: 80, payNow: false, contactId, notes: "Repairs" });
    expect(paidTo.v).toMatchObject({ done: true }); expect(owed.v).toMatchObject({ done: true });
    for (const x of [paidTo, owed]) expect((await act("expenses.update", { id: x.v.id, notes: "Changed" })).v).toMatchObject({ done: true });
    const kept = await sql`select contact_id::int, notes from documents where id in ${sql([paidTo.v.id, owed.v.id])}`;
    expect(kept).toEqual([{ contact_id: contactId, notes: "Changed" }, { contact_id: contactId, notes: "Changed" }]);
  });

  it("a read-only connection and a role without the permission are refused, with the reason", async () => {
    const ro = await act("contacts.create", { kind: "customer", entityType: "individual", firstName: "X", mobile: "9000000001", billing: {}, shipping: { sameAsBilling: true } }, { confirmed: true }, read);
    expect(ro.v).toMatch(/read only/);
    const noPerm = await act("contacts.create", { kind: "customer", entityType: "individual", firstName: "X", mobile: "9000000001", billing: {}, shipping: { sameAsBilling: true } }, { confirmed: true }, clerk);
    expect(noPerm.v).toMatch(/lacks the permission contact\.customer\.create/);
    expect(await sql`select 1 from contacts where first_name = 'X'`).toHaveLength(0);
  });

  it("the same change sent twice at the same moment is made once", async () => {
    // a client's time-out and its retry arrive together: before the claim (ai_write_claims) both passed the repeat check,
    // because the audit row it reads is only written after the reply
    const input = { kind: "supplier", entityType: "business", businessName: "Twin Traders", mobile: "9000054321", billing: {}, shipping: { sameAsBilling: true } };
    const both = await Promise.all([act("contacts.create", input), act("contacts.create", input)]);
    expect(both.filter((r) => !r.isError)).toHaveLength(1);
    expect(both.find((r) => r.isError)!.v).toMatch(/Not run again/);
    expect(await sql`select 1 from contacts where business_name = 'Twin Traders'`).toHaveLength(1);
    // `repeat` still makes a second one on purpose
    expect((await act("contacts.create", input, { confirmed: true, repeat: true })).isError).toBe(false);
    expect(await sql`select 1 from contacts where business_name = 'Twin Traders'`).toHaveLength(2);

    // a change that failed holds no claim: the same call may be sent again once its cause is fixed
    const bad = { expenseCategoryId: 99999999, locationId: locId, docDate: "2026-11-05", amount: 10, paymentMethodId: cashId, notes: "No such category" };
    const first = await act("expenses.create", bad), second = await act("expenses.create", bad);
    expect(first.isError).toBe(true); expect(second.isError).toBe(true);
    expect(JSON.stringify(second.v)).not.toMatch(/Not run again/);
    expect(await sql`select 1 from ai_write_claims c join ai_connections a on a.id = c.connection_id where a.access = 'write' and c.created_at > now() - interval '1 minute'`.then((r) => r.length)).toBeGreaterThan(0);
  });

  it("audits each change with what it made", async () => {
    const rows = await sql`select target, is_error, result, input_hash from ai_tool_calls where tool = 'call_action' and target = 'contacts.create' order by id`;
    const ok = rows.filter((r) => !r.is_error && r.input_hash);
    expect(ok.map((r) => r.result)).toContain(`contact:${contactId}`);
    expect(ok.filter((r) => r.result === `contact:${contactId}`)).toHaveLength(1); // the refused repeat made no second one
    expect(rows.some((r) => r.is_error && !r.input_hash)).toBe(true); // refusals are audited too, without a hash
  });
});
