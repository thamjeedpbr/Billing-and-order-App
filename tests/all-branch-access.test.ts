import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as schema from "../src/lib/db/schema";
import { MIGRATIONS } from "../src/lib/db/migrations.generated";
import { ALL_BRANCH_KEYS, DEFAULT_ROLES, PERMISSIONS } from "../src/lib/auth/permissions";

/** Every branch at once is the Admin's only (modules/permissions-roles.md §Branch access): default roles, migration 0114, the session, the lane report. */
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, getAll: () => [], set() {}, delete() {} }) }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx, getControlDb: async () => h.tx }));
import { getSession, withPrincipal } from "../src/lib/auth/session";
import { allLocations, seesAllBranches } from "../src/lib/auth/locations";
import { laneReport, visibleReportLanes } from "../src/lib/services/lane-report";
import { canSee } from "../src/lib/reports/run";
import { getReport } from "../src/lib/reports/registry";

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
type Tx = Parameters<Parameters<ReturnType<typeof drizzle<typeof schema>>["transaction"]>[0]>[0];
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  try { await drizzle(client, { schema, casing: "snake_case" }).transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
}
const maker = (tx: Tx) => {
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  return {
    one,
    business: (name: string) => one(sql`insert into businesses (name) values (${name}) returning id`),
    shop: (b: number, name: string) => one(sql`insert into locations (business_id, name) values (${b}, ${name}) returning id`),
    role: async (b: number, name: string, keys: string[], system = false) => {
      const id = await one(sql`insert into roles (business_id, name, is_system) values (${b}, ${name}, ${system}) returning id`);
      for (const k of keys) await tx.execute(sql`insert into role_permissions (role_id, permission_key) values (${id}, ${k})`);
      return id;
    },
    user: async (b: number, role: number, shops: number[] = []) => {
      const auth = crypto.randomUUID();
      const id = await one(sql`insert into users (business_id, first_name, username, auth_user_id, allow_login, is_active) values (${b}, 'T', ${`t-${ulid().toLowerCase()}`}, ${auth}, true, true) returning id`);
      await tx.execute(sql`insert into user_roles (user_id, role_id) values (${id}, ${role})`);
      for (const l of shops) await tx.execute(sql`insert into user_locations (user_id, location_id) values (${id}, ${l})`);
      return { id, auth };
    },
    session: async (auth: string) => (await withPrincipal({ authUserId: auth, via: "mcp", connectionId: 1 }, () => getSession()))!,
  };
};

describe("default roles", () => {
  it("only Admin gets every branch", () => {
    for (const k of ALL_BRANCH_KEYS) {
      expect(PERMISSIONS.some((p) => p.key === k), k).toBe(true);
      expect(Object.entries(DEFAULT_ROLES).filter(([, pick]) => pick(k)).map(([n]) => n), k).toEqual(["Admin"]);
    }
    expect(DEFAULT_ROLES.Accountant!("report.profit_loss")).toBe(true); // the reports themselves stay
  });
});

