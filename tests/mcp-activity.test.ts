import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { CHANGE_ACTIONS, describeCall, refLink } from "../src/lib/mcp/activity";

/**
 * docs/26 slice 4 — what Settings › AI assistants and Super admin › AI assistants show and do: the plain-words activity,
 * 30-day counts, Make read only (down only), Disconnect, Disconnect all and Block (each logged). The pure describer is
 * checked without a database; the rest makes a fresh one.
 */
let signedIn: string | null = null;
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: signedIn ? { id: signedIn } : null } }) } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

describe("activity in plain words", () => {
  const row = (o: Partial<Parameters<typeof describeCall>[0]>) => ({ tool: "call_action", target: null, isError: false, error: null, result: null, ...o });
  it("names changes, looks, waits and refusals", () => {
    expect(describeCall(row({ target: "sales.create", result: "sale:4" }))).toMatchObject({ kind: "change", text: "Made a bill" });
    expect(describeCall(row({ target: "sales.list" }))).toMatchObject({ kind: "look", text: "Listed sales" });
    expect(describeCall(row({ tool: "run_report", target: "report:profit-loss" }), (k) => (k === "profit-loss" ? "Profit & loss" : null))).toMatchObject({ kind: "look", text: "Ran the report Profit & loss" });
    expect(describeCall(row({ tool: "search", target: "customer,product" }))).toMatchObject({ text: "Searched customer, product" });
    expect(describeCall(row({ target: "stock.adjust", isError: true, error: "stock.adjust changes data, so it was NOT run. Show the user…" }))).toMatchObject({ kind: "waiting", text: "Tried: corrected stock", detail: expect.stringMatching(/Not confirmed/) });
    expect(describeCall(row({ target: "sales.create", isError: true, error: "Not run again: exactly this sales.create already succeeded" }))).toMatchObject({ kind: "refused" });
    expect(describeCall(row({ target: "sales.create", isError: true, error: "Your role can't do that (sale.create)." }))).toMatchObject({ kind: "refused", text: "Tried: made a bill", detail: "Your role can't do that (sale.create)." });
  });
  it("links what a change made", () => {
    expect(refLink("sale:40")).toEqual({ type: "sale", id: 40, href: "/sales/40" });
    expect(refLink("used_device:7")?.href).toBe("/used-devices/7");
    expect(refLink("payment:3")?.href).toBeNull(); // no page of its own
    expect(refLink("nonsense")).toBeNull();
  });
  it("knows every write entry", async () => {
    const { WRITES } = await import("../src/lib/mcp/writes");
    expect([...CHANGE_ACTIONS].sort()).toEqual(WRITES.map((w) => w.name).sort());
  }, 30_000); // the import loads most of the services: over 5 s when the whole suite runs
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("AI assistants screens", () => {
  const name = `bo_mcpa_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let svc: typeof import("../src/lib/services/ai-connections");
  let sup: typeof import("../src/lib/services/ai-admin");
  let bizId = 0, ownerId = 0, clerkId = 0, mineId = 0, clerksId = 0, oauthId = 0, saleId = 0;
  const OWNER = crypto.randomUUID(), CLERK = crypto.randomUUID(), ROOT = crypto.randomUUID();

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
    const { eq, and } = await import("drizzle-orm");
    await seedPermissionRegistry(db as never);
    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹" }).returning();
    bizId = biz!.id;
    const [loc] = await db.insert(s.locations).values({ businessId: bizId, name: "Main shop" } as typeof s.locations.$inferInsert).returning();
    await provisionBusiness(db as never, bizId);
    const adminRole = (await db.query.roles.findFirst({ where: and(eq(s.roles.businessId, bizId), eq(s.roles.name, "Admin")) }))!;
    const [clerkRole] = await db.insert(s.roles).values({ businessId: bizId, name: "AI tester", isSystem: false }).returning();
    await db.insert(s.rolePermissions).values([{ roleId: clerkRole!.id, permissionKey: "ai.connect" }]);
    const [owner] = await db.insert(s.users).values({ authUserId: OWNER, businessId: bizId, username: "owner", firstName: "Owner", defaultLocationId: loc!.id }).returning();
    const [cl] = await db.insert(s.users).values({ authUserId: CLERK, businessId: bizId, username: "clerk", firstName: "Clerk" }).returning();
    await db.insert(s.users).values({ authUserId: ROOT, businessId: null, username: "root", firstName: "Root", isSuperAdmin: true });
    ownerId = owner!.id; clerkId = cl!.id;
    await db.insert(s.userRoles).values([{ userId: ownerId, roleId: adminRole.id }, { userId: clerkId, roleId: clerkRole!.id }]);
    await db.insert(s.userLocations).values([{ userId: ownerId, locationId: loc!.id }, { userId: clerkId, locationId: loc!.id }]);

    const conn = async (userId: number, auth: string, o: Partial<typeof s.aiConnections.$inferInsert> = {}) => (await db.insert(s.aiConnections).values({
      businessId: bizId, userId, authUserId: auth, name: "Claude Code", type: "token", access: "write", tokenPrefix: "bo_pat_x", accessTokenHash: crypto.randomUUID(), ...o,
    }).returning())[0]!.id;
    await db.insert(s.oauthClients).values([
      { clientId: "c-claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"], authMethod: "none" },
      { clientId: "c-fake", name: "Claude", redirectUris: ["https://claude-helper.example/cb"], authMethod: "none" },
    ]);
    mineId = await conn(ownerId, OWNER);
    clerksId = await conn(clerkId, CLERK, { name: "Clerk's Claude" });
    oauthId = await conn(ownerId, OWNER, { type: "oauth", name: "Claude", clientId: "c-fake", tokenPrefix: "bo_at_x" });

    const [doc] = await db.insert(s.documents).values({ publicId: crypto.randomUUID(), businessId: bizId, locationId: loc!.id, type: "sale", status: "final", docNo: "INV-26-0142", docDate: new Date(), createdBy: ownerId } as typeof s.documents.$inferInsert).returning();
    saleId = doc!.id;
    const base = { connectionId: mineId, businessId: bizId, userId: ownerId };
    await db.insert(s.aiToolCalls).values([
      { ...base, tool: "search", target: "customer" },
      { ...base, tool: "call_action", target: "sales.create", inputHash: "h1", result: `sale:${saleId}` },
      { ...base, tool: "call_action", target: "stock.adjust", isError: true, error: "stock.adjust changes data, so it was NOT run." },
      { ...base, tool: "run_report", target: "report:profit-loss", isError: true, error: "Your role can't run this report." },
      { ...base, tool: "fetch", target: "sale", createdAt: new Date(Date.now() - 40 * 86_400_000) }, // older than 30 days
    ]);
    svc = await import("../src/lib/services/ai-connections");
    sup = await import("../src/lib/services/ai-admin");
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("counts the last 30 days per assistant and shows where an app signs in from", async () => {
    signedIn = OWNER;
    const { getSession } = await import("../src/lib/auth/session");
    const rows = await svc.listAiConnections((await getSession())!, true);
    const mine = rows.find((r) => r.id === mineId)!;
    expect(mine).toMatchObject({ calls30: 4, changes30: 1, refused30: 1 }); // the wait is not a refusal; the old fetch is out
    expect(rows.find((r) => r.id === oauthId)).toMatchObject({ clientHost: "claude-helper.example", clientVerified: false });
  });

  it("lists activity in plain words, with a link to the bill, and filters it", async () => {
    signedIn = OWNER;
    const all = await svc.aiConnectionActivity({ id: mineId });
    if (!all.ok) throw new Error(all.error.message);
    expect(all.data.events).toHaveLength(5);
    const bill = all.data.events.find((e) => e.kind === "change")!;
    expect(bill).toMatchObject({ text: "Made a bill", ref: { label: "INV-26-0142", href: `/sales/${saleId}` } });
    expect(all.data.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["waiting", "refused", "look"]));
    const changes = await svc.aiConnectionActivity({ id: mineId, filter: "changes" });
    expect(changes.ok && changes.data.events.map((e) => e.text)).toEqual(["Tried: corrected stock", "Made a bill"]);
    const refused = await svc.aiConnectionActivity({ id: mineId, filter: "refused" });
    expect(refused.ok && refused.data.events).toHaveLength(2);
  });

  it("lets a user see and change only their own, unless they have ai.manage", async () => {
    signedIn = CLERK;
    expect((await svc.aiConnectionActivity({ id: mineId })).ok).toBe(false);
    expect((await svc.makeAiReadOnly({ id: mineId })).ok).toBe(false);
    expect((await svc.makeAiReadOnly({ id: clerksId })).ok).toBe(true);
    const [c] = await db.select().from(s.aiConnections).where((await import("drizzle-orm")).eq(s.aiConnections.id, clerksId));
    expect(c!.access).toBe("read");
    signedIn = OWNER; // Admin has ai.manage: may disconnect the clerk's, with a reason recorded
    expect((await svc.revokeAiConnection({ id: clerksId })).ok).toBe(true);
    const [after] = await db.select().from(s.aiConnections).where((await import("drizzle-orm")).eq(s.aiConnections.id, clerksId));
    expect(after!.revokedReason).toMatch(/admin/);
    expect((await svc.revokeAiConnection({ id: clerksId })).ok).toBe(false); // already
  });

  it("Super admin: overview, Block an unverified app, Disconnect all — each logged", async () => {
    signedIn = OWNER;
    await expect(sup.aiAdminOverview()).rejects.toThrow();
    signedIn = ROOT;
    const o = await sup.aiAdminOverview();
    expect(o.kpis).toMatchObject({ using: 1, moduleOn: 1, live: 2, write: 2, changes: 1, refused: 1, apps: 2, unverified: 1 });
    const fake = o.clients.find((c) => c.spoof)!;
    expect(fake).toMatchObject({ name: "Unverified app (claude-helper.example)", connections: 1 });
    expect((await sup.blockAiClient({ id: fake.id, reason: "x" })).ok).toBe(false); // a reason is required
    const b = await sup.blockAiClient({ id: fake.id, reason: "pretends to be Claude" });
    expect(b.ok && b.data.connections).toBe(1);
    const { findClient } = await import("../src/lib/mcp/oauth");
    expect(await findClient("c-fake")).toBeNull();
    expect(await findClient("c-claude")).not.toBeNull();

    const d = await sup.disconnectAllForBusiness({ businessId: bizId, reason: "owner lost a laptop" });
    expect(d.ok && d.data.count).toBe(1); // the owner's token; the others were closed already
    expect((await sup.disconnectAllForBusiness({ businessId: bizId, reason: "again" })).ok).toBe(false);
    const logs = await sql`select entity, action, changes from audit_logs where entity in ('ai_connection', 'oauth_client') order by id`;
    expect(logs.map((l) => `${l.entity}.${l.action}`)).toEqual(["oauth_client.blocked", "ai_connection.disconnected_all"]);
    const { describeActivity } = await import("../src/lib/services/platform-overview");
    expect(describeActivity(logs[1] as never)).toBe("disconnected all its AI assistants (1) — owner lost a laptop");
    expect((await sup.unblockAiClient({ id: fake.id })).ok).toBe(true);
    expect(await findClient("c-fake")).not.toBeNull();
  });

  it("Super admin: every connection, filtered, with Disconnect (logged)", async () => {
    signedIn = ROOT;
    const all = await sup.aiAdminConnections({});
    expect(all.total).toBe(3);
    const active = await sup.aiAdminConnections({ status: "active" });
    expect(active.rows.map((r) => r.id)).toEqual([]); // all closed by the test before
    const closed = await sup.aiAdminConnections({ status: "disconnected", q: "clerk" });
    expect(closed.rows.map((r) => r.name)).toEqual(["Clerk's Claude"]);
    const mine = (await sup.aiAdminConnections({ type: "token" })).rows.find((r) => r.id === mineId)!;
    expect(mine).toMatchObject({ business: "Corner Mobiles", status: "disconnected", calls30: 4, changes30: 1 });
    expect((await sup.aiAdminActivity(mineId)).map((e) => e.kind)).toEqual(expect.arrayContaining(["change", "waiting", "refused"]));

    const { eq } = await import("drizzle-orm");
    await db.update(s.aiConnections).set({ revokedAt: null }).where(eq(s.aiConnections.id, mineId));
    expect((await sup.superDisconnect({ id: mineId, reason: "asked by the owner" })).ok).toBe(true);
    expect((await sup.superDisconnect({ id: mineId, reason: "asked by the owner" })).ok).toBe(false);
    const [log] = await sql`select changes from audit_logs where entity = 'ai_connection' and action = 'disconnected'`;
    expect(log!.changes).toMatchObject({ reason: "asked by the owner" });
  });

  it("prunes old calls, spent codes and apps that never signed in", async () => {
    const { pruneAi } = await import("../src/lib/mcp/prune");
    await db.insert(s.oauthClients).values({ clientId: "c-old", name: "Someone", redirectUris: ["https://x.example/cb"], authMethod: "none", createdAt: new Date(Date.now() - 10 * 86_400_000) });
    await db.insert(s.aiToolCalls).values({ connectionId: mineId, businessId: bizId, userId: ownerId, tool: "search", createdAt: new Date(Date.now() - 100 * 86_400_000) });
    const r = await pruneAi();
    expect(r).toMatchObject({ calls: 1, clients: 1 }); // the 40-day-old call stays; c-fake (blocked earlier, unblocked) has a connection
    const [{ n }] = await sql`select count(*)::int as n from ai_tool_calls` as unknown as [{ n: number }];
    expect(n).toBe(5);
    expect((await sql`select client_id from oauth_clients order by client_id`).map((c) => c.client_id)).toEqual(["c-claude", "c-fake"]);
  });
});
