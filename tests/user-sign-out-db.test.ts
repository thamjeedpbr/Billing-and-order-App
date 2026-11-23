import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Settings › Users › Sign out (permission user.sign_out): a sign-in made before `signed_out_at` no longer counts, a new
 * one does; only an Admin signs out an Admin. Also the one-time `ai.connect` grant for the roles a business already has
 * (migration 0050). A fresh database; the Supabase sign-in is faked: who is signed in, and the token's sign-in time.
 */
const login = { id: null as string | null, at: 0 };
const jwt = (sec: number) => `x.${btoa(JSON.stringify({ iat: sec + 3000, amr: [{ method: "password", timestamp: sec }] })).replace(/=+$/, "")}.y`;
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: {
  getUser: async () => ({ data: { user: login.id ? { id: login.id } : null } }),
  getSession: async () => ({ data: { session: login.id ? { access_token: jwt(login.at) } : null } }),
} }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sign users out everywhere", () => {
  const name = `bo_signout_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let U: typeof import("../src/lib/services/users");
  let getSession: typeof import("../src/lib/auth/session").getSession;
  const OWNER = crypto.randomUUID(), MANAGER = crypto.randomUUID(), CASHIER = crypto.randomUUID();
  const ids = { owner: 0, manager: 0, cashier: 0, cashierRole: 0, managerRole: 0, bizId: 0 };
  const now = () => Math.floor(Date.now() / 1000);
  const as = (who: string, at = now()) => { login.id = who; login.at = at; };

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    const db = await (await import("../src/lib/db/client")).getControlDb();
    const s = await import("../src/lib/db/schema");
    await (await import("../src/lib/services/provision")).seedPermissionRegistry(db as never);
    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true }, timeZone: "Asia/Dubai", currencyCode: "AED", currencySymbol: "AED" }).returning();
    ids.bizId = biz!.id;
    const [a] = await db.insert(s.roles).values({ businessId: ids.bizId, name: "Admin", isSystem: true }).returning();
    const [m] = await db.insert(s.roles).values({ businessId: ids.bizId, name: "Manager", isSystem: false }).returning();
    const [c] = await db.insert(s.roles).values({ businessId: ids.bizId, name: "Cashier", isSystem: false }).returning();
    ids.managerRole = m!.id; ids.cashierRole = c!.id;
    await db.insert(s.rolePermissions).values([{ roleId: m!.id, permissionKey: "user.sign_out" }, { roleId: m!.id, permissionKey: "user.view" }]);
    const [o] = await db.insert(s.users).values({ authUserId: OWNER, businessId: ids.bizId, username: "owner", firstName: "Owner" }).returning();
    const [mg] = await db.insert(s.users).values({ authUserId: MANAGER, businessId: ids.bizId, username: "manager", firstName: "Mina" }).returning();
    const [cs] = await db.insert(s.users).values({ authUserId: CASHIER, businessId: ids.bizId, username: "cashier", firstName: "Cash" }).returning();
    ids.owner = o!.id; ids.manager = mg!.id; ids.cashier = cs!.id;
    await db.insert(s.userRoles).values([{ userId: o!.id, roleId: a!.id }, { userId: mg!.id, roleId: m!.id }, { userId: cs!.id, roleId: c!.id }]);
    U = await import("../src/lib/services/users");
    getSession = (await import("../src/lib/auth/session")).getSession;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("gives ai.connect once to the roles a business already has, not the system role", async () => {
    const { MIGRATIONS } = await import("../src/lib/db/migrations.generated");
    const grant = MIGRATIONS.find((m) => m.tag.startsWith("0050_"))!.statements.filter((x) => /INSERT INTO/.test(x));
    expect(grant).toHaveLength(2);
    for (const st of grant) { await sql.unsafe(st); await sql.unsafe(st); } // idempotent
    const rows = await sql<{ role_id: string }[]>`select role_id from role_permissions where permission_key = 'ai.connect'`;
    expect(rows.map((r) => Number(r.role_id)).sort((x, y) => x - y)).toEqual([ids.managerRole, ids.cashierRole].sort((x, y) => x - y));
  });

  it("only someone with user.sign_out may sign a user out", async () => {
    as(CASHIER);
    const r = await U.signOutUser({ id: ids.manager });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("FORBIDDEN");
  });

  it("a sign-in from before the sign-out stops counting; signing in again works", async () => {
    as(CASHIER, now() - 60);
    expect((await getSession())?.user.id).toBe(ids.cashier);
    as(OWNER);
    expect(await U.signOutUser({ id: ids.cashier })).toEqual({ ok: true, data: { ok: true } });
    as(CASHIER, now() - 60);
    expect(await getSession()).toBeNull();
    as(CASHIER, now() + 1);
    expect((await getSession())?.user.id).toBe(ids.cashier);
  });

  it("won't sign out yourself, and only an Admin signs out an Admin", async () => {
    as(OWNER);
    const self = await U.signOutUser({ id: ids.owner });
    expect(!self.ok && self.error.message).toBe("To sign yourself out, use Sign out");
    as(MANAGER);
    const r = await U.signOutUser({ id: ids.owner });
    expect(!r.ok && r.error.message).toBe("Only an Admin can sign out an Admin");
  });

  it("sign out all users: everyone but you, and the Admins stay unless you are one", async () => {
    as(MANAGER, now() - 5);
    const r = await U.signOutAllUsers({});
    expect(r).toEqual({ ok: true, data: { count: 1 } }); // the cashier
    as(OWNER, now() - 5);
    expect((await getSession())?.user.id).toBe(ids.owner);
    as(MANAGER, now() - 5);
    expect((await getSession())?.user.id).toBe(ids.manager);
    as(OWNER);
    expect(await U.signOutAllUsers({})).toEqual({ ok: true, data: { count: 2 } });
    as(MANAGER, now() - 5);
    expect(await getSession()).toBeNull();
  });
});
