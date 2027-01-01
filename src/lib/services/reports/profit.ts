import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { NOT_ASSET, window, localDay, locScope, n2, dayBegins } from "@/lib/reports/sql";
import { inTransitValue } from "@/lib/services/stock-value";
import { plSplitSettings, PL_SPLIT_LABELS, PL_SPLIT_RULES } from "@/lib/pl-modules";
import { profitByModule, profitModulePanel } from "./profit-modules";

/**
 * Profit reports (modules/reports.md §Profit, docs/06 §4). Revenue is Σ qty × unit_price_exc on final documents (net
 * of line discounts, before tax) less the taxable part of the invoice-level discount (DISC_EXC), which
 * services/documents.ts never folds into the line prices. Cost is the frozen FIFO `unit_cost` on the stock ledger:
 * COGS = Σ −quantity × unit_cost over sale / sale_return movements, stock on hand at a moment = Σ quantity × unit_cost
 * of every movement before it. A product that does not track stock has no movements, so it carries no cost.
 */

const bidOf = (s: Session) => s.business!.id;

const BILLED = sql`('received', 'partially_received')`;
export const FINAL = sql`('final')`;

/** Documents of one type / status set inside the window and the user's locations (alias `d`). */
export const docsOf = (session: Session, f: ReportFilters, type: string, statuses: SQL) =>
  sql`d.business_id = ${bidOf(session)} and d.type = ${type} and d.status in ${statuses} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}${type === "expense" ? sql`${CAPITALISED} and ${NOT_ASSET}` : sql``}`;
/** A refurbish paid in cash (used-devices.ts) is an expense whose cost went into the phone's stock cost — counted in cost of goods, not again here. */
const CAPITALISED = sql` and coalesce(d.meta->>'capitalised', '') <> 'true'`;
/** Stock movements (alias `m`) in the user's locations, with a bound expression. */
export const movesOf = (session: Session, f: ReportFilters, bound: SQL) =>
  sql`m.business_id = ${bidOf(session)} and ${bound} and ${locScope(session, f, "m.location_id")}`;

export const LINE_EXC = sql`dl.quantity * dl.unit_price_exc`;
const OTHER_CHARGES = sql`coalesce((select sum((o->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(d.other_charges) = 'array' then d.other_charges else '[]'::jsonb end) o), 0)`;
/** Money-only credit / debit notes (settle-post.ts moneyReturnTx) have no lines — their subtotal is the whole amount, before tax. */
/** Cost of a finalised batch's output that came out with no good units: nothing entered stock, so the cost is a loss (alias `dl` on `d`). */
export const DEAD_OUTPUT_COST = sql`(case when dl.is_output and dl.quantity = 0 then dl.line_total else 0 end)`;
const MONEY_ONLY = sql`d.meta->>'moneyOnly' = 'true'`;
/** Delivery, packing, shipping and other charges billed on a sale (alias `d`): income, as the accounts P&L books them. */
export const SALE_CHARGES = sql`(d.shipping_charges + d.delivery_charge + d.packing_charge + ${OTHER_CHARGES})`;
/**
 * Repair outside parts (repair.ts kind "outside"): bought from another shop for a job, so no stock moves and the stock
 * ledger has no cost for them — what the shop paid (repair_line_costs) is cost of goods on the bill's day, as the repair
 * reports count it. `docs` filters the sale documents (alias `d`).
 */
export const OUTSIDE_COST = (docs: SQL) => sql`(select coalesce(sum(dl.quantity * rc.unit_cost), 0) from repair_line_costs rc join document_lines dl on dl.id = rc.document_line_id join documents d on d.id = dl.document_id where d.type = 'sale' and ${docs})`;
export const MONEY_ONLY_AMOUNT = sql`(case when ${MONEY_ONLY} then d.subtotal else 0 end)`;
/** The taxable part of a bill discount: a discount that also lowered the tax (documents.ts computeTotals) is net of it. */
export const DISC_EXC = sql`(d.discount_amount - case when d.discount_amount > 0 then greatest(coalesce((select sum(x.quantity * x.unit_tax) from document_lines x where x.document_id = d.id), 0) - (d.tax_amount - d.charges_tax), 0) else 0 end)`;
/**
 * Cost of goods sold (alias `m` on stock_movements, `cd` its line's document): dated by the bill it belongs to, like the
 * bill's revenue, never by when the movement was written. Cancelling or editing an old bill writes its opposite movements
 * today (stock.ts reverseDocumentStock) — dated by the movement, the old period would keep the cost of a bill it no longer
 * counts (or count an edited bill's cost twice) and today would show the reversal as negative cost. A cancelled bill and
 * an edit's revision record (lines moved off the bill) carry no cost at all, as they carry no revenue.
 */
