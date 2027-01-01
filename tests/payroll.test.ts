import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { DEFAULT_ROLES } from "../src/lib/auth/permissions";
import { savePayTx, saveBenefitTx, useBenefitTx, savePayItemTx, createRunTx, updateLineTx, approveRunTx, payRunTx, cancelRunTx, readPayslip, refreshRunTx, paySalaryDueTx } from "../src/lib/services/payroll";
import { staffAdvanceOpen } from "../src/lib/services/money-post";
import { hrAlerts, defaultBenefitTypes } from "../src/lib/services/hrm";
import { localDay } from "../src/lib/dates";

/**
 * docs/32 H2 — pay, benefits and a payroll run end to end, in one rolled-back transaction: pay rows, an allowance, a
 * deduction, an advance set off up to its cap, the run worked out, edited, approved (salary expenses for each person,
 * Dr salary, Cr staff), paid (their staff ledger), the payslip, and cancelled (the money paid stays as an advance).
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("pay rules", () => {
  it("benefit types by country, and payroll keys stay with Admin and Accountant", () => {
    expect(defaultBenefitTypes("SA").map((b) => b.name)).toContain("Air ticket home");
    expect(defaultBenefitTypes("IN").map((b) => b.name)).not.toContain("Air ticket home");
    expect(DEFAULT_ROLES.Manager!("hrm.payroll.approve")).toBe(false);
    expect(DEFAULT_ROLES.Manager!("hrm.view")).toBe(true);
    expect(DEFAULT_ROLES.Accountant!("hrm.payroll.pay")).toBe(true);
  });
});

run("payroll against the database", () => {
  it("pay, allowance, advance, run, approve, pay, payslip, cancel; tickets and insurance", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        // deduction rules (docs/32 §7.6) are tested in deductions.test.ts — off here
        await tx.update(schema.hrDeductionRules).set({ active: false }).where(eq(schema.hrDeductionRules.businessId, bid));
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const keys = ["hrm.view", "hrm.manage", "hrm.pay_details", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay", "expense.create", "expense.pay", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const T = tx as never;
        const stamp = Date.now();
        // a month no earlier test business data touches
        const from = "2031-03-01", to = "2031-03-31";

        const person = async (first: string, joinedOn: string | null) => {
          const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `pay.${first}.${stamp}`, firstName: first, lastName: "T", allowLogin: false, defaultLocationId: loc.id }).returning();
          await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, joinedOn, locationId: loc.id });
          return u!;
        };
        // other people on this database with pay set are not part of the test (rolled back)
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        const ravi = await person("Ravi", "2031-03-17"); // joined half way: 15 of 31 days
        const ali = await person("Ali", null);

        // Ravi: monthly 3100, housing 620 a month, mess 100 off, advance set off at most 300 a run
        await savePayTx(T, session, { userId: ravi.id, effectiveFrom: "2031-01-01", basis: "monthly", rate: 3100, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: 300, salaryCategoryId: null, notes: null });
        const [housing] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `Housing ${stamp}`, kind: "allowance" }).returning();
        await saveBenefitTx(T, session, null, { userId: ravi.id, benefitTypeId: housing!.id, amount: 620, provider: null, policyNo: null, coverAmount: null, startsOn: null, endsOn: null, nextDueOn: null, active: true, notes: null });
        await savePayItemTx(T, session, null, { userId: ravi.id, kind: "deduction", name: "Mess", amount: 100, startsOn: null, endsOn: null, active: true });
        // he took 500 in advance (money paid out on his staff ledger)
        await tx.insert(schema.payments).values({ businessId: bid, locationId: loc.id, ledgerKey: `staff:${ravi.id}`, direction: "out", paymentMethodId: cash!.id, amount: "500", paidAt: new Date("2031-03-10T10:00:00Z"), createdBy: admin.id });
        // Ali: 100 a day, paid monthly
        await savePayTx(T, session, { userId: ali.id, effectiveFrom: "2031-01-01", basis: "daily", rate: 100, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });

        // the run: only these two are due this far ahead (everyone else has no pay row)
        const r = await createRunTx(T, session, { cycle: "monthly", periodFrom: from, periodTo: to, payDate: "2031-04-01", locationId: null, notes: null });
        expect(r.runNo).toMatch(/^PR-/);
        let lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        const lineOf = (uid: number) => lines.find((l) => l.userId === uid)!;
        expect(lines.map((l) => l.userId).sort()).toEqual([ravi.id, ali.id].sort());
        // Ravi: 3100 × 15/31 = 1500 + housing 620 × 15/31 = 300 → 1800; mess 100; advance 300 (cap) → net 1400
        expect(lineOf(ravi.id).gross).toBe("1800.0000");
        expect(lineOf(ravi.id).deductions).toBe("100.0000");
        expect(lineOf(ravi.id).advanceRecovery).toBe("300.0000");
        expect(lineOf(ravi.id).net).toBe("1400.0000");
        // Ali worked 24 days, 4 hours overtime (100/8 × 1.5 = 18.75 an hour)
        expect(lineOf(ali.id).units).toBe("31.0000");
        await updateLineTx(T, session, lineOf(ali.id).id, { units: 24, unpaidDays: 0, overtimeHours: 4, advance: null, notes: "came late" });
        // a refresh keeps typed days
        await refreshRunTx(T, session, r.id);
        lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        expect(lineOf(ali.id).gross).toBe("2475.0000");
        // the same period can't be run twice
        await expect(createRunTx(T, session, { cycle: "monthly", periodFrom: from, periodTo: to, payDate: "2031-04-01", locationId: null, notes: null })).rejects.toThrow(/Nobody is due/);

        // approve: one salary expense per person, "for" them, the advance set off
        const a = await approveRunTx(T, session, r.id);
        expect(a.posted).toBe(2);
        expect(a.total).toBe("4175.00"); // 1700 + 2475
        lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        const docs = await tx.select().from(schema.documents).where(inArray(schema.documents.id, lines.map((l) => l.expenseDocumentId!)));
        const docOf = (uid: number) => docs.find((d) => d.expenseForUserId === uid)!;
        expect(docOf(ravi.id).grandTotal).toBe("1700.0000");
        expect(docOf(ravi.id).paidTotal).toBe("300.0000");
        expect((docOf(ravi.id).meta as { salaryMonth: string }).salaryMonth).toBe("2031-03");
        expect(new Decimal((await staffAdvanceOpen(T, bid, ravi.id))).toFixed(2)).toBe("200.00");
        await expect(updateLineTx(T, session, lineOf(ali.id).id, { units: 20, unpaidDays: 0, overtimeHours: 0, advance: null, notes: null })).rejects.toThrow(/already approved/);

        // books locked past the pay day: the payout is refused (review H5), nothing written
        await tx.execute(sql`update businesses set books_locked_until = '2031-04-30' where id = ${bid}`);
        await expect(tx.transaction((x) => payRunTx(x as never, session, { runId: r.id, lineIds: null, paymentMethodId: cash!.id, accountId: null, paidOn: "2031-04-01", referenceNo: null }))).rejects.toThrow(/locked|closed/i);
        await tx.execute(sql`update businesses set books_locked_until = null where id = ${bid}`);

        // pay all in cash: each salary settled on their staff ledger
        const p = await payRunTx(T, session, { runId: r.id, lineIds: null, paymentMethodId: cash!.id, accountId: null, paidOn: "2031-04-01", referenceNo: null });
        expect(p).toEqual({ paid: 2, total: "3875.00" });
        const [runRow] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, r.id));
        expect(runRow!.status).toBe("paid");
        const slip = await readPayslip(T, bid, lineOf(ravi.id).id);
        expect(slip?.paidOut).toBe("1400.00");
        expect(slip?.balance).toBe("0.00");
        expect(slip?.line.breakdown.map((x) => x.type)).toEqual(["basic", "allowance", "deduction", "advance"]);

        // cancel: the salaries go, the money paid stays on their ledgers as an advance; the month can be run again
        await cancelRunTx(T, session, r.id);
        const after = await tx.select({ status: schema.documents.status }).from(schema.documents).where(inArray(schema.documents.id, docs.map((d) => d.id)));
        expect(after.every((d) => d.status === "cancelled")).toBe(true);
        expect((await staffAdvanceOpen(T, bid, ravi.id)).toFixed(2)).toBe("1900.00"); // 500 advance + 1400 paid
        const again = await createRunTx(T, session, { cycle: "monthly", periodFrom: from, periodTo: to, payDate: "2031-04-01", locationId: null, notes: null });
        expect(again.people).toBe(2);

        // a ticket every 24 months: due 24 months after joining; giving it moves it on and posts the cost for him
        const [ticket] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `Ticket ${stamp}`, kind: "entitlement", everyMonths: 24 }).returning();
        const tb = await saveBenefitTx(T, session, null, { userId: ravi.id, benefitTypeId: ticket!.id, amount: 1500, provider: null, policyNo: null, coverAmount: null, startsOn: null, endsOn: null, nextDueOn: null, active: true, notes: null });
        const [tRow] = await tx.select().from(schema.staffBenefits).where(eq(schema.staffBenefits.id, tb.id));
        expect(tRow!.nextDueOn).toBe("2033-03-17");
        const used = await useBenefitTx(T, session, { staffBenefitId: tb.id, usedOn: "2033-03-01", amount: 1450, notes: null, pay: { paymentMethodId: cash!.id, accountId: null, locationId: null }, renew: null });
        expect(used.nextDueOn).toBe("2035-03-01");
        const [tExp] = await tx.select().from(schema.documents).where(eq(schema.documents.id, used.expenseDocumentId!));
        expect(tExp!.expenseForUserId).toBe(ravi.id);
        expect(tExp!.paymentStatus).toBe("paid");

        // insurance ending soon shows with the other alerts
        const today = localDay(new Date(), business.timeZone);
        const soon = new Date(`${today}T00:00:00Z`); soon.setUTCDate(soon.getUTCDate() + 10);
        const [ins] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `Insurance ${stamp}`, kind: "cover", remindDays: 30 }).returning();
        await saveBenefitTx(T, session, null, { userId: ravi.id, benefitTypeId: ins!.id, amount: 900, provider: "Bupa", policyNo: "P-77", coverAmount: 50000, startsOn: null, endsOn: soon.toISOString().slice(0, 10), nextDueOn: null, active: true, notes: null });
        const al = await hrAlerts(tx, bid, today, { userId: ravi.id });
        const cover = al.find((x) => x.kind === "cover");
        expect(cover?.daysLeft).toBe(10);
        expect(cover?.detail).toBe("Bupa · P-77");
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 120_000);

  it("Salary due from Expenses: a one-person run, paid at once, and no run pays those days again", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        // deduction rules (docs/32 §7.6) are tested in deductions.test.ts — off here
        await tx.update(schema.hrDeductionRules).set({ active: false }).where(eq(schema.hrDeductionRules.businessId, bid));
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const keys = ["hrm.view", "hrm.pay_details", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay", "expense.create", "expense.pay", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const T = tx as never;
        const [sam] = await tx.insert(schema.users).values({ businessId: bid, username: `pay.sam.${Date.now()}`, firstName: "Sam", lastName: "T", allowLogin: false, defaultLocationId: loc.id }).returning();
        await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: sam!.id, joinedOn: "2032-01-01", locationId: loc.id });
        await savePayTx(T, session, { userId: sam!.id, effectiveFrom: "2032-01-01", basis: "daily", rate: 100, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });

        // 1–10 June, 9 days worked, paid in cash
        const p = await paySalaryDueTx(T, session, { userId: sam!.id, periodFrom: "2032-06-01", periodTo: "2032-06-10", units: 9, advance: null, paymentMethodId: cash!.id, accountId: null, paidOn: "2032-06-10", locationId: null, referenceNo: null });
        expect(p.paid).toBe("900.00");
        const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, p.documentId!));
        expect(doc!.expenseForUserId).toBe(sam!.id);
        expect(doc!.paidTotal).toBe("900.0000");
        const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, p.runId));
        expect(run!.status).toBe("paid");

        // the same days again are refused, by Salary due and by a monthly run
        await expect(paySalaryDueTx(T, session, { userId: sam!.id, periodFrom: "2032-06-05", periodTo: "2032-06-12", units: null, advance: null, paymentMethodId: cash!.id, accountId: null, paidOn: "2032-06-12", locationId: null, referenceNo: null }))
          .rejects.toThrow(/already in payroll run/);
        const june = await createRunTx(T, session, { cycle: "monthly", periodFrom: "2032-06-01", periodTo: "2032-06-30", payDate: "2032-07-01", locationId: null, notes: null }).catch((e: Error) => e);
        if (!(june instanceof Error)) {
          const ls = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, june.id));
          expect(ls.some((l) => l.userId === sam!.id)).toBe(false);
        } else expect(june.message).toMatch(/Nobody is due/);
        // the rest of June is still payable
        const rest = await paySalaryDueTx(T, session, { userId: sam!.id, periodFrom: "2032-06-11", periodTo: "2032-06-20", units: null, advance: null, paymentMethodId: cash!.id, accountId: null, paidOn: "2032-06-20", locationId: null, referenceNo: null });
        expect(rest.paid).toBe("1000.00");
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 120_000);
});
