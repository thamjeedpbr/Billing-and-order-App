import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/26 — the AI connector end to end through POST /mcp: a personal token, the user it acts as, the gate, audit rows,
 * revocation and the module switch. A fresh database is made and migrated; only the request plumbing is faked (no
 * cookies, a Host header, no Supabase sign-in — the bearer token is the only credential).
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("AI connector over /mcp", () => {
  const name = `bo_mcp_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let POST: (req: Request) => Promise<Response>;
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let token = "", readerToken = "", connId = 0, bizId = 0;
  const OWNER = crypto.randomUUID(), CLERK = crypto.randomUUID();

  const call = async (body: unknown, t: string | null = token) => {
    const res = await POST(new Request("https://erp.example.com/mcp", { method: "POST", headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON-RPC replies of several shapes, checked by the assertions
    return { res, json: (res.status === 202 ? null : await res.json()) as any };
  };
  const tool = async (nameOf: string, args: Record<string, unknown> = {}, t = token) => {
    const { json } = await call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: nameOf, arguments: args } }, t);
    const r = json.result as { content: Array<{ text: string }>; isError?: boolean };
    let parsed: unknown = r.content[0]!.text;
    try { parsed = JSON.parse(r.content[0]!.text); } catch { /* plain text */ }
    return { isError: !!r.isError, value: parsed as Record<string, unknown> & string };
  };

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    const { newToken, sha256Hex, TOKEN_PREFIX, displayPrefix } = await import("../src/lib/mcp/tokens");

    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true, repair: true }, timeZone: "Asia/Dubai", currencyCode: "AED", currencySymbol: "AED" }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    const [adminRole] = await db.insert(s.roles).values({ businessId: bizId, name: "Admin", isSystem: true }).returning();
    const [clerkRole] = await db.insert(s.roles).values({ businessId: bizId, name: "Clerk", isSystem: false }).returning();
    await db.insert(s.permissions).values(["ai.connect", "product.view", "dashboard.view"].map((key) => ({ key, module: key.split(".")[0]!, action: key.split(".").slice(1).join("."), label: key })) as typeof s.permissions.$inferInsert[]).onConflictDoNothing();
    await db.insert(s.rolePermissions).values(["ai.connect", "product.view", "dashboard.view"].map((k) => ({ roleId: clerkRole!.id, permissionKey: k })) as typeof s.rolePermissions.$inferInsert[]);
    const [owner] = await db.insert(s.users).values({ authUserId: OWNER, businessId: bizId, username: "owner", firstName: "Owner" }).returning();
    const [clerk] = await db.insert(s.users).values({ authUserId: CLERK, businessId: bizId, username: "clerk", firstName: "Clerk" }).returning();
    await db.insert(s.userRoles).values([{ userId: owner!.id, roleId: adminRole!.id }, { userId: clerk!.id, roleId: clerkRole!.id }]);
    await db.insert(s.userLocations).values({ userId: clerk!.id, locationId: loc!.id });
    await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Fatima Rahman", mobile: "+971501234567" } as typeof s.contacts.$inferInsert);

    token = newToken(TOKEN_PREFIX.personal);
    const [c] = await db.insert(s.aiConnections).values({ businessId: bizId, userId: owner!.id, authUserId: OWNER, name: "Claude Code", type: "token", access: "read", tokenPrefix: displayPrefix(token), accessTokenHash: await sha256Hex(token) }).returning();
    connId = c!.id;
    readerToken = newToken(TOKEN_PREFIX.personal);
    await db.insert(s.aiConnections).values({ businessId: bizId, userId: clerk!.id, authUserId: CLERK, name: "Clerk's Claude", type: "token", access: "read", tokenPrefix: displayPrefix(readerToken), accessTokenHash: await sha256Hex(readerToken) });
    POST = (await import("../src/app/mcp/route")).POST;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("asks for sign-in without a token, with the discovery header", async () => {
    const { res } = await call({ jsonrpc: "2.0", id: 1, method: "ping" }, null);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer realm=.*resource_metadata="https:\/\/erp\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
    expect((await call({ jsonrpc: "2.0", id: 1, method: "ping" }, "bo_pat_" + "x".repeat(43))).res.status).toBe(401);
  });

  it("initializes with the server instructions and lists the tools this user may use", async () => {
    const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    expect(init.res.status).toBe(200);
    expect(init.json.result.instructions).toMatch(/READ ONLY/);
    expect((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).res.status).toBe(202);
    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_current_user", "search", "fetch", "run_report", "get_help", "sales_list", "contacts_ledger", "options_list"]));
    expect(names).not.toEqual(expect.arrayContaining(["call_action"])); // each action is its own tool
    expect(names.some((n: string) => n === "contacts_create")).toBe(false); // a read-only connection lists no change
    expect(init.json.result.serverInfo.websiteUrl).toBeTruthy();
  });

  it("acts as the token's user, in their business", async () => {
    const me = await tool("get_current_user");
    expect(me.isError).toBe(false);
    expect(me.value.user).toMatchObject({ name: "Owner", roles: ["Admin"] });
    expect(me.value.business).toMatchObject({ name: "Corner Mobiles", currency: "AED", time_zone: "Asia/Dubai" });
    expect(me.value.connection).toMatchObject({ access: "read", can_make_changes: false });
  });

  it("searches, fetches and links a record", async () => {
    const found = await tool("search", { query: "fatima" });
    const hit = (found.value.results as Array<{ id: string; url: string }>).find((r) => r.id.startsWith("customer:"));
    expect(hit?.url).toMatch(/^https:\/\/erp\.example\.com\/contacts\/\d+$/);
    const rec = await tool("fetch", { id: hit!.id });
    expect(rec.isError).toBe(false);
    expect((rec.value.record as { displayName: string }).displayName).toBe("Fatima Rahman");
    expect((await tool("fetch", { id: "customer:999999" })).isError).toBe(true);
    expect((await tool("fetch", { id: "12" })).value).toMatch(/type, colon, number/);
  });

  it("pages a customer's ledger from the latest entries back, with the period's totals", async () => {
    const [c] = await db.select().from(s.contacts).where((await import("drizzle-orm")).eq(s.contacts.displayName, "Fatima Rahman"));
    const [u] = await db.select().from(s.users).limit(1);
    await db.insert(s.documents).values(Array.from({ length: 45 }, (_, i) => ({ publicId: `mcpl${i}`, businessId: bizId, type: "sale", status: "final", docDate: new Date(Date.UTC(2031, 0, 1 + i, 8)), createdBy: u!.id, contactId: c!.id, docNo: `ML-${i}`, grandTotal: String(10 + i) })) as typeof s.documents.$inferInsert[]);
    const p1 = (await tool("contacts_ledger", { contact_id: c!.id })).value as unknown as Record<string, unknown> & { rows: Array<{ ref: string; balance: string }> };
    const per = p1.per_page as number;
    expect([p1.total, p1.rows.length, p1.next_page, p1.closing, p1.debit]).toEqual([45, per, 2, "1440.00", "1440.00"]);
    expect(p1.rows.at(-1)).toMatchObject({ ref: "ML-44", balance: "1440.00" }); // page 1 ends on the latest entry
    expect(p1.contact).toEqual({ id: c!.id, name: "Fatima Rahman", side: "customer" }); // not the whole contact row (no public token)
    const last = Math.ceil(45 / per);
    const pl = (await tool("contacts_ledger", { contact_id: c!.id, page: last })).value as unknown as Record<string, unknown> & { rows: Array<{ ref: string }> };
    expect(pl.rows[0]!.ref).toBe("ML-0");
    expect(pl.next_page).toBeUndefined();
    await db.delete(s.documents).where((await import("drizzle-orm")).eq(s.documents.contactId, c!.id)); // the later tests count sales from none
  });

  it("runs a report with a named period and says the dates", async () => {
    const r = await tool("run_report", { report: "sales", period: "last_month" });
    expect(r.isError).toBe(false);
    expect(r.value.period).toMatch(/^last_month \(\d{4}-\d{2}-01 to \d{4}-\d{2}-\d{2}\)$/);
    expect(r.value.currency).toBe("AED");
    expect(Array.isArray(r.value.rows)).toBe(true);
  });

  it("offers each read action as its own tool, with its schema; refuses unknown ones", async () => {
    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const sales = list.json.result.tools.find((t: { name: string }) => t.name === "sales_list");
    expect(sales.inputSchema.properties).toHaveProperty("from");
    expect(sales.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    const r = await tool("sales_list", { page: 1 });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ page: 1, per_page: 30, total: 0 });
    expect((await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "users_create", arguments: {} } })).json.error).toBeTruthy();
    expect((await tool("sales_list", { from: "yesterday" })).value).toMatch(/from:/);
  });

  it("a role without the permission is told so, and sees only what it may", async () => {
    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, readerToken);
    const report = list.json.result.tools.find((t: { name: string }) => t.name === "run_report");
    expect(report).toBeUndefined(); // the clerk may run no report at all
    const r = await tool("sales_list", {}, readerToken); // not listed for the clerk; called anyway, it says why
    expect(r.isError).toBe(true);
    expect(r.value).toMatch(/lacks the permission sale\.view_own.*Settings › Roles/);
    const p = await tool("products_list", {}, readerToken);
    expect(p.isError).toBe(false);
  });

  it("writes one audit row per tool call and counts calls — no bodies", async () => {
    const rows = await sql<{ tool: string; target: string | null; is_error: boolean }[]>`select tool, target, is_error from ai_tool_calls where connection_id = ${connId} order by id`;
    expect(rows.map((r) => r.tool)).toEqual(expect.arrayContaining(["get_current_user", "search", "fetch", "run_report", "call_action"]));
    expect(rows.some((r) => r.target === "report:sales")).toBe(true);
    const [c] = await sql<{ calls_count: number; last_used_at: Date | null }[]>`select calls_count, last_used_at from ai_connections where id = ${connId}`;
    expect(c!.calls_count).toBe(rows.length);
    expect(c!.last_used_at).not.toBeNull();
    const cols = await sql<{ column_name: string }[]>`select column_name from information_schema.columns where table_name = 'ai_tool_calls'`;
    expect(cols.map((x) => x.column_name)).not.toEqual(expect.arrayContaining(["body"]));
  });

  it("cuts the assistant off when the module is switched off, and for good when disconnected", async () => {
    await sql`update businesses set enabled_modules = '{"ai": false, "repair": true}'::jsonb where id = ${bizId}`;
    const off = await call({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(off.res.status).toBe(403);
    expect(off.json.error.message).toMatch(/switched off/);
    await sql`update businesses set enabled_modules = '{"ai": true, "repair": true}'::jsonb where id = ${bizId}`;
    await sql`update ai_connections set revoked_at = now() where id = ${connId}`;
    const gone = await call({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(gone.res.status).toBe(401);
    expect(gone.res.headers.get("www-authenticate")).toMatch(/invalid_token/);
  });
});