export const COGS_FROM = sql`stock_movements m left join document_lines cl on cl.id = m.document_line_id left join documents cd on cd.id = cl.document_id`;
export const COGS_AT = "coalesce(cd.doc_date, m.moved_at)";
export const COGS_LIVE = sql`coalesce(cd.status, '') not in ('cancelled', 'superseded')`;
/** Received transfers' movements (alias `m` joined to `d`): their value sums to minus what was sent and not received (review M10). */
export const TRANSFER_LOSS = (session: Session, f: ReportFilters) => sql`d.business_id = ${bidOf(session)} and d.type = 'stock_transfer' and d.status in ('received', 'partially_received')
  and d.meta->>'carriedLayers' = 'true' and ${window(f, "d.finalised_at")} and ${locScope(session, f, "d.location_id")}`;

/** Loyalty points used to pay bills, net of points given back: a cost on the day they were used (modules/loyalty.md §7a; gl.ts books the same payments). */
export const POINTS_USED = (session: Session, f: ReportFilters) => sql`p.business_id = ${session.business!.id} and p.deleted_at is null and pm.kind = 'loyalty' and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")}`;
export const POINTS_VALUE = sql`case when p.direction = 'in' then p.amount else -p.amount end`;

// ---------------------------------------------------------------- profit & loss statement
async function profitLoss(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const lineSum = (type: string, statuses: SQL, expr: SQL = LINE_EXC) =>
    sql`(select coalesce(sum(${expr}), 0) from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, type, statuses)})`;
  const docSum = (expr: SQL, type: string, statuses: SQL) =>
    sql`(select coalesce(sum(${expr}), 0) from documents d where ${docsOf(session, f, type, statuses)})`;
  const moveSum = (expr: SQL, types: SQL, bound: SQL) =>
    sql`(select coalesce(sum(${expr}), 0) from stock_movements m where m.type in ${types} and ${movesOf(session, f, bound)})`;
  const ALL_MOVES = sql`('purchase', 'purchase_return', 'sale', 'sale_return', 'adjustment_in', 'adjustment_out', 'transfer_in', 'transfer_out', 'opening', 'production_in', 'production_out', 'revaluation', 'refurbish_out')`;
  const STOCK_VALUE = sql`m.quantity * coalesce(m.unit_cost, 0)`;
  const beforeStart = f.from ? sql`m.moved_at < ${dayBegins(f, sql`${f.from}::date`)}` : null;
  // goods sent between shops and not yet received are stock (review M10), counted at the source
  const transit = (before: (col: SQL) => SQL) => inTransitValue(bidOf(session), before, locScope(session, f, "d.location_id"));
  const beforeEnd = f.to ? sql`m.moved_at < ${dayBegins(f, sql`${f.to}::date + 1`)}` : sql`true`;

  const [t] = await db.execute<Record<string, string | number>>(sql`
    select
      ${beforeStart ? sql`${moveSum(STOCK_VALUE, ALL_MOVES, beforeStart)} + ${transit((c) => sql`${c} < ${dayBegins(f, sql`${f.from}::date`)}`)}` : sql`0`} as opening_stock,
      ${lineSum("purchase", BILLED)} as purchases,
      ${docSum(sql`d.shipping_charges + ${OTHER_CHARGES}`, "purchase", BILLED)} as purchase_charges,
      ${docSum(DISC_EXC, "purchase", BILLED)} - ${docSum(DISC_EXC, "purchase_return", FINAL)} as purchase_discounts,
      ${docSum(sql`d.round_off`, "purchase", BILLED)} - ${docSum(sql`d.round_off`, "purchase_return", FINAL)} as purchase_round_off,
      ${docSum(sql`d.round_off`, "sale", FINAL)} - ${docSum(sql`d.round_off`, "sale_return", FINAL)} as sale_round_off,
      ${lineSum("purchase_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "purchase_return", FINAL)} as purchase_returns,
      ${moveSum(STOCK_VALUE, ALL_MOVES, beforeEnd)} + ${transit((c) => f.to ? sql`${c} < ${dayBegins(f, sql`${f.to}::date + 1`)}` : sql`true`)} as closing_stock,
      ${lineSum("sale", FINAL)} as sales,
      ${lineSum("sale_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "sale_return", FINAL)} as sales_returns,
      ${docSum(DISC_EXC, "sale", FINAL)} - ${docSum(DISC_EXC, "sale_return", FINAL)} as discounts,
      ${docSum(SALE_CHARGES, "sale", FINAL)} - ${docSum(SALE_CHARGES, "sale_return", FINAL)} as sale_charges,
      (select coalesce(sum(-${STOCK_VALUE}), 0) from ${COGS_FROM} where m.type in ('sale', 'sale_return') and ${COGS_LIVE} and ${movesOf(session, f, window(f, COGS_AT))}) as cogs,
      ${OUTSIDE_COST(docsOf(session, f, "sale", FINAL))} as outside_parts,
      ${docSum(sql`d.grand_total - d.tax_amount`, "expense", FINAL)} as expenses,
      (select coalesce(sum(${POINTS_VALUE}), 0) from payments p join payment_methods pm on pm.id = p.payment_method_id where ${POINTS_USED(session, f)}) as points_used,
      ${moveSum(sql`-${STOCK_VALUE}`, sql`('adjustment_out', 'adjustment_in')`, window(f, "m.moved_at"))} as adjustments,
      (select coalesce(sum(-(m.quantity * coalesce(m.unit_cost, 0))), 0) from stock_movements m join documents d on d.id = m.document_id where ${TRANSFER_LOSS(session, f)}) as transfer_losses,
      ${lineSum("production", FINAL, DEAD_OUTPUT_COST)} as production_losses`);
  // money in decimal.js, formatted only at the end
  const v = (k: string) => new Decimal(t?.[k] ?? 0);
  const netPurchases = v("purchases").plus(v("purchase_charges")).minus(v("purchase_discounts")).plus(v("purchase_round_off")).minus(v("purchase_returns"));
  const netSales = v("sales").minus(v("sales_returns")).minus(v("discounts")).plus(v("sale_round_off"));
  // delivery / packing / other charges billed on invoices are income too (the accounts P&L books them to "Charges collected")
  const grossProfit = netSales.plus(v("sale_charges")).minus(v("cogs")).minus(v("outside_parts"));
  // the repair line shows where repairs are on (or the period has some); its cost is in gross profit either way
  const showOutside = !!session.business?.enabledModules?.repair || !v("outside_parts").isZero();
  // an adjustment's "amount recovered" is a note on it, not money in the books (review M12): what was actually received is
  // entered as Money in, which the accounts P&L shows as other income — so it is not netted off the loss here
  const stockLosses = v("adjustments");
  const netProfit = grossProfit.minus(v("expenses")).minus(v("points_used")).minus(stockLosses).minus(v("transfer_losses")).minus(v("production_losses"));
  const margin = netSales.isZero() ? 0 : netProfit.div(netSales).mul(100).toNumber();

  const rows: Row[] = [
    { item: "STOCK", amount: null },
    { item: "Opening stock", amount: v("opening_stock").toFixed(2), _href: "/reports/stock-value" },
    { item: "Purchases", amount: v("purchases").toFixed(2), _href: "/reports/purchase-items" },
    { item: "Purchase charges (shipping, other)", amount: v("purchase_charges").toFixed(2) },
    { item: "Purchase discounts", amount: v("purchase_discounts").toFixed(2) },
    { item: "Purchase round-off", amount: v("purchase_round_off").toFixed(2) },
    { item: "Purchase returns", amount: v("purchase_returns").toFixed(2), _href: "/reports/purchase-returns" },
    { item: "Net purchases", amount: netPurchases.toFixed(2) },
    { item: "Closing stock", amount: v("closing_stock").toFixed(2), _href: "/reports/stock-value" },
    { item: "TRADING", amount: null },
    { item: "Sales", amount: v("sales").toFixed(2), _href: "/reports/sales-items" },
    { item: "Sales returns", amount: v("sales_returns").toFixed(2), _href: "/reports/sales-returns" },
    { item: "Invoice discounts", amount: v("discounts").toFixed(2) },
    { item: "Round-off", amount: v("sale_round_off").toFixed(2) },
    { item: "Net sales", amount: netSales.toFixed(2) },
    { item: "Delivery & other charges collected", amount: v("sale_charges").toFixed(2) },
    { item: "Cost of goods sold", amount: v("cogs").toFixed(2), _href: "/reports/sales-profit" },
    ...(showOutside ? [{ item: "Outside parts bought for repair jobs", amount: v("outside_parts").toFixed(2), _href: "/reports/repair-parts-used" }] : []),
    { item: "Gross profit", amount: grossProfit.toFixed(2) },
    { item: "OVERHEADS", amount: null },
    { item: "Expenses", amount: v("expenses").toFixed(2), _href: "/reports/expenses" },
    ...(session.business?.enabledModules?.loyalty || !v("points_used").isZero() ? [{ item: "Loyalty points used", amount: v("points_used").toFixed(2) }] : []),
    { item: "Stock losses (adjustments)", amount: stockLosses.toFixed(2), _href: "/reports/stock-adjustments" },
    { item: "Stock lost in transfer (sent, not received)", amount: v("transfer_losses").toFixed(2), _href: "/inventory/transfers" },
    { item: "Production losses (batches with no good output)", amount: v("production_losses").toFixed(2), _href: "/reports/production" },
    { item: "Net profit", amount: netProfit.toFixed(2) },
  ];
  return {
    columns: [{ key: "item", label: "Item", href: "_href" }, { key: "amount", label: "Amount", kind: "money" }],
    rows, totals: null,
    kpis: [
      { label: "Net sales", value: netSales.toFixed(2) },
      { label: "Gross profit", value: grossProfit.toFixed(2), tone: grossProfit.gte(0) ? "green" : "red" },
      { label: "Net profit", value: netProfit.toFixed(2), tone: netProfit.gte(0) ? "green" : "red" },
      { label: "Net margin", value: String(margin), kind: "pct" },
    ],
    note: "A management view on FIFO cost of goods sold; the books (with journals, other incomes and capital entries) are in Accounts › Profit & Loss. All figures before tax — expenses exclude the input tax on them. Sales, returns and purchases are line values net of line discounts; the invoice-level discount is deducted once here, net of the tax it saved (since 2026-10-14 a bill discount also lowers the GST charged). Returns include money-only credit / debit notes (a rate difference or short delivery, no items). "
      + "Opening and closing stock and cost of goods sold are the FIFO cost frozen on the stock ledger (opening = everything moved before the window, closing = before its end; opening is 0 for all time); cost of goods is dated by its bill, so a bill cancelled or edited later takes its cost with it; items that do not track stock have no cost, so their sales show as pure profit. "
      + "Outside parts bought from another shop for a repair job move no stock, so what the shop paid for them (entered on the job) is counted with cost of goods on the bill's day — don't also enter it as an expense. "
      + "Gross profit = net sales + charges collected − cost of goods sold; net profit = gross profit − expenses − loyalty points used − stock losses − stock lost in transfer − production losses (the cost of a batch whose outputs all came out with no good units).",
  };
}

