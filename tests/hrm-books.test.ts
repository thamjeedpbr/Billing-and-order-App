import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import type { ReportFilters } from "../src/lib/reports/types";
import { savePayTx, saveBenefitTx, savePayItemTx, useBenefitTx, createRunTx, approveRunTx, payRunTx, cancelRunTx } from "../src/lib/services/payroll";
import { saveRuleTx, payDuesTx } from "../src/lib/services/deductions";
import { profitLoss as booksPnl, trialBalance } from "../src/lib/services/accounts-reports";
import { ledgerBalances } from "../src/lib/services/gl";
import { PROFIT_REPORTS } from "../src/lib/services/reports/profit";
import { EXPENSE_REPORTS } from "../src/lib/services/reports/expenses";

/**
 * Staff & HR money in the books: a month of HR — salary with an allowance, a mess deduction, PF (12% + 12%), an
 * advance set off, insurance paid for the person — then paying the staff and paying PF to the government. Checks
 * that the Expenses report, the management Profit & loss (Reports), the books Profit & Loss (Accounts), the ledgers
 * and the trial balance all agree. Real services, one transaction, rolled back (harness as production-pnl.test.ts).
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async () => h.session as Session };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const FROM = "2033-03-01", TO = "2033-04-30";
const n = (v: unknown) => Number(v ?? 0);

run("Staff & HR money in expenses, profit & loss and the ledgers", () => {
  it("salary, PF, advance, insurance; paid; PF paid to the government", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).orderBy(schema.users.id).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).orderBy(schema.locations.id).limit(1))[0]!;
        const [cash] = await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"))).limit(1);
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true }, transactionEditDays: 9999 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
        h.session = session;
        const T = tx as never;
        const stamp = Date.now();
        // nothing else in the window: other HR rules off, and the window is empty to begin with
        await tx.update(schema.hrDeductionRules).set({ active: false }).where(eq(schema.hrDeductionRules.businessId, bid));
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        const [cnt] = await tx.execute<{ c: number }>(sql`select count(*)::int as c from documents where business_id = ${bid} and doc_date >= ${FROM}::date and doc_date < ${TO}::date + 1`);
        expect(cnt!.c).toBe(0);

        // Ravi: basic 18,000 + HRA 7,200 = 25,200 gross; mess 100 off; took 500 in advance, 300 set off a month
        const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `books.${stamp}`, firstName: "Ravi", lastName: "B", allowLogin: false, defaultLocationId: loc.id }).returning();
        const R = u!.id;
        await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: R, locationId: loc.id });
        await savePayTx(T, session, { userId: R, effectiveFrom: "2033-01-01", basis: "monthly", rate: 18000, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: 300, salaryCategoryId: null, notes: null });
        const [hra] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `HRA ${stamp}`, kind: "allowance" }).returning();
        await saveBenefitTx(T, session, null, { userId: R, benefitTypeId: hra!.id, amount: 7200, provider: null, policyNo: null, coverAmount: null, startsOn: null, endsOn: null, nextDueOn: null, active: true, notes: null });
        await savePayItemTx(T, session, null, { userId: R, kind: "deduction", name: "Mess", amount: 100, startsOn: null, endsOn: null, active: true });
        await tx.insert(schema.payments).values({ businessId: bid, locationId: loc.id, ledgerKey: `staff:${R}`, direction: "out", paymentMethodId: cash!.id, amount: "500", paidAt: new Date("2033-03-10T06:00:00Z"), createdBy: admin.id });
        // insurance for him, 1,200 paid in cash
        const [ins] = await tx.insert(schema.hrBenefitTypes).values({ businessId: bid, name: `Medical ${stamp}`, kind: "cover" }).returning();
        const cover = await saveBenefitTx(T, session, null, { userId: R, benefitTypeId: ins!.id, amount: 1200, provider: "Star", policyNo: "P-1", coverAmount: 100000, startsOn: "2033-03-01", endsOn: "2034-02-28", nextDueOn: null, active: true, notes: null });
        await useBenefitTx(T, session, { staffBenefitId: cover.id, usedOn: "2033-03-05", amount: 1200, notes: null, pay: { paymentMethodId: cash!.id, accountId: null, locationId: loc.id }, renew: null } as never);

        // PF 12% + 12% on basic, at most 15,000
        const pf = await saveRuleTx(T, session, null, { name: `Provident Fund ${stamp}`, shortName: `PF${stamp % 1000}`, baseParts: ["basic"], method: "percent", employeePct: 12, employerPct: 12,
          employeeFixed: 0, employerFixed: 0, slabs: [], baseMin: null, baseMax: 15000, rounding: "nearest", conditions: [], startsOn: null, endsOn: null, active: true, payableLedgerId: null, employerCategoryId: null, dueDay: 15 });
        const [rule] = await tx.select().from(schema.hrDeductionRules).where(eq(schema.hrDeductionRules.id, pf.id));
        const PFKEY = `ledger:${rule!.payableLedgerId}`, SHAREKEY = `expense:${rule!.employerCategoryId}`;

        const r = await createRunTx(T, session, { cycle: "monthly", periodFrom: "2033-03-01", periodTo: "2033-03-31", payDate: "2033-04-01", locationId: null, notes: null });
        const [line] = await tx.select().from(schema.payrollLines).where(and(eq(schema.payrollLines.runId, r.id), eq(schema.payrollLines.userId, R)));
        expect([line!.gross, line!.statutory, line!.employer, line!.advanceRecovery]).toEqual(["25200.0000", "1800.0000", "1800.0000", "300.0000"]);
        await approveRunTx(T, session, r.id);
        const [approved] = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.id, line!.id));
        expect(approved!.net).toBe("23000.0000"); // 25,200 − mess 100 − PF 1,800 − advance 300
        await payRunTx(T, session, { runId: r.id, lineIds: [line!.id], paymentMethodId: cash!.id, accountId: null, paidOn: "2033-04-01", referenceNo: null });
        await payDuesTx(T, session, { ruleId: pf.id, month: "2033-03", amount: 3600, date: "2033-04-10", locationId: loc.id, paymentMethodId: cash!.id, accountId: null, referenceNo: "ECR-1" });

        // ── Expenses: the salary (cost = gross − his own deduction), the PF business share, the insurance — all paid
        const exps = await tx.select().from(schema.documents).where(and(eq(schema.documents.businessId, bid), eq(schema.documents.type, "expense"), sql`doc_date >= ${FROM}::date and doc_date < ${TO}::date + 1`));
        const salaryDoc = exps.find((d) => (d.meta as Record<string, unknown>)?.payrollLineId === line!.id)!;
        const shareDoc = exps.find((d) => (d.meta as Record<string, unknown>)?.payrollEmployerRuleId === pf.id)!;
        const insDoc = exps.find((d) => (d.meta as Record<string, unknown>)?.staffBenefitId === cover.id)!;
        expect(exps).toHaveLength(3);
        expect([salaryDoc.grandTotal, salaryDoc.paidTotal, salaryDoc.expenseForUserId]).toEqual(["25100.0000", "25100.0000", R]);
        expect([shareDoc.grandTotal, shareDoc.paidTotal]).toEqual(["1800.0000", "1800.0000"]);
        expect([insDoc.grandTotal, insDoc.paidTotal, insDoc.expenseForUserId]).toEqual(["1200.0000", "1200.0000", R]);

        const f: ReportFilters = { from: FROM, to: TO, range: "custom", locationId: null, params: {}, tz: business.timeZone ?? "Asia/Kolkata", sort: "", view: "", q: "" } as ReportFilters;
        const byCat = await EXPENSE_REPORTS.find((x) => x.slug === "expenses-by")!.run!(session, { ...f, params: { groupBy: "category" } });
        const kpi = (res: { kpis?: Array<{ label: string; value: string }> }, label: string) => n(String(res.kpis?.find((k) => k.label === label)?.value).replace(/,/g, ""));
        expect([kpi(byCat, "Total spent"), kpi(byCat, "Paid"), kpi(byCat, "Due")]).toEqual([28100, 28100, 0]);
        const byStaff = await EXPENSE_REPORTS.find((x) => x.slug === "expenses-by")!.run!(session, { ...f, params: { groupBy: "user" } });
        expect(n((byStaff.rows as Array<Record<string, unknown>>).find((x) => String(x.gkey) === String(R))?.amount)).toBe(26300); // salary + insurance for him

        // ── Reports › Profit & loss (management): expenses 28,100, net profit −28,100 (nothing sold in the window)
        const mgmt = await PROFIT_REPORTS.find((x) => x.slug === "profit-loss")!.run!(session, f);
        const item = (label: string) => n((mgmt.rows as Array<{ item: string; amount: string }>).find((x) => x.item === label)?.amount);
        expect(item("Expenses")).toBe(28100);

        // ── Accounts › Profit & Loss (the books): the same 28,100 under expense heads; same net profit
        const books = await booksPnl(session, { from: FROM, to: TO });
        const expLedgers = [...books.trading.debit, ...books.pl.debit].flatMap((x) => x.ledgers ?? []);
        const head = (key: string) => n(expLedgers.find((l) => l.key === key)?.closing);
        expect(head(`expense:${salaryDoc.expenseCategoryId}`)).toBe(25100);
        expect(head(SHAREKEY)).toBe(1800);
        expect(head(`expense:${insDoc.expenseCategoryId}`)).toBe(1200);
        expect(n(books.netProfit)).toBe(-28100);

        // ── the ledgers: Ravi still owes the 200 of his advance not yet set off; PF payable 3,600 in, 3,600 paid → 0;
        // Expenses Payable untouched; cash out 500 + 1,200 + 23,000 + 3,600
        const bals = await ledgerBalances(session, { from: FROM, to: TO });
        const bal = (key: string) => n(bals.find((b) => b.key === key)?.closing);
        expect(bal(`staff:${R}`)).toBe(200);
        expect(bal(PFKEY)).toBe(0);
        const pfMoves = bals.find((b) => b.key === PFKEY)!;
        expect([n(pfMoves.debit), n(pfMoves.credit)]).toEqual([3600, 3600]);
        expect(bal("sys:expenses_payable")).toBe(0);
        const cashOut = bals.filter((b) => !b.key.startsWith("expense:") && !b.key.startsWith("staff:") && b.key !== PFKEY && b.key !== "sys:expenses_payable").reduce((a, b) => a + n(b.debit) - n(b.credit), 0);
        expect(cashOut).toBe(-28300);
        // the trial balance is level
        const tb = await trialBalance(session, { from: FROM, to: TO });
        expect(tb.difference).toBe("0.00");
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });

  it("a run across two locations: each salary and its business share land at the person's location", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const admin = (await tx.select().from(schema.users).where(eq(schema.users.businessId, bid)).orderBy(schema.users.id).limit(1))[0]!;
        const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).orderBy(schema.locations.id).limit(1))[0]!;
        const stamp = Date.now();
        const [loc2] = await tx.insert(schema.locations).values({ businessId: bid, name: `Branch ${stamp}` }).returning();
        const session = { user: admin, business: { ...business, enabledModules: { ...(business.enabledModules as object), hrm: true }, transactionEditDays: 9999 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [loc.id, loc2!.id] } as unknown as Session;
        h.session = session;
        const T = tx as never;
        await tx.update(schema.hrDeductionRules).set({ active: false }).where(eq(schema.hrDeductionRules.businessId, bid));
        await tx.delete(schema.staffPay).where(eq(schema.staffPay.businessId, bid));
        const person = async (first: string, at: number, basic: number) => {
          const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `${first.toLowerCase()}.${stamp}`, firstName: first, lastName: "L", allowLogin: false, defaultLocationId: at }).returning();
          await tx.insert(schema.staffProfiles).values({ businessId: bid, userId: u!.id, locationId: at });
          await savePayTx(T, session, { userId: u!.id, effectiveFrom: "2033-01-01", basis: "monthly", rate: basic, payCycle: "monthly", hoursPerDay: 8, dayRule: "calendar", overtimeRate: null, advanceRecovery: null, salaryCategoryId: null, notes: null });
          return u!.id;
        };
        await person("Asha", loc.id, 10000);   // PF 1,200 + 1,200
        await person("Binu", loc2!.id, 15000); // PF 1,800 + 1,800
        const pf = await saveRuleTx(T, session, null, { name: `PF ${stamp}`, shortName: `P${stamp % 1000}`, baseParts: ["basic"], method: "percent", employeePct: 12, employerPct: 12,
          employeeFixed: 0, employerFixed: 0, slabs: [], baseMin: null, baseMax: 15000, rounding: "nearest", conditions: [], startsOn: null, endsOn: null, active: true, payableLedgerId: null, employerCategoryId: null, dueDay: 15 });
        const r = await createRunTx(T, session, { cycle: "monthly", periodFrom: "2033-05-01", periodTo: "2033-05-31", payDate: "2033-06-01", locationId: null, notes: null });
        await approveRunTx(T, session, r.id);

        const shares = await tx.select().from(schema.documents).where(and(eq(schema.documents.businessId, bid), sql`(${schema.documents.meta}->>'payrollEmployerRuleId')::bigint = ${pf.id}`));
        expect(shares.map((d) => [d.locationId, d.grandTotal, d.paidTotal]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[loc.id, "1200.0000", "1200.0000"], [loc2!.id, "1800.0000", "1800.0000"]]);
        const journals = await tx.select({ locationId: schema.journals.locationId }).from(schema.journals)
          .where(sql`${schema.journals.id} in ${shares.map((d) => Number((d.meta as { creditJournalId: number }).creditJournalId))}`);
        expect(journals.map((j) => j.locationId).sort()).toEqual([loc.id, loc2!.id].sort());

        // Reports › Profit & loss for each location: its own salary and its own share
        const f: ReportFilters = { from: "2033-05-01", to: "2033-05-31", range: "custom", locationId: null, params: {}, tz: business.timeZone ?? "Asia/Kolkata", sort: "", view: "", q: "" } as ReportFilters;
        const pnl = PROFIT_REPORTS.find((x) => x.slug === "profit-loss")!;
        const expensesAt = async (locationId: number | null) => n((await pnl.run!(session, { ...f, locationId })).rows.find((x) => (x as { item: string }).item === "Expenses")?.amount);
        expect(await expensesAt(loc.id)).toBe(11200);   // 10,000 + 1,200
        expect(await expensesAt(loc2!.id)).toBe(16800); // 15,000 + 1,800
        expect(await expensesAt(null)).toBe(28000);

        // cancelling the run takes back both shares
        await cancelRunTx(T, session, r.id);
        const after = await tx.select({ status: schema.documents.status }).from(schema.documents).where(sql`${schema.documents.id} in ${shares.map((d) => d.id)}`);
        expect(after.every((d) => d.status === "cancelled")).toBe(true);
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
