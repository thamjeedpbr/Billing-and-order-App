import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { savePayTx, saveBenefitTx, createRunTx, approveRunTx } from "../src/lib/services/payroll";
import { staffAdvanceOpen } from "../src/lib/services/money-post";
import { bookLeaveTx } from "../src/lib/services/attendance";
import { saveEosRuleTx, startSettlementTx, updateSettlementTx, approveSettlementTx, paySettlementTx, cancelSettlementTx, eosOwedIn } from "../src/lib/services/settlement";
import { eosCalc, eosDefaults, leaveOnLeaving } from "../src/lib/eos-calc";

/** docs/32 H4 — a final settlement end to end, rolled back: salary to the last day, leave paid out, end of service, an extra, the advance set off; approve, pay, cancel. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("final settlement against the database", () => {
  it("works out, approves (run + expenses + advance + status), pays and cancels", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const keys = ["hrm.view", "hrm.manage", "hrm.settings", "hrm.pay_details", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay", "hrm.attendance.manage", "expense.create", "expense.pay", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const T = tx as never;
        const stamp = Date.now();
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `fs.suresh.${stamp}`, firstName: "Suresh", lastName: "P", allowLogin: true, defaultLocationId: loc.id }).returning();
        await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, joinedOn: "2024-09-01", locationId: loc.id });
        // basic 3000 + housing 750 (counts for end of service); Saudi rule; annual leave 21 days, paid out on leaving
        await savePayTx(T, session, { userId: u!.id, effectiveFrom: "2024-09-01", basis: "monthly", rate: 3000, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: 0, salaryCategoryId: null, notes: null });
        const [housing] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `Housing ${stamp}`, kind: "allowance", inEos: true }).returning();
        await saveBenefitTx(T, session, null, { userId: u!.id, benefitTypeId: housing!.id, amount: 750, provider: null, policyNo: null, coverAmount: null, startsOn: null, endsOn: null, nextDueOn: null, active: true, notes: null });
        const [annual] = await tx.insert(schema.hrLeaveTypes).values({ businessId: bid, name: `Annual ${stamp}`, paid: true, daysPerYear: "21", carryMax: "0", encash: true }).returning();
        const r0 = eosDefaults("SA");
        await saveEosRuleTx(T, session, { ...r0, inEosTypeIds: [housing!.id], encashTypeIds: [annual!.id] });
        // took leave in March (working days counted); paid up to the end of November; 500 advance
        await bookLeaveTx(T, session, { userId: u!.id, leaveTypeId: annual!.id, fromDay: "2031-03-03", toDay: "2031-03-13", halfDay: false, reason: null, approve: true });
        const nov = await createRunTx(T, session, { cycle: "monthly", periodFrom: "2031-11-01", periodTo: "2031-11-30", payDate: "2031-12-01", locationId: null, notes: null });
        await approveRunTx(T, session, nov.id);
        await tx.insert(schema.payments).values({ businessId: bid, locationId: loc.id, ledgerKey: `staff:${u!.id}`, direction: "out", paymentMethodId: cash!.id, amount: "500", paidAt: new Date("2031-12-05T10:00:00Z"), createdBy: admin.id });

        const st = await startSettlementTx(T, session, { userId: u!.id, lastDay: "2031-12-15", reason: "resigned", notes: null });
        expect(st.no).toMatch(/^FS-/);
        let [row] = await tx.select().from(schema.staffSettlements).where(eq(schema.staffSettlements.id, st.id));
        const line = (k: string) => row!.lines.find((l) => l.key === k);
        expect(row!.wage).toBe("3750.0000");
        expect(line("salary")!.amount).toBe("1814.51"); // 3000 × 15/31 = 1451.61 + 750 × 15/31 = 362.90 (each part rounded)
        const nine = Number((await tx.select().from(schema.hrLeaveRequests).where(eq(schema.hrLeaveRequests.userId, u!.id)))[0]!.days);
        // 21 a year earned by the day to 15 Dec (349 of 365 = 20.08), less what was taken
        const left = leaveOnLeaving({ name: "Annual", entitled: 21, carried: 0, taken: nine }, "2024-09-01", "2031-12-15").left;
        expect(left).toBe(Number((20.08 - nine).toFixed(2)));
        expect(line("leave")!.amount).toBe(new Decimal(3750).div(30).times(left).toFixed(2));
        const eos = eosCalc(r0, 3750, "2024-09-01", "2031-12-15", "resigned");
        expect(line("eos")!.amount).toBe(eos.amount);
        expect(line("advance")!.amount).toBe("500.00");
        // a second settlement for the same person is refused
        await expect(startSettlementTx(T, session, { userId: u!.id, lastDay: "2031-12-20", reason: "resigned", notes: null })).rejects.toThrow(/already have settlement/);

        // an air ticket added; end of service typed over then put back
        await updateSettlementTx(T, session, st.id, { add: { key: "add", name: "Air ticket home", amount: 1400, note: null } });
        await updateSettlementTx(T, session, st.id, { set: { key: "eos", amount: 9000 } });
        [row] = await tx.select().from(schema.staffSettlements).where(eq(schema.staffSettlements.id, st.id));
        expect([line("eos")!.amount, line("eos")!.typed]).toEqual(["9000.00", true]);
        await updateSettlementTx(T, session, st.id, { set: { key: "eos", amount: null } });
        [row] = await tx.select().from(schema.staffSettlements).where(eq(schema.staffSettlements.id, st.id));
        const want = new Decimal(line("salary")!.amount).plus(line("leave")!.amount).plus(eos.amount).plus(1400).minus(500).toFixed(2);
        expect(new Decimal(row!.total).toFixed(2)).toBe(want);

        // approve: salary run + 3 expenses, advance set off, they have left
        const ap = await approveSettlementTx(T, session, st.id);
        [row] = await tx.select().from(schema.staffSettlements).where(eq(schema.staffSettlements.id, st.id));
        expect(row!.status).toBe("approved");
        expect(row!.payrollRunId).toBeTruthy();
        const docs = row!.lines.map((l) => l.documentId).filter(Boolean) as number[];
        expect(docs.length).toBe(4);
        expect(new Decimal(ap.owed).toFixed(2)).toBe(want);
        expect((await staffAdvanceOpen(T, bid, u!.id)).toNumber()).toBe(0);
        const [prof] = await tx.select().from(schema.staffProfiles).where(eq(schema.staffProfiles.userId, u!.id));
        expect([prof!.status, String(prof!.leftOn).slice(0, 10)]).toEqual(["resigned", "2031-12-15"]);
        expect((await tx.select().from(schema.users).where(eq(schema.users.id, u!.id)))[0]!.allowLogin).toBe(false);
        await expect(updateSettlementTx(T, session, st.id, {})).rejects.toThrow(/already approved/);

        // pay the rest in cash
        const paid = await paySettlementTx(T, session, { id: st.id, paymentMethodId: cash!.id, accountId: null, paidOn: "2031-12-16", referenceNo: null });
        expect(paid.paid).toBe(want);
        [row] = await tx.select().from(schema.staffSettlements).where(eq(schema.staffSettlements.id, st.id));
        expect(row!.status).toBe("paid");

        // cancel: every expense cancelled, the run too
        await cancelSettlementTx(T, session, st.id);
        const after = await tx.select({ status: schema.documents.status }).from(schema.documents).where(inArray(schema.documents.id, docs));
        expect(after.every((d) => d.status === "cancelled")).toBe(true);
        expect((await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, row!.payrollRunId!)))[0]!.status).toBe("cancelled");

        // the report lists active staff only (Suresh has left)
        const rep = await eosOwedIn(T, session, "2031-12-31");
        expect(rep.rows.some((r) => r.userId === u!.id)).toBe(false);
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 120_000);
});
