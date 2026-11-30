import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { calcPay, type PayRow } from "../src/lib/payroll-calc";
import { applyRules, periodMonths, type RuleIn } from "../src/lib/deduction-calc";
import { nameMatches, resolveBaseParts } from "../src/lib/deduction-presets";
import { savePayTx, saveBenefitTx, createRunTx, approveRunTx, payRunTx, cancelRunTx, readPayslip } from "../src/lib/services/payroll";
import { saveRuleTx, setOptOutTx, governmentDues, payDuesTx, loadPresetsTx, type RuleInput } from "../src/lib/services/deductions";

/**
 * docs/32 §7.6 — deduction rules: the pure maths (PF cap, ESI threshold, slab, GOSI by nationality, CTC, a short
 * period) and, against the database in a rolled-back transaction, a run approved with PF and professional tax: the
 * salary expense, the journal to the payable ledgers, the business share, Government dues, paying them, cancelling.
 */

const row = (rate: number): PayRow => ({ effectiveFrom: "2030-01-01", basis: "monthly", rate: String(rate), payCycle: "monthly", hoursPerDay: "8", dayRule: "calendar", overtimeRate: null, advanceRecovery: null });
const rule = (r: Partial<RuleIn> & Pick<RuleIn, "id" | "name">): RuleIn => ({
  shortName: null, baseParts: ["basic"], method: "percent", employeePct: "0", employerPct: "0", employeeFixed: "0", employerFixed: "0", slabs: [],
  baseMin: null, baseMax: null, rounding: "nearest", conditions: [], startsOn: null, endsOn: null, ...r,
});
// the starter rules migration 0068 puts in deduction_starter_rules (the database test checks they are there)
type Starter = Pick<RuleIn, "name" | "shortName" | "baseParts" | "method" | "employeePct" | "employerPct" | "slabs" | "baseMin" | "baseMax" | "rounding" | "conditions"> & { key: string; country: string };
const GROSS = ["basic", "all_allowances", "overtime", "extras"];
const HOUSING = "named:hous|hra|accommodation|rent";
const STARTERS: Starter[] = [
  { country: "IN", key: "in_pf", name: "Provident Fund", shortName: "PF", baseParts: ["basic", "named:dearness|da"], method: "percent", employeePct: "12", employerPct: "12", slabs: [], baseMin: null, baseMax: "15000", rounding: "nearest", conditions: [] },
  { country: "IN", key: "in_esi", name: "Employees' State Insurance", shortName: "ESI", baseParts: GROSS, method: "percent", employeePct: "0.75", employerPct: "3.25", slabs: [], baseMin: null, baseMax: null, rounding: "up", conditions: [{ field: "gross", op: "lte", value: 21000 }] },
  { country: "IN", key: "in_pt_ka", name: "Professional tax", shortName: "Prof. tax", baseParts: GROSS, method: "slab", employeePct: "0", employerPct: "0", slabs: [{ from: 0, to: 24999.99, amount: 0 }, { from: 25000, to: null, amount: 200 }], baseMin: null, baseMax: null, rounding: "nearest", conditions: [] },
  { country: "SA", key: "sa_gosi_saudi", name: "GOSI — Saudi nationals", shortName: "GOSI", baseParts: ["basic", HOUSING], method: "percent", employeePct: "9.75", employerPct: "11.75", slabs: [], baseMin: "1500", baseMax: "45000", rounding: "none", conditions: [{ field: "nationality", op: "is", value: ["SA"] }] },
  { country: "SA", key: "sa_gosi_other", name: "GOSI — other nationalities", shortName: "GOSI", baseParts: ["basic", HOUSING], method: "percent", employeePct: "0", employerPct: "2", slabs: [], baseMin: "1500", baseMax: "45000", rounding: "none", conditions: [{ field: "nationality", op: "is_not", value: ["SA"] }] },
  { country: "AE", key: "ae_gpssa", name: "GPSSA pension — UAE nationals", shortName: "GPSSA", baseParts: ["basic", HOUSING], method: "percent", employeePct: "11", employerPct: "12.5", slabs: [], baseMin: null, baseMax: null, rounding: "none", conditions: [{ field: "nationality", op: "is", value: ["AE"] }] },
];
const fromStarter = (id: number, key: string, types: Array<{ id: number; name: string }>): RuleIn => {
  const { key: _k, country: _c, ...p } = STARTERS.find((x) => x.key === key)!;
  return rule({ id, ...p, baseParts: resolveBaseParts(p.baseParts, types) });
};
const fromPreset = (id: number, key: string) => fromStarter(id, key, [{ id: 7, name: "Dearness allowance" }, { id: 8, name: "HRA" }]);
const PF = fromPreset(1, "in_pf"), ESI = fromPreset(2, "in_esi"), PT = fromPreset(3, "in_pt_ka");
const nobody = { nationality: null, locationId: null, employmentType: null };

