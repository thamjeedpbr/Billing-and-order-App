import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { DEFAULT_LEDGERS, GROUPS, groupOf, isDebitNature, type Nature } from "@/lib/accounts/chart";
import { describeLedgers, ledgerBalances, stockValues, type LedgerInfo } from "./gl";

/** Trial balance, P&L and Balance Sheet (modules/accounting.md §Reports) — all from the derived ledger (gl.ts). */

export type LedgerLine = { key: string; name: string; sub: string | null; group: string; opening: string; debit: string; credit: string; closing: string };
export type GroupBlock = { key: string; name: string; nature: Nature; total: string; ledgers: LedgerLine[] };

/** The chart starts with a few ledgers no master stands for (capital, drawings, loans…), created on first visit. */
export async function ensureDefaultLedgers(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [any] = await db.select({ id: s.ledgers.id }).from(s.ledgers).where(eq(s.ledgers.businessId, bid)).limit(1);
  if (any) return;
  await db.insert(s.ledgers).values(DEFAULT_LEDGERS.map((l) => ({ businessId: bid, name: l.name, groupKey: l.group }))).onConflictDoNothing();
}

const prevDay = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

async function lines(session: Session, range: { from?: string | null; to?: string | null }, includeEmptyChart = false) {
  const bals = await ledgerBalances(session, range);
  const keys = bals.map((b) => b.key);
  if (includeEmptyChart) {
    const db = await getDb();
    const chart = await db.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, session.business!.id), isNull(s.ledgers.deletedAt)));
    for (const l of chart) if (!keys.includes(`ledger:${l.id}`)) keys.push(`ledger:${l.id}`);
  }
  const info = await describeLedgers(session, keys, new Map(bals.map((b) => [b.key, b.closing])));
  const zero = new Decimal(0);
  return keys.map((k) => {
    const b = bals.find((x) => x.key === k); const i = info.get(k)!;
    return { info: i, opening: b?.opening ?? zero, debit: b?.debit ?? zero, credit: b?.credit ?? zero, closing: b?.closing ?? zero };
  });
}
type Row = Awaited<ReturnType<typeof lines>>[number];
const toLine = (r: Row): LedgerLine => ({ key: r.info.key, name: r.info.name, sub: r.info.sub ?? null, group: r.info.group, opening: r.opening.toFixed(2), debit: r.debit.toFixed(2), credit: r.credit.toFixed(2), closing: r.closing.toFixed(2) });

function byGroup(rows: Row[], amount: (r: Row) => Decimal, groups = GROUPS.map((g) => g.key)): GroupBlock[] {
  return groups.map((gk) => {
    const g = groupOf(gk)!; const rs = rows.filter((r) => r.info.group === gk).sort((a, b) => a.info.name.localeCompare(b.info.name));
    return { key: gk, name: g.name, nature: g.nature, total: rs.reduce((a, r) => a.plus(amount(r)), new Decimal(0)).toFixed(2), ledgers: rs.map(toLine) };
  }).filter((g) => g.ledgers.length);
}

/** Chart of accounts with each ledger's balance to date — the trial balance by group. */
export async function trialBalance(session: Session, range: { from?: string | null; to?: string | null }) {
  assertServerSession(session);
  const rows = await lines(session, range, true);
  const groups = byGroup(rows, (r) => r.closing);
  const dr = rows.reduce((a, r) => (r.closing.gt(0) ? a.plus(r.closing) : a), new Decimal(0));
  const cr = rows.reduce((a, r) => (r.closing.lt(0) ? a.minus(r.closing) : a), new Decimal(0));
  return { groups, totalDebit: dr.toFixed(2), totalCredit: cr.toFixed(2), difference: dr.minus(cr).toFixed(2) };
}

export type PnlSide = { label: string; amount: string; groupKey?: string; ledgers?: LedgerLine[] };

/**
 * Profit & Loss for a period, Tally layout. Trading: opening stock + purchases + direct expenses against sales + direct
 * incomes + closing stock → gross profit. Then indirect incomes − indirect expenses → net profit.
 * Opening stock = stock value at the day before `from` + stock brought in as opening stock during the period.
 */
