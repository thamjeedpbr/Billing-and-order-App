import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { DEFAULT_ROLES } from "../src/lib/auth/permissions";
import { decideLeaveTx } from "../src/lib/services/attendance";
import { askLeaveTx, cancelMyLeaveTx, lastFour } from "../src/lib/services/my-hr";
import { CATALOG, isForbiddenEntry } from "../src/lib/mcp/catalog";

/** docs/32 H4 — My HR: every role has it, staff ask for their own leave and take back only their own waiting request. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("My HR rules", () => {
  it("every role gets hrm.self; bank numbers show only the last four", () => {
    for (const [name, pick] of Object.entries(DEFAULT_ROLES)) expect(pick("hrm.self"), name).toBe(true);
    expect(lastFour("AE07 0331 2345 6789 0123 456")).toBe("…3456");
    expect(lastFour(null)).toBeNull();
  });
  it("the AI tools for HR: reads and attendance / leave / reminder writes only — no payroll or settlement writes", () => {
    const hr = CATALOG.filter((e) => e.module === "hrm");
    expect(hr.map((e) => e.name).sort()).toEqual(["attendance.clock", "attendance.mark_day", "attendance.summary", "leave.ask", "leave.balances", "leave.book", "leave.decide", "leave.requests", "leave.take_back", "my_hr.read", "payroll.runs", "reminders.add", "staff.alerts", "staff.list"]);
    for (const e of hr) expect(isForbiddenEntry(e), e.name).toBe(false);
    expect(hr.filter((e) => e.kind === "write").flatMap((e) => e.permission).sort()).toEqual(["hrm.attendance.clock", "hrm.attendance.manage", "hrm.attendance.manage", "hrm.attendance.manage", "hrm.manage", "hrm.self", "hrm.self"]);
  });
});

run("My HR against the database", () => {
  it("asks for leave as themselves, waiting; takes back only their own waiting request", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const biz = { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } };
        const as = (user: typeof admin, keys: string[]) => ({ user, business: biz, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] }) as unknown as Session;
        const manager = as(admin, ["hrm.view", "hrm.attendance.manage"]);
        const T = tx as never;
        const stamp = Date.now();
        const person = async (first: string, status: "active" | "resigned" = "active") => {
          const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `my.${first}.${stamp}`, firstName: first, lastName: "T", allowLogin: true, defaultLocationId: loc.id }).returning();
          await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, joinedOn: "2031-01-01", locationId: loc.id, status });
          return u!;
        };
        const ali = await person("Ali"), ravi = await person("Ravi"), gone = await person("Gone", "resigned");
        const [annual] = await tx.insert(schema.hrLeaveTypes).values({ businessId: bid, name: `Annual ${stamp}`, paid: true, daysPerYear: "10", carryMax: "0" }).returning();
        const aliS = as(ali, ["hrm.self"]), raviS = as(ravi, ["hrm.self"]);
        const ask = (s: Session, fromDay: string, toDay = fromDay) => askLeaveTx(T, s, { leaveTypeId: annual!.id, fromDay, toDay, halfDay: false, reason: "family" });

        // asked for themselves, always waiting
        const r1 = await ask(aliS, "2031-06-09", "2031-06-10");
        const [row] = await tx.select().from(schema.hrLeaveRequests).where(eq(schema.hrLeaveRequests.id, r1.id));
        expect([row!.userId, row!.status, Number(row!.days)]).toEqual([ali.id, "pending", 2]);
        // more than the balance is refused as for a manager
        await expect(ask(aliS, "2031-07-01", "2031-07-15")).rejects.toThrow(/left/);
        // someone who has left can't ask
        await expect(ask(as(gone, ["hrm.self"]), "2031-06-09")).rejects.toThrow(/after leaving/);

        // Ravi can't take back Ali's request; Ali can
        await expect(cancelMyLeaveTx(T, raviS, r1.id)).rejects.toThrow(/not found/);
        await cancelMyLeaveTx(T, aliS, r1.id);
        expect((await tx.select().from(schema.hrLeaveRequests).where(eq(schema.hrLeaveRequests.id, r1.id)))[0]!.status).toBe("cancelled");
        // once decided, it is the manager's to change
        const r2 = await ask(aliS, "2031-06-16");
        await decideLeaveTx(T, manager, r2.id, "approved", null);
        await expect(cancelMyLeaveTx(T, aliS, r2.id)).rejects.toThrow(/decided already/);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
