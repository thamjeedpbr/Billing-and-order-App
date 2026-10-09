import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, localDay, locScope, n2 } from "@/lib/reports/sql";

/**
 * Profit reports (modules/reports.md §Profit, docs/06 §4). Revenue is Σ qty × unit_price_exc on final documents (net
 * of line discounts, before tax) less the invoice-level discount, which services/documents.ts takes off the invoice
 * total after tax and never folds into the line prices. Cost is the frozen FIFO `unit_cost` on the stock ledger:
 * COGS = Σ −quantity × unit_cost over sale / sale_return movements, stock on hand at a moment = Σ quantity × unit_cost
 * of every movement before it. A product that does not track stock has no movements, so it carries no cost.
 */

const bidOf = (s: Session) => s.business!.id;

const BILLED = sql`('received', 'partially_received')`;
const FINAL = sql`('final')`;

/** Documents of one type / status set inside the window and the user's locations (alias `d`). */
const docsOf = (session: Session, f: ReportFilters, type: string, statuses: SQL) =>
  sql`d.business_id = ${bidOf(session)} and d.type = ${type} and d.status in ${statuses} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
/** Stock movements (alias `m`) in the user's locations, with a bound expression. */
const movesOf = (session: Session, f: ReportFilters, bound: SQL) =>
  sql`m.business_id = ${bidOf(session)} and ${bound} and ${locScope(session, f, "m.location_id")}`;

const LINE_EXC = sql`dl.quantity * dl.unit_price_exc`;
const OTHER_CHARGES = sql`coalesce((select sum((o->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(d.other_charges) = 'array' then d.other_charges else '[]'::jsonb end) o), 0)`;
/** Money-only credit / debit notes (settle-post.ts moneyReturnTx) have no lines — their subtotal is the whole amount, before tax. */
/** Cost of a finalised batch's output that came out with no good units: nothing entered stock, so the cost is a loss (alias `dl` on `d`). */
const DEAD_OUTPUT_COST = sql`(case when dl.is_output and dl.quantity = 0 then dl.line_total else 0 end)`;
const MONEY_ONLY = sql`d.meta->>'moneyOnly' = 'true'`;
const MONEY_ONLY_AMOUNT = sql`(case when ${MONEY_ONLY} then d.subtotal else 0 end)`;
const RECOVERED = sql`coalesce(nullif(d.meta->>'amountRecovered', '')::numeric, 0)`;

// ---------------------------------------------------------------- profit & loss statement
async function profitLoss(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const lineSum = (type: string, statuses: SQL, expr: SQL = LINE_EXC) =>
    sql`(select coalesce(sum(${expr}), 0) from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, type, statuses)})`;
  const docSum = (expr: SQL, type: string, statuses: SQL) =>
    sql`(select coalesce(sum(${expr}), 0) from documents d where ${docsOf(session, f, type, statuses)})`;
  const moveSum = (expr: SQL, types: SQL, bound: SQL) =>
    sql`(select coalesce(sum(${expr}), 0) from stock_movements m where m.type in ${types} and ${movesOf(session, f, bound)})`;
  const ALL_MOVES = sql`('purchase', 'purchase_return', 'sale', 'sale_return', 'adjustment_in', 'adjustment_out', 'transfer_in', 'transfer_out', 'opening', 'production_in', 'production_out')`;
  const STOCK_VALUE = sql`m.quantity * coalesce(m.unit_cost, 0)`;
  const beforeStart = f.from ? sql`m.moved_at < (${f.from}::date)::timestamp at time zone ${f.tz}` : null;
  const beforeEnd = f.to ? sql`m.moved_at < (${f.to}::date + 1)::timestamp at time zone ${f.tz}` : sql`true`;

  const [t] = await db.execute<Record<string, string | number>>(sql`
    select
      ${beforeStart ? moveSum(STOCK_VALUE, ALL_MOVES, beforeStart) : sql`0`} as opening_stock,
      ${lineSum("purchase", BILLED)} as purchases,
      ${docSum(sql`d.shipping_charges + ${OTHER_CHARGES}`, "purchase", BILLED)} as purchase_charges,
      ${lineSum("purchase_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "purchase_return", FINAL)} as purchase_returns,
      ${moveSum(STOCK_VALUE, ALL_MOVES, beforeEnd)} as closing_stock,
      ${lineSum("sale", FINAL)} as sales,
      ${lineSum("sale_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "sale_return", FINAL)} as sales_returns,
      ${docSum(sql`d.discount_amount`, "sale", FINAL)} - ${docSum(sql`d.discount_amount`, "sale_return", FINAL)} as discounts,
      ${docSum(sql`d.shipping_charges + d.delivery_charge + d.packing_charge + ${OTHER_CHARGES}`, "sale", FINAL)} - ${docSum(sql`d.shipping_charges + d.delivery_charge + d.packing_charge + ${OTHER_CHARGES}`, "sale_return", FINAL)} as sale_charges,
      ${moveSum(sql`-${STOCK_VALUE}`, sql`('sale', 'sale_return')`, window(f, "m.moved_at"))} as cogs,
      ${docSum(sql`d.grand_total`, "expense", FINAL)} as expenses,
      ${moveSum(sql`-${STOCK_VALUE}`, sql`('adjustment_out', 'adjustment_in')`, window(f, "m.moved_at"))} as adjustments,
      ${docSum(RECOVERED, "stock_adjustment", FINAL)} as recovered,
      ${lineSum("production", FINAL, DEAD_OUTPUT_COST)} as production_losses`);
  const v = (k: string) => Number(t?.[k] ?? 0);
  const netPurchases = v("purchases") + v("purchase_charges") - v("purchase_returns");
  const netSales = v("sales") - v("sales_returns") - v("discounts");
  // delivery / packing / other charges billed on invoices are income too (the accounts P&L books them to "Charges collected")
  const grossProfit = netSales + v("sale_charges") - v("cogs");
  const stockLosses = v("adjustments") - v("recovered");
  const netProfit = grossProfit - v("expenses") - stockLosses - v("production_losses");
  const margin = netSales ? (netProfit / netSales) * 100 : 0;

  const rows: Row[] = [
    { item: "STOCK", amount: null },
    { item: "Opening stock", amount: n2(v("opening_stock")), _href: "/reports/stock-value" },
    { item: "Purchases", amount: n2(v("purchases")), _href: "/reports/purchase-items" },
    { item: "Purchase charges (shipping, other)", amount: n2(v("purchase_charges")) },
    { item: "Purchase returns", amount: n2(v("purchase_returns")), _href: "/reports/purchase-returns" },
    { item: "Net purchases", amount: n2(netPurchases) },
    { item: "Closing stock", amount: n2(v("closing_stock")), _href: "/reports/stock-value" },
    { item: "TRADING", amount: null },
    { item: "Sales", amount: n2(v("sales")), _href: "/reports/sales-items" },
    { item: "Sales returns", amount: n2(v("sales_returns")), _href: "/reports/sales-returns" },
    { item: "Invoice discounts", amount: n2(v("discounts")) },
    { item: "Net sales", amount: n2(netSales) },
    { item: "Delivery & other charges collected", amount: n2(v("sale_charges")) },
    { item: "Cost of goods sold", amount: n2(v("cogs")), _href: "/reports/sales-profit" },
    { item: "Gross profit", amount: n2(grossProfit) },
    { item: "OVERHEADS", amount: null },
    { item: "Expenses", amount: n2(v("expenses")), _href: "/reports/expenses" },
    { item: "Stock losses (adjustments, net of recovered)", amount: n2(stockLosses), _href: "/reports/stock-adjustments" },
    { item: "Production losses (batches with no good output)", amount: n2(v("production_losses")), _href: "/reports/production" },
    { item: "Net profit", amount: n2(netProfit) },
  ];
  return {
    columns: [{ key: "item", label: "Item", href: "_href" }, { key: "amount", label: "Amount", kind: "money" }],
    rows, totals: null,
    kpis: [
      { label: "Net sales", value: n2(netSales) },
      { label: "Gross profit", value: n2(grossProfit), tone: grossProfit >= 0 ? "green" : "red" },
      { label: "Net profit", value: n2(netProfit), tone: netProfit >= 0 ? "green" : "red" },
      { label: "Net margin", value: String(margin), kind: "pct" },
    ],
    note: "All figures before tax. Sales, returns and purchases are line values net of line discounts; the invoice-level discount is taken off the invoice total after tax (it is not inside the line prices), so it is deducted once here. Returns include money-only credit / debit notes (a rate difference or short delivery, no items). "
      + "Opening and closing stock and cost of goods sold are the FIFO cost frozen on the stock ledger (opening = everything moved before the window, closing = before its end; opening is 0 for all time); items that do not track stock have no cost, so their sales show as pure profit. "
      + "Gross profit = net sales − cost of goods sold; net profit = gross profit − expenses − stock losses − production losses (the cost of a batch whose outputs all came out with no good units).",
  };
}

// ---------------------------------------------------------------- profit by day
async function profitByDay(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const sales = docsOf(session, f, "sale", FINAL), returns = docsOf(session, f, "sale_return", FINAL);
  const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
  const rows = await db.execute<Row>(sql`
    with x as (
      select ${localDay(f, "d.doc_date")} as day, count(distinct d.id) filter (where d.type = 'sale')::int as invoices, sum(${SIGN} * ${LINE_EXC}) as sales, 0::numeric as discount, 0::numeric as cogs, 0::numeric as expenses, 0::numeric as losses
      from document_lines dl join documents d on d.id = dl.document_id where (${sales}) or (${returns}) group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, sum(${SIGN} * d.discount_amount + ${MONEY_ONLY_AMOUNT}), 0, 0, 0
      from documents d where (${sales}) or (${returns}) group by 1
      union all
      select ${localDay(f, "m.moved_at")}, 0, 0, 0, sum(-m.quantity * coalesce(m.unit_cost, 0)), 0, 0
      from stock_movements m where m.type in ('sale', 'sale_return') and ${movesOf(session, f, window(f, "m.moved_at"))} group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, sum(d.grand_total), 0
      from documents d where ${docsOf(session, f, "expense", FINAL)} group by 1
      union all
      select ${localDay(f, "m.moved_at")}, 0, 0, 0, 0, 0, sum(-m.quantity * coalesce(m.unit_cost, 0))
      from stock_movements m where m.type in ('adjustment_out', 'adjustment_in') and ${movesOf(session, f, window(f, "m.moved_at"))} group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, 0, -sum(${RECOVERED})
      from documents d where ${docsOf(session, f, "stock_adjustment", FINAL)} group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, 0, sum(${DEAD_OUTPUT_COST})
      from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, "production", FINAL)} group by 1)
    select day, sum(invoices)::int as invoices, sum(sales - discount) as net_sales, sum(cogs) as cogs, sum(sales - discount - cogs) as gross_profit,
      sum(expenses) as expenses, sum(losses) as losses, sum(sales - discount - cogs - expenses - losses) as net_profit
    from x group by day order by day desc`);
  for (const r of rows) { const s = Number(r.net_sales); r.margin = s ? (Number(r.gross_profit) / s) * 100 : null; }
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const netSales = sum("net_sales"), gross = sum("gross_profit"), net = sum("net_profit");
  return {
    columns: [
      { key: "day", label: "Day", kind: "date" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "net_sales", label: "Net sales", kind: "money" },
      { key: "cogs", label: "Cost of goods", kind: "money" }, { key: "gross_profit", label: "Gross profit", kind: "money" }, { key: "margin", label: "Margin", kind: "pct", noTotal: true },
      { key: "expenses", label: "Expenses", kind: "money" }, { key: "losses", label: "Stock losses", kind: "money" }, { key: "net_profit", label: "Net profit", kind: "money" },
    ],
    rows,
    totals: { invoices: String(sum("invoices")), net_sales: n2(netSales), cogs: n2(sum("cogs")), gross_profit: n2(gross), margin: netSales ? (gross / netSales) * 100 : null, expenses: n2(sum("expenses")), losses: n2(sum("losses")), net_profit: n2(net) },
    kpis: [
      { label: "Net sales", value: n2(netSales) },
      { label: "Gross profit", value: n2(gross), tone: gross >= 0 ? "green" : "red" },
      { label: "Net profit", value: n2(net), tone: net >= 0 ? "green" : "red" },
      { label: "Gross margin", value: String(netSales ? (gross / netSales) * 100 : 0), kind: "pct" },
    ],
    note: "Per local day. Net sales = line values before tax, credit notes and invoice discounts deducted; cost of goods is the FIFO cost on that day's stock movements; expenses are final expenses dated that day. Stock losses = adjustments (net of recovered) and the cost of batches with no good output, on the day they happened, so the totals match the profit & loss statement.",
  };
}

export const PROFIT_REPORTS: ReportDef[] = [
  { slug: "profit-loss", title: "Profit & loss", group: "profit", description: "Opening and closing stock, purchases, sales, returns, cost of goods, expenses and stock losses down to net profit.", perm: "report.profit_loss", defaultRange: "this_month",
    links: [{ label: "Profit by item", href: "/reports/sales-profit" }, { label: "Expenses", href: "/reports/expenses" }], run: profitLoss },
  { slug: "profit-by-day", title: "Profit by day", group: "profit", description: "One row per day: invoices, net sales, cost of goods, gross profit and margin, expenses and net profit.", perm: "report.profit_loss", defaultRange: "month", run: profitByDay },
];