describe("deduction rules — the maths", () => {
  it("India: PF capped at 15,000, ESI only up to 21,000 gross, professional tax by slab", () => {
    // Ravi: basic 18,000 + DA 2,000 + HRA 5,200 = 25,200
    const c = calcPay({ periodFrom: "2031-03-01", periodTo: "2031-03-31", joinedOn: null, leftOn: null, pay: [row(18000)],
      allowances: [{ name: "Dearness allowance", calc: "fixed", amount: "2000", startsOn: null, endsOn: null, typeId: 7 }, { name: "HRA", calc: "fixed", amount: "5200", startsOn: null, endsOn: null, typeId: 8 }],
      items: [{ kind: "deduction", name: "Loan", amount: "1000", startsOn: null, endsOn: null }],
      rules: [PF, ESI, PT], person: nobody })!;
    expect(c.gross).toBe("25200.00");
    expect(c.deductionLines.map((l) => [l.shortName, l.base, l.employee, l.employer])).toEqual([["PF", "15000.00", "1800.00", "1800.00"], ["Prof. tax", "25200.00", "200.00", "0.00"]]);
    expect(c.skipped.find((x) => x.ruleId === 2)?.why).toMatch(/gross 25,200 is over 21,000/);
    expect(c.statutory).toBe("2000.00");
    expect(c.employer).toBe("1800.00");
    expect(c.deductions).toBe("3000.00"); // loan 1,000 + PF 1,800 + PT 200
    expect(c.net).toBe("22200.00");
    expect(c.parts.filter((p) => p.type === "employer").map((p) => p.amount)).toEqual(["1800.00"]);
  });

  it("ESI on a low wage rounds up; a short period shares out the cap", () => {
    const c = calcPay({ periodFrom: "2031-03-01", periodTo: "2031-03-31", joinedOn: null, leftOn: null, pay: [row(15333)], rules: [ESI], person: nobody })!;
    expect(c.deductionLines[0]).toMatchObject({ employee: "115.00", employer: "499.00" }); // 114.9975 ↑, 498.3225 ↑
    expect(periodMonths("2031-03-01", "2031-03-31").toString()).toBe("1");
    expect(periodMonths("2031-01-01", "2031-03-31").toString()).toBe("3");
    // a week: PF on at most 15,000 × 7 / 30.4375
    const w = applyRules({ parts: [{ type: "basic", name: "Basic", amount: "7000" }], gross: "7000", rules: [PF], person: nobody, periodFrom: "2031-03-03", periodTo: "2031-03-09" });
    expect(w.lines[0]!.base).toBe("3449.69");
  });

  it("Saudi GOSI by nationality, with the SAR 1,500 – 45,000 base", () => {
    const types = [{ id: 3, name: "Transport" }, { id: 9, name: "Housing allowance" }];
    const saudi = fromStarter(10, "sa_gosi_saudi", types), other = fromStarter(11, "sa_gosi_other", types);
    expect(saudi.baseParts).toEqual(["basic", "allowance:9"]);
    const parts = [{ type: "basic" as const, name: "Basic", amount: "40000" }, { type: "allowance" as const, name: "Housing", amount: "10000", ref: "allowance:9" }];
    const sa = applyRules({ parts, gross: "50000", rules: [saudi!, other!], person: { ...nobody, nationality: "SA" }, periodFrom: "2031-03-01", periodTo: "2031-03-31" });
    expect(sa.lines.map((l) => [l.base, l.employee, l.employer])).toEqual([["45000.00", "4387.50", "5287.50"]]);
    const eg = applyRules({ parts: [{ type: "basic", name: "Basic", amount: "1000" }], gross: "1000", rules: [saudi!, other!], person: { ...nobody, nationality: "EG" }, periodFrom: "2031-03-01", periodTo: "2031-03-31" });
    expect(eg.lines.map((l) => [l.base, l.employee, l.employer])).toEqual([["1500.00", "0.00", "30.00"]]);
    expect(eg.skipped[0]!.why).toMatch(/only for nationality SA \(they are EG\)/);
    expect(applyRules({ parts, gross: "50000", rules: [saudi!], person: nobody, periodFrom: "2031-03-01", periodTo: "2031-03-31" }).skipped[0]!.why).toMatch(/no nationality/);
  });

  it("a starter rule's allowance by name: short words must stand alone", () => {
    expect(nameMatches("Dearness allowance", "dearness|da")).toBe(true);
    expect(nameMatches("DA", "dearness|da")).toBe(true);
    expect(nameMatches("Daily travel", "dearness|da")).toBe(false);
    expect(nameMatches("House rent allowance", "hous|hra|rent")).toBe(true);
    expect(resolveBaseParts(["basic", "named:dearness|da", "overtime"], [{ id: 4, name: "Food" }])).toEqual(["basic", "overtime"]);
  });

  it("turned off for a person, months, dates; CTC takes the business share out of gross", () => {
    const parts = [{ type: "basic" as const, name: "Basic", amount: "10000" }];
    const base = { parts, gross: "10000", person: nobody, periodFrom: "2031-03-01", periodTo: "2031-03-31" };
    expect(applyRules({ ...base, rules: [PF], optOuts: [1] }).skipped[0]!.why).toBe("turned off for them");
    expect(applyRules({ ...base, rules: [{ ...PF, conditions: [{ field: "months", op: "in", value: [2] }] }] }).skipped[0]!.why).toBe("only in Feb");
    expect(applyRules({ ...base, rules: [{ ...PF, startsOn: "2031-04-01" }] }).skipped[0]!.why).toBe("starts 2031-04-01");
    const c = calcPay({ periodFrom: "2031-03-01", periodTo: "2031-03-31", joinedOn: null, leftOn: null, pay: [row(10000)], rules: [PF], person: nobody, salaryIs: "ctc" })!;
    expect(c.gross).toBe("8800.00"); // 10,000 − 1,200 business PF
    expect(c.statutory).toBe("1200.00");
    expect(c.net).toBe("7600.00");
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("deduction rules against the database", () => {
  it("approve posts PF / PT to payables and the business share; dues, paying them, cancelling", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).limit(1))[0]!;
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const keys = ["hrm.view", "hrm.manage", "hrm.pay_details", "hrm.settings", "hrm.payroll.create", "hrm.payroll.approve", "hrm.payroll.pay", "expense.create", "expense.pay", "payment.create", "location.access_all"];
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        const T = tx as never;
        const stamp = Date.now();
        const from = "2032-05-01", to = "2032-05-31";
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        await tx.update(schema.hrDeductionRules).set({ active: false }).where(eq(schema.hrDeductionRules.businessId, bid));

        const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `ded.${stamp}`, firstName: "Ravi", lastName: "D", allowLogin: false, defaultLocationId: loc.id }).returning();
        await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, locationId: loc.id });
        const [u2] = await tx.insert(schema.users).values({ businessId: bid, username: `ded2.${stamp}`, firstName: "Off", lastName: "D", allowLogin: false, defaultLocationId: loc.id }).returning();
        await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u2!.id, locationId: loc.id });
        await savePayTx(T, session, { userId: u!.id, effectiveFrom: "2032-01-01", basis: "monthly", rate: 18000, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });
        await savePayTx(T, session, { userId: u2!.id, effectiveFrom: "2032-01-01", basis: "monthly", rate: 18000, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });
        const [hra] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `HRA ${stamp}`, kind: "allowance" }).returning();
        await saveBenefitTx(T, session, null, { userId: u!.id, benefitTypeId: hra!.id, amount: 7200, provider: null, policyNo: null, coverAmount: null, startsOn: null, endsOn: null, nextDueOn: null, active: true, notes: null });

        const base: Omit<RuleInput, "name" | "shortName"> = { baseParts: ["basic"], method: "percent", employeePct: 12, employerPct: 12, employeeFixed: 0, employerFixed: 0, slabs: [],
          baseMin: null, baseMax: 15000, rounding: "nearest", conditions: [], startsOn: null, endsOn: null, active: true, payableLedgerId: null, employerCategoryId: null, dueDay: 15 };
        const pf = await saveRuleTx(T, session, null, { ...base, name: `Provident Fund ${stamp}`, shortName: `PF${stamp}` });
        const pt = await saveRuleTx(T, session, null, { ...base, name: `Prof tax ${stamp}`, shortName: `PT${stamp}`, baseParts: ["basic", "all_allowances"], method: "slab", employeePct: 0, employerPct: 0, baseMax: null, slabs: [{ from: 0, to: 24999.99, amount: 0 }, { from: 25000, to: null, amount: 200 }] });
        await expect(saveRuleTx(T, session, null, { ...base, name: `Bad ${stamp}`, shortName: null, method: "slab", employeePct: 0, slabs: [{ from: 0, to: 100, amount: 1 }, { from: 50, to: null, amount: 2 }] })).rejects.toThrow(/overlap/);
        await setOptOutTx(T, session, { userId: u2!.id, ruleId: pf.id, off: true, reason: "over 58" });
        const [pfRule] = await tx.select().from(schema.hrDeductionRules).where(eq(schema.hrDeductionRules.id, pf.id));
        const [ptRule] = await tx.select().from(schema.hrDeductionRules).where(eq(schema.hrDeductionRules.id, pt.id));
        expect(pfRule!.payableLedgerId).toBeTruthy();
        expect(ptRule!.employerCategoryId).toBeNull();

        const r = await createRunTx(T, session, { cycle: "monthly", periodFrom: from, periodTo: to, payDate: "2032-06-01", locationId: null, notes: null });
        const lines = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, r.id));
        const ravi = lines.find((l) => l.userId === u!.id)!, off = lines.find((l) => l.userId === u2!.id)!;
        expect([ravi.gross, ravi.statutory, ravi.employer, ravi.net]).toEqual(["25200.0000", "2000.0000", "1800.0000", "23200.0000"]);
        expect([off.statutory, off.employer]).toEqual(["0.0000", "0.0000"]); // PF off for them; 18,000 is under the PT slab

        const a = await approveRunTx(T, session, r.id);
        expect(a.employer).toBe("1800.00");
        const [exp] = await tx.select().from(schema.documents).where(eq(schema.documents.id, (await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.id, ravi.id)))[0]!.expenseDocumentId!));
        expect(exp!.grandTotal).toBe("25200.0000"); // the cost is gross
        expect(exp!.paidTotal).toBe("2000.0000"); // what the rules took is settled to the payables
        const jid = Number((exp!.meta as { creditJournalId: number }).creditJournalId);
        const jl = await tx.select().from(schema.journalLines).where(eq(schema.journalLines.journalId, jid));
        expect(jl.map((l) => [l.drKey, l.crKey, l.amount])).toEqual([[`staff:${u!.id}`, `ledger:${pfRule!.payableLedgerId}`, "1800.0000"], [`staff:${u!.id}`, `ledger:${ptRule!.payableLedgerId}`, "200.0000"]]);
        const share = await tx.select().from(schema.documents).where(and(eq(schema.documents.businessId, bid), sql`(${schema.documents.meta}->>'payrollRunId')::bigint = ${r.id}`, sql`${schema.documents.meta} ? 'payrollEmployerRuleId'`));
        expect(share.map((d) => [d.grandTotal, d.paidTotal])).toEqual([["1800.0000", "1800.0000"]]);

        // pay the run: only net leaves the till
        const p = await payRunTx(T, session, { runId: r.id, lineIds: [ravi.id], paymentMethodId: cash!.id, accountId: null, paidOn: "2032-06-01", referenceNo: null });
        expect(p.total).toBe("23200.00");
        const slip = await readPayslip(T, bid, ravi.id);
        expect([slip?.paidOut, slip?.balance]).toEqual(["23200.00", "0.00"]);

        // dues: PF 3,600 (1,800 + 1,800) and PT 200 for May, due 15 / 15 June
        let dues = (await governmentDues(T, bid, "2032-06-20")).filter((d) => d.ruleId === pf.id || d.ruleId === pt.id);
        const pfDue = dues.find((d) => d.ruleId === pf.id)!;
        expect([pfDue.month, pfDue.people, pfDue.employee, pfDue.employer, pfDue.total, pfDue.owed, pfDue.dueOn, pfDue.late]).toEqual(["2032-05", 1, "1800.00", "1800.00", "3600.00", "3600.00", "2032-06-15", true]);
        await payDuesTx(T, session, { ruleId: pf.id, month: "2032-05", amount: 3600, date: "2032-06-10", locationId: loc.id, paymentMethodId: cash!.id, accountId: null, referenceNo: "ECR-1" });
        dues = (await governmentDues(T, bid, "2032-06-20")).filter((d) => d.ruleId === pf.id);
        expect([dues[0]!.paid, dues[0]!.owed, dues[0]!.late]).toEqual(["3600.00", "0.00", false]);

        // cancel: salary, journal and business share all go
        await cancelRunTx(T, session, r.id);
        const [j] = await tx.select().from(schema.journals).where(eq(schema.journals.id, jid));
        expect(j!.cancelledAt).not.toBeNull();
        const after = await tx.select({ status: schema.documents.status }).from(schema.documents).where(inArray(schema.documents.id, [exp!.id, ...share.map((d) => d.id)]));
        expect(after.every((d) => d.status === "cancelled")).toBe(true);
        expect((await governmentDues(T, bid, "2032-06-20")).filter((d) => d.ruleId === pf.id)).toEqual([]);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);

  it("the starter rules come from deduction_starter_rules and load into a business", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      const seeded = await db.select().from(schema.deductionStarterRules).where(inArray(schema.deductionStarterRules.key, STARTERS.map((x) => x.key)));
      for (const st of STARTERS) {
        const r = seeded.find((x) => x.key === st.key)!;
        expect(r, st.key).toBeTruthy();
        expect([r.countryCode, r.name, r.baseParts, r.method, Number(r.employeePct), Number(r.employerPct), r.baseMax == null ? null : Number(r.baseMax), r.rounding, r.conditions, r.slabs])
          .toEqual([st.country, st.name, st.baseParts, st.method, Number(st.employeePct), Number(st.employerPct), st.baseMax == null ? null : Number(st.baseMax), st.rounding, st.conditions, st.slabs]);
      }
      expect(seeded.find((x) => x.key === "ae_gpssa")!.onWhenLoaded).toBe(false);

      await db.transaction(async (tx) => {
        const india = (await tx.select().from(schema.countries).where(eq(schema.countries.code, "IN")))[0]!;
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).limit(1))[0]!;
        const session = { user: admin, business: { ...business, countryId: india.id }, permissions: new Set(["hrm.settings"]), denied: new Set<string>(), locationIds: [] } as unknown as Session;
        await tx.update(schema.hrDeductionRules).set({ deletedAt: new Date() }).where(eq(schema.hrDeductionRules.businessId, bid));
        const [da] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: "DA", kind: "allowance", sortOrder: -1 }).returning();
        const first = await loadPresetsTx(tx as never, session);
        expect(first).toMatchObject({ added: 3, reset: 0, country: "India" });
        const rules = await tx.select().from(schema.hrDeductionRules).where(and(eq(schema.hrDeductionRules.businessId, bid), sql`deleted_at is null`));
        const pf = rules.find((r) => r.preset === "in_pf")!;
        expect(pf.baseParts).toEqual(["basic", `allowance:${da!.id}`]);
        expect(pf.payableLedgerId).not.toBeNull();
        expect(rules.find((r) => r.preset === "in_pt_ka")!.employerCategoryId).toBeNull();
        // the business changes PF; loading again puts the standard figures back
        await tx.update(schema.hrDeductionRules).set({ employeePct: "10" }).where(eq(schema.hrDeductionRules.id, pf.id));
        expect(await loadPresetsTx(tx as never, session)).toMatchObject({ added: 0, reset: 3 });
        expect(Number((await tx.select().from(schema.hrDeductionRules).where(eq(schema.hrDeductionRules.id, pf.id)))[0]!.employeePct)).toBe(12);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
