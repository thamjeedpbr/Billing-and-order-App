import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import type { ReportFilters } from "../src/lib/reports/types";
import { REPORTS } from "../src/lib/reports/registry";
import { balanceSheet, profitLoss } from "../src/lib/services/accounts-reports";
import { ledgerBalances, ledgerStatement } from "../src/lib/services/gl";
import { deleteLedgerTx, saveLedgerTx } from "../src/lib/services/chart-ledger-post";
import { assetOptions, cancelExpense, createExpense, getExpense, listExpenses, payExpense, updateExpense } from "../src/lib/services/expenses";
import { readMeta } from "../src/lib/sync/meta";
import { expectContactBooks } from "./support/contact-check";

/** Buying a shop asset (modules/expenses.md §Buying an asset): Fixed Assets and input tax, never a cost. Rolled back. */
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
const FROM = "2034-05-01", TO = "2034-05-31", DAY = "2034-05-10";
const n = (v: unknown) => Number(String(v ?? 0).replace(/,/g, ""));

async function inRollback(fn: (c: { tx: Tx; session: Session; cash: number; loc: number; client: postgres.Sql }) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (t) => {
      const tx = t as unknown as Tx; h.tx = tx;
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
      const bid = business.id;
      const user = (await tx.query.users.findFirst({ where: (u, { eq: e }) => e(u.businessId, bid) }))!;
      const loc = (await tx.select().from(schema.locations).where(eq(schema.locations.businessId, bid)).orderBy(schema.locations.id).limit(1))[0]!;
      const cash = (await tx.select().from(schema.paymentMethods).where(and(eq(schema.paymentMethods.businessId, bid), eq(schema.paymentMethods.kind, "cash"), isNull(schema.paymentMethods.deletedAt))).limit(1))[0]!;
      await tx.execute(sql`update businesses set books_locked_until = null where id = ${bid}`);
      const session = { user, business: { ...business, booksLockedUntil: null }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [loc.id] } as unknown as Session;
      h.session = session;
      await fn({ tx, session, cash: cash.id, loc: loc.id, client });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: { message: string } }) => { if (!r.ok) throw new Error(r.error.message); return r.data; };
const refused = (r: { ok: boolean; error?: { message: string } }) => { expect(r.ok).toBe(false); return r.error!.message; };