// ---------------------------------------------------------------- profit by day
async function profitByDay(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const sales = docsOf(session, f, "sale", FINAL), returns = docsOf(session, f, "sale_return", FINAL);
  const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
  const rows = await db.execute<Row>(sql`
    with x as (
      select ${localDay(f, "d.doc_date")} as day, count(distinct d.id) filter (where d.type = 'sale')::int as invoices, sum(${SIGN} * ${LINE_EXC}) as sales, 0::numeric as discount, 0::numeric as charges, 0::numeric as cogs, 0::numeric as expenses, 0::numeric as losses
      from document_lines dl join documents d on d.id = dl.document_id where (${sales}) or (${returns}) group by 1
      union all
      -- as in the profit & loss statement: the bill discount and money-only credit notes come off net sales, the
      -- round-off goes on; delivery / packing / shipping / other charges collected are added to gross profit
      select ${localDay(f, "d.doc_date")}, 0, 0, sum(${SIGN} * (${DISC_EXC} - d.round_off) + ${MONEY_ONLY_AMOUNT}), sum(${SIGN} * ${SALE_CHARGES}), 0, 0, 0
      from documents d where (${sales}) or (${returns}) group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, sum(dl.quantity * rc.unit_cost), 0, 0
      from repair_line_costs rc join document_lines dl on dl.id = rc.document_line_id join documents d on d.id = dl.document_id where ${sales} group by 1
      union all
      select ${localDay(f, COGS_AT)}, 0, 0, 0, 0, sum(-m.quantity * coalesce(m.unit_cost, 0)), 0, 0
      from ${COGS_FROM} where m.type in ('sale', 'sale_return') and ${COGS_LIVE} and ${movesOf(session, f, window(f, COGS_AT))} group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, 0, sum(d.grand_total - d.tax_amount), 0
      from documents d where ${docsOf(session, f, "expense", FINAL)} group by 1
      union all
      select ${localDay(f, "p.paid_at")}, 0, 0, 0, 0, 0, sum(${POINTS_VALUE}), 0
      from payments p join payment_methods pm on pm.id = p.payment_method_id where ${POINTS_USED(session, f)} group by 1
      union all
      select ${localDay(f, "m.moved_at")}, 0, 0, 0, 0, 0, 0, sum(-m.quantity * coalesce(m.unit_cost, 0))
      from stock_movements m where m.type in ('adjustment_out', 'adjustment_in') and ${movesOf(session, f, window(f, "m.moved_at"))} group by 1
      union all
      select ${localDay(f, "d.finalised_at")}, 0, 0, 0, 0, 0, 0, sum(-m.quantity * coalesce(m.unit_cost, 0))
      from stock_movements m join documents d on d.id = m.document_id
      where ${TRANSFER_LOSS(session, f)} group by 1
      union all
      select ${localDay(f, "d.doc_date")}, 0, 0, 0, 0, 0, 0, sum(${DEAD_OUTPUT_COST})
      from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, "production", FINAL)} group by 1)
    select day, sum(invoices)::int as invoices, sum(sales - discount) as net_sales, sum(charges) as charges, sum(cogs) as cogs, sum(sales - discount + charges - cogs) as gross_profit,
      sum(expenses) as expenses, sum(losses) as losses, sum(sales - discount + charges - cogs - expenses - losses) as net_profit
    from x group by day order by day desc`);
  for (const r of rows) { const s = Number(r.net_sales); r.margin = s ? (Number(r.gross_profit) / s) * 100 : null; }
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const netSales = sum("net_sales"), gross = sum("gross_profit"), net = sum("net_profit");
  return {
    columns: [
      { key: "day", label: "Day", kind: "date" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "net_sales", label: "Net sales", kind: "money" },
      { key: "charges", label: "Charges collected", kind: "money" }, { key: "cogs", label: "Cost of goods", kind: "money" }, { key: "gross_profit", label: "Gross profit", kind: "money" }, { key: "margin", label: "Margin", kind: "pct", noTotal: true },
      { key: "expenses", label: "Expenses", kind: "money" }, { key: "losses", label: "Stock losses", kind: "money" }, { key: "net_profit", label: "Net profit", kind: "money" },
    ],
    rows,
    totals: { invoices: String(sum("invoices")), net_sales: n2(netSales), charges: n2(sum("charges")), cogs: n2(sum("cogs")), gross_profit: n2(gross), margin: netSales ? (gross / netSales) * 100 : null, expenses: n2(sum("expenses")), losses: n2(sum("losses")), net_profit: n2(net) },
    kpis: [
      { label: "Net sales", value: n2(netSales) },
      { label: "Gross profit", value: n2(gross), tone: gross >= 0 ? "green" : "red" },
      { label: "Net profit", value: n2(net), tone: net >= 0 ? "green" : "red" },
      { label: "Gross margin", value: String(netSales ? (gross / netSales) * 100 : 0), kind: "pct" },
    ],
    note: "Per local day. Net sales = line values before tax, credit notes and invoice discounts deducted; the round-off is in net sales, and delivery / packing / shipping / other charges billed are added to gross profit; cost of goods is the FIFO cost of the bills dated that day (a bill cancelled or edited later moves its cost with it) plus the outside parts bought for repair jobs; expenses are final expenses dated that day, with the loyalty points used that day. Stock losses = adjustments, stock lost in transfer and the cost of batches with no good output, on the day they happened, so the totals match the profit & loss statement.",
  };
}

export const PROFIT_REPORTS: ReportDef[] = [
  { slug: "profit-loss", title: "Profit & loss", group: "profit", description: "Opening and closing stock, purchases, sales, returns, cost of goods, expenses and stock losses down to net profit — as a statement or by module.", perm: "report.profit_loss", defaultRange: "this_month",
    links: [{ label: "Profit by item", href: "/reports/sales-profit" }, { label: "Expenses", href: "/reports/expenses" }],
    views: [{ value: "statement", label: "Statement", hint: "Stock, trading and overheads down to net profit" }, { value: "module", label: "By module", hint: "Income, costs and net profit of each line of business" }],
    params: async (s) => [{ key: "split", label: "Split shared costs by", views: ["module"], default: plSplitSettings(s.business).split, options: PL_SPLIT_RULES.map((r) => ({ value: r, label: PL_SPLIT_LABELS[r] })) }],
    run: (s, f) => (f.view === "module" ? profitByModule(s, f) : profitLoss(s, f)),
    panel: profitModulePanel },
  { slug: "profit-by-day", title: "Profit by day", group: "profit", description: "One row per day: invoices, net sales, cost of goods, gross profit and margin, expenses and net profit.", perm: "report.profit_loss", defaultRange: "month", run: profitByDay },
];
