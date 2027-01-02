import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/26 slice 6 — a change as a filled-in form: review_change shows it and saves nothing, the form's Save runs the
 * action once per form, corrections included; bulk prices by rule go through the form only; and the actions added with
 * it (bulk prices, repair steps, production) work end to end.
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

run("AI connector review forms over /mcp", () => {
  const name = `bo_mcpr_${Date.now()}`;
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
    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true, repair: true, manufacturing: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹" }).returning();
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


  type F = { t: string; p: string; label: string; v?: unknown; text?: string; was?: string; req?: boolean; err?: string; rows?: F[][]; o?: Array<{ v: unknown; l: string }> };
  type Form = { review_id: string; tool: string; title: string; button: string; nodes: F[]; problems: string[]; input: Record<string, unknown> };
  const review = async (action: string, input: Record<string, unknown>, t = write) => {
    const j = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "review_change", arguments: { action, input } } }, t);
    if (!j.result) return { isError: true, text: String(j.error?.message), form: undefined as unknown as Form };
    return { isError: !!j.result.isError, text: j.result.content[0].text as string, form: j.result.structuredContent?.form as Form };
  };
  const save = (f: Form, change: Record<string, unknown> = {}) => tool(f.tool, { ...f.input, ...change, confirmed: true, review_id: f.review_id });
  const node = (f: Form, p: string) => f.nodes.find((n) => n.p === p);
  const count = async (q: string) => Number((await sql.unsafe(q))[0]!.n);
  let productId = 0, variationId = 0, customerId = 0;

  it("offers the form with its page, only on a connection that can change something", async () => {
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, write);
    expect(init.result.capabilities).toMatchObject({ tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } });
    const tools = async (t: string) => (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, t)).result.tools as Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
    const uri = (await tools(write)).find((x) => x.name === "review_change")!._meta!.ui!.resourceUri!;
    const page = (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } }, write)).result.contents[0];
    expect(page).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app" });
    expect(page.text).toMatch(/^<!DOCTYPE html>/);
    expect(page.text).not.toMatch(/https?:\/\/(?!\/)[a-z]/i); // loads nothing from anywhere
    expect((await rpc({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "ui://billing/other.html" } }, write)).error).toBeTruthy();
    for (const t of [read, clerk]) {
      const names = (await tools(t)).map((x) => x.name);
      expect(names).not.toContain("review_change");
      expect(names).toContain("how_to");
    }
  });

  it("fills a form, saves nothing by itself, then saves the corrected version once", async () => {
    const before = await count(`select count(*) n from contacts where business_id = ${bizId}`);
    const r = await review("contacts_create", { kind: "customer", entityType: "individual", firstName: "Asha", mobile: "9876543210", billing: {}, shipping: { sameAsBilling: true } });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("NOT saved yet");
    expect(node(r.form, "firstName")).toMatchObject({ v: "Asha" });
    expect(await count(`select count(*) n from contacts where business_id = ${bizId}`)).toBe(before);
    const ok = await save(r.form, { firstName: "Asha K" });
    expect(ok.v, JSON.stringify(ok.v)).toMatchObject({ done: true });
    expect(ok.v.url).toMatch(/^https:\/\/erp\.example\.com\//);
    customerId = Number(String(ok.v.ref).split(":")[1]);
    // the same form again, even corrected again, makes nothing
    const twice = await save(r.form, { firstName: "Asha Kumar" });
    expect(twice.isError).toBe(true);
    expect(twice.v).toContain("already saved");
    expect(await count(`select count(*) n from contacts where business_id = ${bizId}`)).toBe(before + 1);
  });

  it("a form belongs to its action and connection", async () => {
    const r = await review("expenses_create", { amount: 100 });
    const input = { kind: "customer", entityType: "individual", firstName: "Zed", mobile: "9876500000", billing: {}, shipping: { sameAsBilling: true }, confirmed: true };
    expect((await tool("contacts_create", { ...input, review_id: r.form.review_id })).isError).toBe(true);
    expect((await tool("contacts_create", { ...input, review_id: "made-up" })).isError).toBe(true);
    expect(await count(`select count(*) n from contacts where business_id = ${bizId} and first_name = 'Zed'`)).toBe(0);
  });

  it("a failed save can be corrected and saved on the same form", async () => {
    const r = await review("contacts_create", { kind: "customer", entityType: "individual", firstName: "Ravi", mobile: "12", billing: {}, shipping: { sameAsBilling: true } });
    expect((await save(r.form)).v.done).toBeUndefined();
    expect((await save(r.form, { mobile: "9876511111" })).v).toMatchObject({ done: true });
  });

  it("a bill's form names the customer and the item, and saves the bill", async () => {
    const p = await act("products.create", { name: "Phone case", unitId, manageStock: true, isActive: true, variations: [{ sellPriceInc: 100, purchasePriceExc: 60 }] });
    expect(p.v, JSON.stringify(p.v)).toMatchObject({ done: true });
    productId = Number(String(p.v.ref).split(":")[1]);
    variationId = Number((await sql`select id from variations where product_id = ${productId}`)[0]!.id);
    const supplier = await act("contacts.create", { kind: "supplier", entityType: "business", businessName: "Case Traders", mobile: "9876522222", billing: {}, shipping: { sameAsBilling: true } });
    const bought = await act("purchases.create", { contactId: Number(String(supplier.v.ref).split(":")[1]), locationId: locId, docDate: new Date().toISOString().slice(0, 10), receiveNow: true, lines: [{ productId, variationId, quantity: 20, unitPrice: 60 }] });
    expect(bought.v, JSON.stringify(bought.v)).toMatchObject({ done: true });
    const r = await review("sales_create", { status: "final", contactId: customerId, locationId: locId, lines: [{ variationId, quantity: 2, unitPrice: 100 }], payments: [{ paymentMethodId: cashId, amount: 200 }] });
    expect(r.isError, r.text).toBe(false);
    expect(node(r.form, "contactId")!.text).toContain("Asha K");
    expect(JSON.stringify(node(r.form, "lines"))).toContain("Phone case");
    const ok = await save(r.form);
    expect(ok.v, JSON.stringify(ok.v)).toMatchObject({ done: true });
    expect(ok.v.docNo).toBeTruthy();
  });

  it("starts the date as today, and refuses a list too long to show", async () => {
    const r = await review("purchases_create", { locationId: locId, lines: [{ variationId, quantity: 1, unitPrice: 60 }] });
    expect(r.isError, r.text).toBe(false);
    expect(node(r.form, "docDate")!.v).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.form.input.docDate).toBe(node(r.form, "docDate")!.v);
    const long = await review("sales_create", { status: "final", contactId: customerId, locationId: locId, lines: Array.from({ length: 501 }, () => ({ variationId, quantity: 1, unitPrice: 1 })) });
    expect(long.isError).toBe(true);
    expect(long.text).toContain("501 rows");
  });

  it("another business's records are not named on a form", async () => {
    const [b] = await sql`insert into businesses (name, currency_code, currency_symbol) values ('Other', 'INR', '₹') returning id`;
    const [c] = await sql`insert into contacts (business_id, kind, first_name, display_name, code, mobile) values (${b!.id}, 'customer', 'Secretname', 'Secretname', 'X1', '9000000001') returning id`;
    const r = await review("sales_create", { status: "final", contactId: c!.id, locationId: locId, lines: [{ variationId, quantity: 1, unitPrice: 1 }] });
    expect(JSON.stringify(r)).not.toContain("Secretname");
  });

  it("a repair is filled in, corrected and booked in", async () => {
    const wrong = await review("repairs_create", { contactId: customerId, locationId: locId, items: [{ model: "A54 5G" }] });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain('"items"');
    const r = await review("repairs_create", { contactId: customerId, locationId: locId, devices: [{ brand: "Samsung", model: "A54 5G", problems: ["Screen broken"], estimate: 2500 }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.form.title).toMatch(/repair/i);
    expect(JSON.stringify(r.form.nodes)).toContain("A54 5G");
    // a time picked on the form is the shop's clock (Asia/Kolkata), not the server's
    const devices = [{ ...(r.form.input.devices as object[])[0], promisedAt: "2027-01-03T17:30" }];
    const ok = await save(r.form, { devices });
    expect(ok.v, JSON.stringify(ok.v)).toMatchObject({ done: true });
    expect((await sql`select promised_at p from repair_jobs where business_id = ${bizId}`)[0]!.p.toISOString()).toBe("2027-01-03T12:00:00.000Z");
    expect(await count(`select count(*) n from repair_jobs where business_id = ${bizId}`)).toBe(1);
  });

  it("repair jobs are sent to another branch: the form says which move and which stay", async () => {
    const [b] = await sql`insert into locations (business_id, name, code) values (${bizId}, 'Abeokuta', 'ABK') returning id::int`, to = b!.id as number;
    const booked = await act("repairs.create", { contactId: customerId, locationId: locId, devices: ["T1", "T2", "T3"].map((model) => ({ brand: "Nokia", model, problems: ["Mic"] })) });
    const [one, two, three] = booked.v.ids as [number, number, number];
    await sql`update repair_jobs set status = 'cancelled' where id = ${three}`;
    const at = async () => (await sql`select id::int, location_id::int as l from repair_jobs where id in ${sql([one, two, three])} order by id`).map((r) => r.l);
    expect((await act("options.list", { list: "transfer_branches" }, {})).v.items.map((x: { id: number }) => x.id)).toEqual(expect.arrayContaining([locId, to]));

    const r = await review("repairs_transfer", { jobIds: [one, two, three], toLocationId: to, note: "Evening van" });
    expect(r.isError, r.text).toBe(false);
    expect(r.form).toMatchObject({ title: "Transfer to another branch", button: "Transfer", problems: [] });
    type N = { t: string; p: string; label: string; text?: string; v?: unknown; rows?: N[][]; o?: Array<{ l: string }> };
    const nodes = r.form.nodes as unknown as N[], jobs = nodes.find((n) => n.p === "jobIds")!, words = jobs.rows!.map((row) => row.map((c) => c.text));
    expect(words[0]).toEqual([booked.v.jobNos?.[0] ?? expect.any(String), "Nokia T1", "Main shop", "Moves"]);
    expect(words[2]![3]).toMatch(/^Stays: it is closed/);
    expect(nodes.find((n) => n.p === "toLocationId")).toMatchObject({ t: "select", label: "To branch", v: to });
    expect(r.text).toContain("Nokia T2");
    expect(await at()).toEqual([locId, locId, locId]); // showing the form moves nothing

    // the form's own script: a row left out leaves that job out, the rest go back as the plain ids they were
    const page = (await import("../src/lib/mcp/review-widget")).reviewResource().html, part = (a: string, z: string) => page.slice(page.indexOf(a), page.indexOf(z));
    const collect = new Function("nodes", "input", `${part("function dig(", "function money(")}; prep(nodes); nodes.find(function(n){return n.p==="jobIds"}).rows[1].gone = true; var bad = []; var o = out(nodes, input, bad); return { o: o, bad: bad.length };`) as (n: unknown, i: unknown) => { o: Record<string, unknown>; bad: number };
    const sent = collect(JSON.parse(JSON.stringify(r.form.nodes)), r.form.input);
    expect(sent).toEqual({ bad: 0, o: { jobIds: [one, three], toLocationId: to, note: "Evening van" } });

    const ok = await save(r.form, sent.o);
    expect(ok.v).toMatchObject({ done: true, to: "Abeokuta", moved: [{ id: one }], skipped: [{ id: three }], ref: `repair:${one}` });
    expect(ok.v.jobNos).toHaveLength(1);
    expect(await at()).toEqual([to, locId, locId]);

    // unknown jobs are named as a problem; nothing goes without a yes; nor without the permission
    expect((await review("repairs_transfer", { jobIds: [two, 999999], toLocationId: to })).form.problems.join()).toContain("no repair job 999999");
    expect((await act("repairs.transfer", { jobIds: [two], toLocationId: to }, {})).isError).toBe(true);
    expect((await act("repairs.transfer", { jobIds: [two], toLocationId: to }, { confirmed: true }, clerk)).isError).toBe(true);
    expect(await at()).toEqual([to, locId, locId]);
  });

  it("warranty claims: the form starts on today, a claim is kept with its history, and a kept item gets a job", async () => {
    const booked = await act("repairs.create", { contactId: customerId, locationId: locId, devices: [{ brand: "Nokia", model: "W1", problems: ["Mic"] }] });
    const job = booked.v.ids[0] as number, day = (await import("../src/lib/dates")).localDay(new Date(), "Asia/Kolkata");
    const claims = async () => (await sql`select claimed_on::text d, problem, work_done w, new_job_id::int j from repair_warranty_claims where job_id = ${job} order by id`).map((r) => ({ ...r }));
    expect((await act("repairs.claim_warranty", { jobId: job, problem: "Mic again" })).v.error).toMatch(/Only a delivered job/);
    await sql`update repair_jobs set status = 'delivered', delivered_at = now(), warranty_until = ${day}::date + 30 where id = ${job}`;

    const r = await review("repairs_claim_warranty", { jobId: job, problem: "Mic again", workDone: "Cleaned" });
    expect(r.isError, r.text).toBe(false);
    expect(r.form).toMatchObject({ title: "Claim warranty", button: "Save claim", problems: [] });
    expect(node(r.form, "claimedOn")).toMatchObject({ t: "date", label: "Claimed on", v: day });
    expect(node(r.form, "problem")).toMatchObject({ label: "What is wrong now", v: "Mic again", req: true });
    expect(node(r.form, "newJob")).toMatchObject({ t: "bool" });
    expect(await claims()).toEqual([]); // showing the form saves nothing
    expect((await save(r.form)).v).toMatchObject({ done: true, count: 1, newJob: null, ref: `repair:${job}` });

    const kept = await act("repairs.claim_warranty", { jobId: job, problem: "No sound", newJob: true });
    expect(kept.v, JSON.stringify(kept.v)).toMatchObject({ done: true, count: 2, newJob: { jobNo: expect.any(String) }, ref: `repair:${kept.v.newJob.id}` });
    expect(await claims()).toEqual([{ d: day, problem: "Mic again", w: "Cleaned", j: null }, { d: day, problem: "No sound", w: null, j: kept.v.newJob.id }]);
    expect((await tool("fetch", { id: `repair:${job}` })).v.record.claims).toHaveLength(2); // the history an assistant reads first

    // not before the delivery, not without a yes, not without the permission
    expect(JSON.stringify((await act("repairs.claim_warranty", { jobId: job, problem: "Old one", claimedOn: "2020-01-01" })).v)).toMatch(/before the delivery/);
    expect((await act("repairs.claim_warranty", { jobId: job, problem: "Third" }, {})).isError).toBe(true);
    expect((await act("repairs.claim_warranty", { jobId: job, problem: "Third" }, { confirmed: true }, clerk)).isError).toBe(true);
    expect(await claims()).toHaveLength(2);
  });

  it("bulk prices: a rule shows every new price first, and only the form can save it", async () => {
    const rule = { rule: { search: "Phone case", percent: 10 } };
    const straight = await tool("prices_update", { ...rule, confirmed: true });
    expect(straight.isError).toBe(true);
    expect(straight.v).toContain("review_change");
    const r = await review("prices_update", rule);
    expect(r.isError, r.text).toBe(false);
    const row = node(r.form, "changes")!.rows![0]!;
    expect(row.some((c) => c.text?.includes("Phone case"))).toBe(true);
    expect(row.find((c) => c.was != null)).toMatchObject({ was: expect.stringMatching(/^100/), v: expect.stringMatching(/^110/) });
    const now = async () => Number((await sql`select sell_price_inc p from variations where id = ${variationId}`)[0]!.p);
    expect(await now()).toBe(100);
    const ok = await save(r.form);
    expect(ok.v, JSON.stringify(ok.v)).toMatchObject({ done: true });
    expect(await now()).toBe(110);
  });

  it("makes a production batch from a recipe", async () => {
    const blank = await act("products.create", { name: "Case blank", unitId, manageStock: true, isActive: true, variations: [{ sellPriceInc: 20, purchasePriceExc: 10 }] });
    const raw = Number(String(blank.v.ref).split(":")[1]);
    const rawVar = Number((await sql`select id from variations where product_id = ${raw}`)[0]!.id);
    const [rec] = await db.insert(s.recipes).values({ businessId: bizId, name: "Cases" } as never).returning() as Array<{ id: number }>;
    await db.insert(s.recipeOutputs).values({ recipeId: rec!.id, productId, variationId, quantity: "10", costSharePercent: "100", isPrimary: true } as never);
    await db.insert(s.recipeIngredients).values({ recipeId: rec!.id, productId: raw, variationId: rawVar, quantity: "10" } as never);
    const r = await review("productions_create", { recipeId: rec!.id, locationId: locId, batches: 2, status: "draft" });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.stringify(r.form.nodes)).toContain("Cases");
    const ok = await save(r.form);
    expect(ok.v, JSON.stringify(ok.v)).toMatchObject({ done: true });
  });

  it("writes a recipe, changes only its instructions, and reads what it earns", async () => {
    const made = async (name: string, sell: number, buy: number) => Number(String((await act("products.create", { name, unitId, manageStock: true, isActive: true, variations: [{ sellPriceInc: sell, purchasePriceExc: buy }] })).v.ref).split(":")[1]);
    const batter = await made("Batter", 0, 10), dosa = await made("Dosa", 60, 0);
    const v = async (p: number) => Number((await sql`select id from variations where product_id = ${p}`)[0]!.id);
    const r = await review("recipes_create", { name: "Plain dosa", outputs: [{ variationId: await v(dosa), quantity: 2 }], ingredients: [{ variationId: await v(batter), quantity: 3 }], instructions: "Thin, no oil" });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.stringify(r.form.nodes)).toContain("How to prepare");
    const saved = await save(r.form);
    expect(saved.v, JSON.stringify(saved.v)).toMatchObject({ done: true, name: "Plain dosa" });
    const change = await act("recipes.update", { recipeId: saved.v.id, instructions: "Thin, little oil", printInstructions: false });
    expect(change.v, JSON.stringify(change.v)).toMatchObject({ done: true });
    const one = (await tool("recipes_list", { recipe_id: saved.v.id })).v;
    expect(one).toMatchObject({ name: "Plain dosa", instructions: "Thin, little oil", printInstructions: false, outputs: [{ variationId: await v(dosa) }], ingredients: [{ variationId: await v(batter) }] });
    expect((await tool("recipes_list", { product_id: dosa })).v).toMatchObject({ kitchen_slip_instructions: false, rows: [{ name: "Plain dosa" }] });
    const p = (await tool("products_profit", { product_id: dosa })).v;
    expect(p.one_sale[0]).toMatchObject({ cost: "15", from: "recipe" });
    expect(p.recipes[0].batch.cost).toBe("30");
    expect((await act("recipes.create", { name: "x" }, { confirmed: true }, clerk)).isError).toBe(true);
  });

  it("answers how-to questions with the app's steps and what this person may do", async () => {
    const mine = (await tool("how_to", { question: "how do I add a repair job" })).v.guides[0];
    expect(mine).toMatchObject({ title: "Add a repair job", url: expect.stringContaining("/repairs/new"), can_do_it_here: expect.stringContaining("repairs_create") });
    expect(mine.not_allowed).toBeUndefined();
    const theirs = (await tool("how_to", { question: "how to change many prices" }, clerk)).v.guides[0];
    expect(theirs.not_allowed).toContain("role");
    expect(theirs.can_do_it_here).toBeUndefined();
    expect((await tool("how_to", { question: "rent something out" })).v.guides[0].not_allowed).toContain("switched off");
    // editing a rental's bill needs a sales permission, yet belongs to a module that is off here
    expect((await tool("how_to", { question: "edit the bill of a rental" })).v.guides[0]).toMatchObject({ title: "Edit the bill of a rental", not_allowed: expect.stringContaining("switched off") });
    expect((await tool("how_to", { question: "zzz qqq" })).v.topics.length).toBeGreaterThan(10);
  });
});
