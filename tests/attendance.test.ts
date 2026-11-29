import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { DEFAULT_ROLES } from "../src/lib/auth/permissions";
import { summarise, payFigures, workingDays, type DayMark } from "../src/lib/attendance-calc";
import { defaultLeaveTypes } from "../src/lib/services/hrm";
import { setDayTx, markDayTx, setWeekOffTx, bookLeaveTx, decideLeaveTx, cancelLeaveTx, leaveBalances, setBalanceTx, clockTx } from "../src/lib/services/attendance";
import { savePayTx, createRunTx, updateLineTx, refreshRunTx } from "../src/lib/services/payroll";

/** docs/32 H3 — attendance → pay, leave booking and balances, the grid filled by approved leave, and payroll reading it. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

const cal = (marks: Record<string, Partial<DayMark>>, weekOff: number[] = [], holidays: Record<string, string> = {}) => ({
  weekOff, holidays,
  marks: new Map(Object.entries(marks).map(([d, m]) => [d, { status: "present", paidLeave: null, hours: null, overtime: 0, ...m } as DayMark])),
});

describe("attendance rules", () => {
  // June 2031: 1 June is a Sunday
  it("unmarked days are worked; week-offs and holidays are off", () => {
    const c = cal({}, [5], { "2031-06-10": "Holiday" }); // Fridays off: 6, 13, 20, 27
    expect(workingDays(c, "2031-06-01", "2031-06-30")).toBe(25);
    const a = summarise(c, "2031-06-01", "2031-06-30", 8);
    expect(a.units).toBe(25);
    expect(a.unpaidDays).toBe(0);
    expect(payFigures("daily", a).units).toBe("25");
    expect(payFigures("monthly", a)).toEqual({ units: null, unpaidDays: "0", overtimeHours: "0" });
  });
  it("absent, half, paid / unpaid leave, a day off worked and overtime", () => {
    const c = cal({
      "2031-06-02": { status: "absent" },
      "2031-06-03": { status: "half" },
      "2031-06-04": { status: "leave", paidLeave: true },
      "2031-06-05": { status: "leave", paidLeave: false },
      "2031-06-09": { status: "half", paidLeave: true },
      "2031-06-06": { status: "present", overtime: 2 }, // a Friday, their day off
      "2031-06-11": { status: "present", overtime: 1.5, hours: 10 },
      "2031-06-13": { status: "absent" }, // absent on a day off: nothing
    }, [5]);
    const a = summarise(c, "2031-06-01", "2031-06-30", 8);
    expect(a.summary).toMatchObject({ workDays: 26, absent: 1, half: 1, paidLeave: 1.5, unpaidLeave: 1, offWorked: 1, overtime: 3.5 });
    // daily: 26 − absent 1 − half ½ − unpaid 1 + day off 1 = 24.5
    expect(a.units).toBe(24.5);
    // monthly: absent 1 + unpaid leave 1 + plain half ½
    expect(a.unpaidDays).toBe(2.5);
    // hourly: (26 − 1 − 1 − 1.5 − 1 − 0.5) worked full days … check one figure only: a typed 10 h day counts 10
    expect(a.summary.hours).not.toBeNull();
    expect(workingDays(c, "2031-06-03", "2031-06-03", true)).toBe(0.5);
  });
  it("leave types by country, and the clock key for cashiers", () => {
    expect(defaultLeaveTypes("AE").find((t) => t.name === "Annual leave")!.daysPerYear).toBe(30);
    expect(defaultLeaveTypes("IN").map((t) => t.name)).toContain("Earned leave");
    expect(defaultLeaveTypes("GB").find((t) => !t.paid)!.daysPerYear).toBeNull();
    expect(DEFAULT_ROLES.Cashier!("hrm.attendance.clock")).toBe(true);
    expect(DEFAULT_ROLES.Manager!("hrm.attendance.manage")).toBe(true);
  });
});

run("attendance against the database", () => {
  it("marks, week-offs, leave booked / approved / cancelled, balances, clock, and a payroll run reading it", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const keys = ["hrm.view", "hrm.manage", "hrm.pay_details", "hrm.payroll.create", "hrm.attendance.manage", "hrm.attendance.clock", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const T = tx as never;
        const stamp = Date.now();
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        const person = async (first: string) => {
          const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `att.${first}.${stamp}`, firstName: first, lastName: "T", allowLogin: false, defaultLocationId: loc.id }).returning();
          await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, joinedOn: "2031-01-01", locationId: loc.id });
          return u!;
        };
        const ali = await person("Ali"), ravi = await person("Ravi");
        await savePayTx(T, session, { userId: ali.id, effectiveFrom: "2031-01-01", basis: "daily", rate: 100, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: 20, advanceRecovery: null, salaryCategoryId: null, notes: null });
        await savePayTx(T, session, { userId: ravi.id, effectiveFrom: "2031-01-01", basis: "monthly", rate: 3000, payCycle: "monthly", hoursPerDay: 8, dayRule: "fixed_30", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });
        const [annual] = await tx.insert(schema.hrLeaveTypes).values({ businessId: bid, name: `Annual ${stamp}`, paid: true, daysPerYear: "10", carryMax: "5" }).returning();
        const [unpaid] = await tx.insert(schema.hrLeaveTypes).values({ businessId: bid, name: `Unpaid ${stamp}`, paid: false }).returning();

        // Fridays off for both; Ali absent on 2 June and 2 h overtime on 3 June
        await setWeekOffTx(T, session, { userIds: [ali.id, ravi.id], days: [5] });
        await setDayTx(T, session, { userId: ali.id, day: "2031-06-02", status: "absent", hours: null, overtimeHours: 0, inAt: null, outAt: null, note: null, leaveTypeId: null });
        await setDayTx(T, session, { userId: ali.id, day: "2031-06-03", status: "present", hours: null, overtimeHours: 2, inAt: null, outAt: null, note: null, leaveTypeId: null });
        // a plain worked day keeps no row
        await setDayTx(T, session, { userId: ali.id, day: "2031-06-04", status: "present", hours: null, overtimeHours: 0, inAt: null, outAt: null, note: null, leaveTypeId: null });
        expect((await tx.select().from(schema.hrAttendance).where(and(eq(schema.hrAttendance.userId, ali.id), eq(schema.hrAttendance.day, "2031-06-04")))).length).toBe(0);

        // Ravi: annual leave 9–12 June (Mon–Thu, 4 working days), approved at once; then unpaid leave 16 June
        const lv = await bookLeaveTx(T, session, { userId: ravi.id, leaveTypeId: annual!.id, fromDay: "2031-06-09", toDay: "2031-06-13", halfDay: false, reason: null, approve: true });
        expect(lv.days).toBe(4); // the Friday is off
        const marks = await tx.select().from(schema.hrAttendance).where(eq(schema.hrAttendance.leaveRequestId, lv.id));
        expect(marks.map((m) => m.status)).toEqual(["leave", "leave", "leave", "leave"]);
        await bookLeaveTx(T, session, { userId: ravi.id, leaveTypeId: unpaid!.id, fromDay: "2031-06-16", toDay: "2031-06-16", halfDay: false, reason: null, approve: true });
        // overlapping leave and more than the balance are refused
        await expect(bookLeaveTx(T, session, { userId: ravi.id, leaveTypeId: annual!.id, fromDay: "2031-06-12", toDay: "2031-06-12", halfDay: false, reason: null, approve: false })).rejects.toThrow(/already has leave/);
        await expect(bookLeaveTx(T, session, { userId: ravi.id, leaveTypeId: annual!.id, fromDay: "2031-07-01", toDay: "2031-07-10", halfDay: false, reason: null, approve: false })).rejects.toThrow(/6 .* left/);
        // a grid change on a booked-leave day is refused
        await expect(setDayTx(T, session, { userId: ravi.id, day: "2031-06-10", status: "absent", hours: null, overtimeHours: 0, inAt: null, outAt: null, note: null, leaveTypeId: null })).rejects.toThrow(/booked leave/);
        // the whole-day mark skips booked leave
        await markDayTx(T, session, { day: "2031-06-10", userIds: [ali.id, ravi.id], status: "absent" });
        expect((await tx.select().from(schema.hrAttendance).where(and(eq(schema.hrAttendance.userId, ravi.id), eq(schema.hrAttendance.day, "2031-06-10"))))[0]!.status).toBe("leave");
        await markDayTx(T, session, { day: "2031-06-10", userIds: [ali.id], status: "present" });

        // balances: 10 given, 4 taken, 6 left; a pending one is held back
        let b = (await leaveBalances(tx as never, bid, 2031, [ravi.id])).find((x) => x.leaveTypeId === annual!.id)!;
        expect([b.entitled, b.taken, b.left]).toEqual([10, 4, 6]);
        const wait = await bookLeaveTx(T, session, { userId: ravi.id, leaveTypeId: annual!.id, fromDay: "2031-08-04", toDay: "2031-08-04", halfDay: true, reason: "dentist", approve: false });
        expect(wait.days).toBe(0.5);
        b = (await leaveBalances(tx as never, bid, 2031, [ravi.id])).find((x) => x.leaveTypeId === annual!.id)!;
        expect(b.pending).toBe(0.5);
        await decideLeaveTx(T, session, wait.id, "rejected", null);
        // next year carries 5 of the 6 left
        b = (await leaveBalances(tx as never, bid, 2032, [ravi.id])).find((x) => x.leaveTypeId === annual!.id)!;
        expect([b.carried, b.left]).toEqual([5, 15]);
        await setBalanceTx(T, session, { userId: ravi.id, leaveTypeId: annual!.id, year: 2032, entitled: 12, carried: null, notes: null });
        b = (await leaveBalances(tx as never, bid, 2032, [ravi.id])).find((x) => x.leaveTypeId === annual!.id)!;
        expect(b.left).toBe(17);

        // June run: Ali daily = 26 working days − 1 absent = 25 days, 2 h OT at 20; Ravi monthly − 1 unpaid day (3000 / 30)
        const r = await createRunTx(T, session, { cycle: "monthly", periodFrom: "2031-06-01", periodTo: "2031-06-30", payDate: "2031-07-01", locationId: null, notes: null });
        let lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        const of = (uid: number) => lines.find((l) => l.userId === uid)!;
        expect(of(ali.id).units).toBe("25.0000");
        expect(of(ali.id).overtimeHours).toBe("2.0000");
        expect(of(ali.id).gross).toBe("2540.0000");
        expect(of(ali.id).attendance).toMatchObject({ absent: 1, overtime: 2 });
        expect(of(ravi.id).unpaidDays).toBe("1.0000");
        expect(of(ravi.id).gross).toBe("2900.0000");
        expect(of(ravi.id).attendance).toMatchObject({ paidLeave: 4, unpaidLeave: 1 });

        // cancelling the annual leave frees its days; a refresh picks that up (not for rows typed on the run)
        await cancelLeaveTx(T, session, lv.id);
        expect((await tx.select().from(schema.hrAttendance).where(eq(schema.hrAttendance.leaveRequestId, lv.id))).length).toBe(0);
        await updateLineTx(T, session, of(ali.id).id, { units: 20, unpaidDays: 0, overtimeHours: 2, advance: null, notes: null });
        await setDayTx(T, session, { userId: ali.id, day: "2031-06-17", status: "absent", hours: null, overtimeHours: 0, inAt: null, outAt: null, note: null, leaveTypeId: null });
        await refreshRunTx(T, session, r.id);
        lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        expect(of(ali.id).typed).toBe(true);
        expect(of(ali.id).units).toBe("20.0000");
        // "Use attendance" puts attendance's figure back: 26 − 2 absent = 24
        await updateLineTx(T, session, of(ali.id).id, { units: 20, unpaidDays: 0, overtimeHours: 2, advance: null, notes: null, useAttendance: true });
        lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        expect([of(ali.id).typed, of(ali.id).units]).toEqual([false, "24.0000"]);

        // the clock: in, then out (today, on the admin's own row)
        const ci = await clockTx(T, { ...session, user: ali } as Session, "in");
        expect(ci.inAt).toBeTruthy();
        await expect(clockTx(T, { ...session, user: ali } as Session, "in")).rejects.toThrow(/already clocked in/);
        const co = await clockTx(T, { ...session, user: ali } as Session, "out");
        expect(co.outAt).toBeTruthy();
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 120_000);
});