export async function profitLoss(session: Session, range: { from?: string | null; to: string }) {
  assertServerSession(session);
  const rows = (await lines(session, range)).filter((r) => ["income", "expense"].includes(r.info.nature));
  const period = (r: Row) => (r.info.nature === "income" ? r.credit.minus(r.debit) : r.debit.minus(r.credit));
  const sum = (gk: string) => rows.filter((r) => r.info.group === gk).reduce((a, r) => a.plus(period(r)), new Decimal(0));
  const ledgersOf = (gk: string) => rows.filter((r) => r.info.group === gk && !period(r).isZero()).map((r) => ({ ...toLine(r), closing: period(r).toFixed(2) }));
  const [openingV, closingV] = await Promise.all([
    range.from ? stockValues(session, { asOf: prevDay(range.from) }) : Promise.resolve({ value: new Decimal(0), introduced: new Decimal(0) }),
    stockValues(session, { asOf: range.to, introducedFrom: range.from ?? null }),
  ]);
  const openingStock = openingV.value.plus(closingV.introduced), closingStock = closingV.value;
  const sales = sum("sales_acc"), dInc = sum("direct_income"), purchases = sum("purchase_acc"), dExp = sum("direct_exp");
  const gross = sales.plus(dInc).plus(closingStock).minus(openingStock).minus(purchases).minus(dExp);
  const iInc = sum("indirect_income"), iExp = sum("indirect_exp");
  const net = gross.plus(iInc).minus(iExp);
  const f = (d: Decimal) => d.toFixed(2);
  return {
    trading: {
      debit: [{ label: "Opening stock", amount: f(openingStock) }, { label: "Purchase Accounts", amount: f(purchases), groupKey: "purchase_acc", ledgers: ledgersOf("purchase_acc") }, { label: "Direct Expenses", amount: f(dExp), groupKey: "direct_exp", ledgers: ledgersOf("direct_exp") }] as PnlSide[],
      credit: [{ label: "Sales Accounts", amount: f(sales), groupKey: "sales_acc", ledgers: ledgersOf("sales_acc") }, { label: "Direct Incomes", amount: f(dInc), groupKey: "direct_income", ledgers: ledgersOf("direct_income") }, { label: "Closing stock", amount: f(closingStock) }] as PnlSide[],
    },
    grossProfit: f(gross),
    pl: {
      debit: [{ label: "Indirect Expenses", amount: f(iExp), groupKey: "indirect_exp", ledgers: ledgersOf("indirect_exp") }] as PnlSide[],
      credit: [{ label: "Indirect Incomes", amount: f(iInc), groupKey: "indirect_income", ledgers: ledgersOf("indirect_income") }] as PnlSide[],
    },
    netProfit: f(net), openingStock: f(openingStock), closingStock: f(closingStock),
  };
}

/**
 * Balance Sheet as of a date. Assets: ledger balances + closing stock. Liabilities & capital: ledger balances +
 * the profit to date (all income − expense + closing stock − stock brought in as opening stock, which instead sits with
 * the opening balance difference on the capital side).
 */
export async function balanceSheet(session: Session, asOf: string) {
  assertServerSession(session);
  const rows = (await lines(session, { to: asOf })).map((r) => {
    // a party on the "wrong" side is an advance: a customer in credit owes nothing — we hold their money
    if (r.info.key.startsWith("contact:") && r.info.group === "debtors" && r.closing.lt(0)) return { ...r, info: { ...r.info, group: "cust_adv", nature: "liability" as Nature } };
    if (r.info.key.startsWith("contact:") && r.info.group === "creditors" && r.closing.gt(0)) return { ...r, info: { ...r.info, group: "supp_adv", nature: "asset" as Nature } };
    return r;
  });
  const stock = await stockValues(session, { asOf });
  const bs = rows.filter((r) => !["income", "expense"].includes(r.info.nature));
  const pl = rows.filter((r) => ["income", "expense"].includes(r.info.nature)).reduce((a, r) => a.minus(r.closing), new Decimal(0));
  const profit = pl.plus(stock.value).minus(stock.introduced);
  const assets = byGroup(bs.filter((r) => isDebitNature(r.info.nature)), (r) => r.closing);
  const liabilities = byGroup(bs.filter((r) => !isDebitNature(r.info.nature)), (r) => r.closing.neg());
  const assetTotal = assets.reduce((a, g) => a.plus(g.total), new Decimal(0)).plus(stock.value);
  const liabTotal = liabilities.reduce((a, g) => a.plus(g.total), new Decimal(0)).plus(profit).plus(stock.introduced);
  return {
    assets, liabilities, stock: stock.value.toFixed(2), introducedStock: stock.introduced.toFixed(2), profit: profit.toFixed(2),
    assetTotal: assetTotal.toFixed(2), liabTotal: liabTotal.toFixed(2), difference: assetTotal.minus(liabTotal).toFixed(2),
  };
}

export type { LedgerInfo };