run("all-branch access against the database", () => {
  const statements = MIGRATIONS.find((m) => m.tag === "0114_all_branches_admin_only")!.statements;

  it("migration: ready-made roles lose it, own roles and user overrides stay, a one-shop business keeps working", { timeout: 60_000 }, async () => {
    await inRollback(async (tx) => {
      const m = maker(tx);
      const solo = await m.business("T-Solo"), chain = await m.business("T-Chain");
      const only = await m.shop(solo, "Only"), a = await m.shop(chain, "A"); await m.shop(chain, "B");
      const old = [...ALL_BRANCH_KEYS, "report.sales"];
      const soloMgr = await m.user(solo, await m.role(solo, "Manager", old)), soloCashier = await m.user(solo, await m.role(solo, "Cashier", ["pos.access"]));
      const chainRole = await m.role(chain, "Manager", old), acc = await m.role(chain, "Accountant", ["report.view_all_locations", "report.sales"]), own = await m.role(chain, "Head office", old);
      const none = await m.user(chain, chainRole), ticked = await m.user(chain, chainRole, [a]), kept = await m.user(chain, chainRole);
      await tx.execute(sql`insert into user_permission_overrides (user_id, permission_key, effect) values (${kept.id}, 'location.access_all', 'allow')`);
      const keys = async (r: number) => (await tx.execute<{ k: string }>(sql`select permission_key as k from role_permissions where role_id = ${r} order by 1`)).map((x) => x.k);
      const shops = async (u: number) => (await tx.execute<{ l: string }>(sql`select location_id as l from user_locations where user_id = ${u}`)).map((x) => Number(x.l));
      for (let i = 0; i < 2; i++) { // running it again changes nothing
        for (const s of statements) await tx.execute(sql.raw(s));
        expect(await keys(chainRole)).toEqual(["report.sales"]); expect(await keys(acc)).toEqual(["report.sales"]);
        expect(await keys(own)).toEqual([...old].sort());
        expect(await shops(soloMgr.id)).toEqual([only]);
        expect(await shops(soloCashier.id)).toEqual([]); // had nothing before either
        expect(await shops(none.id)).toEqual([]); expect(await shops(ticked.id)).toEqual([a]);
      }
      const [uid] = await tx.execute<{ same: boolean }>(sql`select ul.uid = md5(u.uid::text || l.uid::text)::uuid as same from user_locations ul join users u on u.id = ul.user_id join locations l on l.id = ul.location_id where ul.user_id = ${soloMgr.id}`);
      expect(uid!.same).toBe(true); // a shop PC and the website make the same row
      expect(allLocations(await m.session(kept.auth))).toBe(true);
      expect(allLocations(await m.session(ticked.auth))).toBe(false);
    });
  });

  it("session: every branch ticked = every branch, until a new one is added; the activity log needs all", { timeout: 60_000 }, async () => {
    await inRollback(async (tx) => {
      const m = maker(tx);
      const b = await m.business("T-Chain"), x = await m.shop(b, "A"), y = await m.shop(b, "B");
      const role = await m.role(b, "Accountant", ["report.activity_log", "report.sales"]);
      const both = await m.session((await m.user(b, role, [x, y])).auth), one = await m.session((await m.user(b, role, [x])).auth), none = await m.session((await m.user(b, role)).auth);
      expect([both, one, none].map((s) => s.everyLocation)).toEqual([true, false, false]);
      expect([both, one, none].map(seesAllBranches)).toEqual([true, false, false]);
      const log = getReport("activity-log")!;
      expect([both, one, none].map((s) => canSee(s, log))).toEqual([true, false, false]);
      expect(canSee(one, getReport("sales")!)).toBe(true);
      await m.shop(b, "C");
      const auth = (await tx.execute<{ a: string }>(sql`select auth_user_id as a from users where id = ${both.user.id}`))[0]!.a;
      expect((await m.session(auth)).everyLocation).toBe(false);
    });
  });

  it("lane report: only the bills and money of the user's branches", { timeout: 60_000 }, async () => {
    await inRollback(async (tx) => {
      const m = maker(tx);
      const b = await m.business("T-Lanes"), x = await m.shop(b, "A"), y = await m.shop(b, "B");
      await tx.execute(sql`update businesses set enabled_modules = '{"lanes": true, "lane_reports": true}' where id = ${b}`);
      const role = await m.role(b, "Lanes", ["lanes.view", "lanes.reports.all"]);
      const ua = await m.user(b, role, [x]), ub = await m.user(b, role, [x, y]);
      const lane = (name: string, loc: number | null) => m.one(sql`insert into lanes (business_id, name, location_id) values (${b}, ${name}, ${loc}) returning id`);
      const la = await lane("LA", x), lb = await lane("LB", y), free = await lane("LN", null);
      const c = await m.one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${b}, 'customer', 'T', '9000000001') returning id`);
      for (const l of [la, lb, free]) await tx.execute(sql`insert into lane_stops (lane_id, contact_id) values (${l}, ${c})`);
      const cash = await m.one(sql`insert into payment_methods (business_id, code, name) values (${b}, 't-cash', 'T-Cash') returning id`);
      const day = "2001-02-03", at = sql`${`${day} 12:00:00+00`}::timestamptz`;
      for (const [loc, amt] of [[x, 100], [y, 1000]] as const) {
        await tx.execute(sql`insert into documents (public_id, business_id, type, status, doc_date, created_by, location_id, contact_id, grand_total) values (${ulid()}, ${b}, 'sale', 'final', ${at}, ${ub.id}, ${loc}, ${c}, ${amt})`);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${b}, ${loc}, ${c}, 'in', ${cash}, ${amt / 2}, ${at}, ${ub.id})`);
      }
      // saved without a branch: shown to who took it
      await tx.execute(sql`insert into payments (business_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${b}, ${c}, 'in', ${cash}, 7, ${at}, ${ua.id}), (${b}, ${c}, 'in', ${cash}, 9, ${at}, ${ub.id})`);
      const see = async (auth: string) => {
        const s = await m.session(auth), lanes = await visibleReportLanes(s);
        const r = await laneReport(s, { laneIds: [la], from: day, to: day });
        return { lanes: lanes.map((l) => l.name), sold: r.summary.salesTotal, got: r.summary.collected, rows: r.collections.length };
      };
      expect(await see(ua.auth)).toEqual({ lanes: ["LA", "LN"], sold: "100.00", got: "57.00", rows: 2 });
      expect(await see(ub.auth)).toEqual({ lanes: ["LA", "LB", "LN"], sold: "1100.00", got: "566.00", rows: 4 });
      // a rep keeps a lane they work on, whatever its branch
      await tx.execute(sql`insert into lane_reps (lane_id, user_id) values (${lb}, ${ua.id})`);
      expect((await see(ua.auth)).lanes).toEqual(["LA", "LB", "LN"]);
    });
  });
});