run("buying a shop asset", () => {
  it("goes to Fixed Assets with its tax claimed, and never into costs", { timeout: 90_000 }, async () => {
    await inRollback(async ({ tx, session, cash, loc }) => {
      const f = { from: FROM, to: TO, range: "custom", locationId: null, params: {}, tz: session.business!.timeZone ?? "Asia/Kolkata", sort: "", view: "", q: "" } as ReportFilters;
      const report = (slug: string, p: Partial<ReportFilters> = {}) => REPORTS.find((r) => r.slug === slug)!.run!(session, { ...f, ...p });
      const [asset] = await assetOptions(session);
      const { id: other } = await saveLedgerTx(tx, session, { id: null, name: `Vehicles ${Date.now()}`, groupKey: "fixed_assets", openingBalance: 0, openingDc: "dr", note: null });
      const [cat] = await tx.select().from(schema.expenseCategories).where(eq(schema.expenseCategories.businessId, session.business!.id)).limit(1);
      const base = { locationId: loc, docDate: DAY, referenceNo: "INV-77", notes: null };
      const assetsBefore = n((await balanceSheet(session, TO)).assetTotal), profitBefore = n((await balanceSheet(session, TO)).profit);

      // a computer: 50,000 + 9,000 GST, not paid yet; and an ordinary expense of 100 + 18 beside it
      const { id } = ok(await createExpense({ ...base, assetLedgerId: asset!.id, amount: 50000, taxAmount: 9000, payNow: false }));
      ok(await createExpense({ ...base, expenseCategoryId: cat!.id, amount: 100, taxAmount: 18, payNow: true, paymentMethodId: cash }));

      const bal = async (key: string) => n((await ledgerBalances(session, { from: FROM, to: TO })).find((b) => b.key === key)?.closing);
      const inputTax = async () => (await ledgerBalances(session, { from: FROM, to: TO })).filter((b) => b.key.startsWith("tax:in:")).reduce((a, b) => a + n(b.closing), 0);
      expect(await bal(`ledger:${asset!.id}`)).toBe(50000);
      expect(await inputTax()).toBe(9018);
      expect(await bal("sys:expenses_payable")).toBe(-59000);
      expect(await bal("expense:none")).toBe(0);

      // part paid: the asset stays at its price, only what is owed and the cash change
      ok(await payExpense({ id, amount: 20000, paymentMethodId: cash, accountId: null, referenceNo: null, paidAt: DAY }));
      expect([await bal(`ledger:${asset!.id}`), await bal("sys:expenses_payable")]).toEqual([50000, -39000]);

      // profit falls by the ordinary expense only; the balance sheet still balances
      const books = await profitLoss(session, { from: FROM, to: TO });
      expect(n(books.netProfit)).toBe(-100);
      const bs = await balanceSheet(session, TO);
      expect(bs.difference).toBe("0.00");
      expect(n(bs.profit) - profitBefore).toBeCloseTo(-100, 2);
      expect(bs.assets.find((g) => g.key === "fixed_assets")!.ledgers.find((l) => l.key === `ledger:${asset!.id}`)!.closing).toBe("50000.00");
      expect(n(bs.assetTotal) - assetsBefore).toBeCloseTo(50000 - 20000 - 118, 2);
      const st = await ledgerStatement(session, `ledger:${asset!.id}`, { from: FROM, to: TO });
      expect(st.lines).toHaveLength(1);
      expect(st.lines[0]!.note).toContain("Asset bought");

      // the cost reports leave it out …
      const row = (r: Awaited<ReturnType<typeof report>>, key: string, is: string) => (r.rows as Array<Record<string, unknown>>).find((x) => x[key] === is);
      expect(n(row(await report("profit-loss"), "item", "Expenses")?.amount)).toBe(100);
      expect((await report("expenses")).rows).toHaveLength(1);
      expect(n((await report("expenses-by", { params: { groupBy: "category" } })).kpis!.find((k) => k.label === "Total spent")!.value)).toBe(118);
      // … and the tax report claims its tax
      expect(n(row(await report("tax"), "category", "Expenses & assets bought")?.input_tax)).toBe(9018);

      // the Expenses screen finds it by name and by the Assets filter
      const only = await listExpenses(session, { status: "asset", from: FROM, to: TO });
      expect(only.rows.map((r) => [r.d.id, r.category])).toEqual([[id, asset!.name]]);
      expect((await getExpense(session, id))!.asset!.name).toBe(asset!.name);

      // edit: another asset and price; it can't become an expense, nor drop below what is paid
      const edit = { id, ...base, amount: 60000, taxAmount: 10800 };
      ok(await updateExpense({ ...edit, assetLedgerId: other }));
      expect([await bal(`ledger:${asset!.id}`), await bal(`ledger:${other}`), await inputTax()]).toEqual([0, 60000, 10818]);
      expect(refused(await updateExpense({ ...edit, expenseCategoryId: cat!.id }))).toMatch(/This is an asset/);
      expect(refused(await updateExpense({ ...edit, assetLedgerId: other, amount: 100, taxAmount: 0 }))).toMatch(/already paid/);

      // its ledger can't be deleted or moved to another group while it holds the asset
      await expect(deleteLedgerTx(tx, session, other)).rejects.toThrow(/has entries/);
      const l = { id: other, name: "Vans", openingBalance: 0, openingDc: "dr" as const, note: null };
      await expect(saveLedgerTx(tx, session, { ...l, groupKey: "indirect_exp" })).rejects.toThrow(/Fixed Assets/);
      await saveLedgerTx(tx, session, { ...l, groupKey: "fixed_assets" });
      await expectContactBooks(tx);

      // cancelled: nothing is left on the asset, the tax or what is owed
      ok(await cancelExpense({ id }));
      expect([await bal(`ledger:${other}`), await inputTax(), await bal("sys:expenses_payable")]).toEqual([0, 18, 0]);
      await expectContactBooks(tx);
    });
  });

  it("refuses anything that isn't a Fixed Assets ledger of this business, and a closed period", { timeout: 60_000 }, async () => {
    await inRollback(async ({ tx, session, loc }) => {
      const [asset] = await assetOptions(session);
      const [cat] = await tx.select().from(schema.expenseCategories).where(eq(schema.expenseCategories.businessId, session.business!.id)).limit(1);
      const { id: loan } = await saveLedgerTx(tx, session, { id: null, name: `Loan ${Date.now()}`, groupKey: "loans_liab", openingBalance: 0, openingDc: "cr", note: null });
      const base = { locationId: loc, docDate: DAY, amount: 100, taxAmount: 0, payNow: false };
      expect(refused(await createExpense({ ...base, assetLedgerId: loan }))).toMatch(/Fixed Assets/);
      expect(refused(await createExpense({ ...base, assetLedgerId: 2_000_000_000 }))).toMatch(/Fixed Assets/);
      expect(refused(await createExpense({ ...base, assetLedgerId: asset!.id, expenseCategoryId: cat!.id }))).toMatch(/not both/);
      expect(refused(await createExpense({ ...base, assetLedgerId: asset!.id, expenseForUserId: session.user.id }))).toMatch(/staff/);
      expect(refused(await createExpense({ ...base }))).toMatch(/Pick a category/);
      await tx.execute(sql`update businesses set books_locked_until = ${TO}::date where id = ${session.business!.id}`);
      expect(refused(await createExpense({ ...base, assetLedgerId: asset!.id }))).toMatch(/locked/i);
    });
  });

  it("the asset's ledger id is translated when a shop PC syncs", { timeout: 30_000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    try {
      const refs = (await readMeta(client)).tables.get("documents")!.refs;
      expect(refs).toContainEqual({ col: "asset_ledger_id", table: "ledgers", local: false });
    } finally { await client.end(); }
  });
});
