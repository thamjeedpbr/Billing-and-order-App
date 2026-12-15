import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope } from "@/lib/reports/sql";
import { docsOf, FINAL, LINE_EXC, DISC_EXC, SALE_CHARGES, MONEY_ONLY_AMOUNT } from "./profit";

/**
 * Z report (modules/reports.md §Profit): the day-end sheet — what was sold, what came off it, what was bought and
 * spent, what is left "in hand", and what was collected by each payment method. Sales, discounts, returns, purchases
 * and expenses use exactly the profit & loss formulas (profit.ts), so net sales and net purchases here match it for
 * the same window; the only extra figure is the line discounts, shown so "item sales" is the value before any discount.
 */

const BILLED = sql`('received', 'partially_received')`;

/** Per-unit line discount (alias `dl`), in the line's own price mode, never more than the price. */
const DISC_UNIT = sql`least(case dl.line_discount_type when 'percentage' then dl.unit_price_before_discount * dl.line_discount_value / 100 when 'fixed' then dl.line_discount_value else 0 end, dl.unit_price_before_discount)`;
/** The line was priced tax-inclusive (documents.ts storedPriceMode): its discounted price is its inc-tax price. */
const INCLUSIVE = sql`abs(greatest(dl.unit_price_before_discount - ${DISC_UNIT}, 0) - dl.unit_price_inc) <= abs(greatest(dl.unit_price_before_discount - ${DISC_UNIT}, 0) - dl.unit_price_exc)`;
/** Line discount before tax: an inclusive price's discount carries the line's tax, so it is taken out. */
export const LINE_DISC_EXC = sql`dl.quantity * (case when ${INCLUSIVE} then ${DISC_UNIT} / (1 + dl.tax_rate / 100) else ${DISC_UNIT} end)`;

async function zReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = session.business!.id;
  const lineSum = (type: string, statuses: SQL, expr: SQL = LINE_EXC) =>
    sql`(select coalesce(sum(${expr}), 0) from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, type, statuses)})`;
  const docSum = (expr: SQL, type: string, statuses: SQL) =>
    sql`(select coalesce(sum(${expr}), 0) from documents d where ${docsOf(session, f, type, statuses)})`;
  const OTHER = sql`coalesce((select sum((o->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(d.other_charges) = 'array' then d.other_charges else '[]'::jsonb end) o), 0)`;
  const [t] = await db.execute<Record<string, string | number>>(sql`
    select
      ${docSum(sql`1`, "sale", FINAL)} as bills,
      ${lineSum("sale", FINAL)} as sales,
      ${lineSum("sale", FINAL, LINE_DISC_EXC)} as line_discounts,
      ${docSum(DISC_EXC, "sale", FINAL)} - ${docSum(DISC_EXC, "sale_return", FINAL)} as discounts,
      ${lineSum("sale_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "sale_return", FINAL)} as sales_returns,
      ${docSum(sql`d.round_off`, "sale", FINAL)} - ${docSum(sql`d.round_off`, "sale_return", FINAL)} as sale_round_off,
      ${docSum(SALE_CHARGES, "sale", FINAL)} - ${docSum(SALE_CHARGES, "sale_return", FINAL)} as sale_charges,
      ${docSum(sql`d.tax_amount`, "sale", FINAL)} - ${docSum(sql`d.tax_amount`, "sale_return", FINAL)} as sale_tax,
      ${lineSum("purchase", BILLED)} as purchases,
      ${docSum(sql`d.shipping_charges + ${OTHER}`, "purchase", BILLED)} as purchase_charges,
      ${docSum(DISC_EXC, "purchase", BILLED)} - ${docSum(DISC_EXC, "purchase_return", FINAL)} as purchase_discounts,
      ${docSum(sql`d.round_off`, "purchase", BILLED)} - ${docSum(sql`d.round_off`, "purchase_return", FINAL)} as purchase_round_off,
      ${lineSum("purchase_return", FINAL)} + ${docSum(MONEY_ONLY_AMOUNT, "purchase_return", FINAL)} as purchase_returns,
      ${docSum(sql`d.grand_total - d.tax_amount`, "expense", FINAL)} as expenses`);
  const v = (k: string) => new Decimal(t?.[k] ?? 0);

  const netSales = v("sales").minus(v("sales_returns")).minus(v("discounts")).plus(v("sale_round_off"));
  const netPurchases = v("purchases").plus(v("purchase_charges")).minus(v("purchase_discounts")).plus(v("purchase_round_off")).minus(v("purchase_returns"));
  const inHand = netSales.plus(v("sale_charges")).minus(netPurchases).minus(v("expenses"));

  // money collected per method: receipts that are real collection, less refunds and change handed back
  const RECEIVED = sql`p.direction = 'in' and not p.is_refund and not p.is_change_return`;
  const GIVEN_BACK = sql`p.direction = 'out' and (p.is_refund or p.is_change_return)`;
  const methods = await db.execute<{ method: string; received: string; given_back: string }>(sql`
    select coalesce(pm.name, 'Other') as method,
      coalesce(sum(p.amount) filter (where ${RECEIVED}), 0) as received,
      coalesce(sum(p.amount) filter (where ${GIVEN_BACK}), 0) as given_back
    from payments p left join payment_methods pm on pm.id = p.payment_method_id
    where p.business_id = ${bid} and p.deleted_at is null and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")}
      and (${RECEIVED} or ${GIVEN_BACK})
    group by 1 order by 2 desc`);
  let collected = new Decimal(0);
  const methodRows: Row[] = methods.map((m) => {
    const net = new Decimal(m.received).minus(m.given_back);
    collected = collected.plus(net);
    return { item: `  ${m.method}`, amount: net.toFixed(2) };
  });

  const rows: Row[] = [
    { item: "SALES", amount: null },
    { item: "Item sales before discounts", amount: v("sales").plus(v("line_discounts")).toFixed(2), _href: "/reports/sales-items" },
    { item: "Line discounts", amount: v("line_discounts").neg().toFixed(2) },
    { item: "Invoice discounts", amount: v("discounts").neg().toFixed(2) },
    { item: "Sales returns", amount: v("sales_returns").neg().toFixed(2), _href: "/reports/sales-returns" },
    { item: "Round-off", amount: v("sale_round_off").toFixed(2) },
    { item: "Net sales", amount: netSales.toFixed(2) },
    { item: "Delivery & other charges", amount: v("sale_charges").toFixed(2) },
    { item: "PURCHASES", amount: null },
    { item: "Purchases", amount: v("purchases").toFixed(2), _href: "/reports/purchase-items" },
    { item: "Purchase charges (shipping, other)", amount: v("purchase_charges").toFixed(2) },
    { item: "Purchase discounts", amount: v("purchase_discounts").neg().toFixed(2) },
    { item: "Purchase round-off", amount: v("purchase_round_off").toFixed(2) },
    { item: "Purchase returns", amount: v("purchase_returns").neg().toFixed(2), _href: "/reports/purchase-returns" },
    { item: "Net purchases", amount: netPurchases.toFixed(2) },
    { item: "EXPENSES", amount: null },
    { item: "Expenses", amount: v("expenses").toFixed(2), _href: "/reports/expenses" },
    { item: "Sales in hand", amount: inHand.toFixed(2) },
    { item: "COLLECTED BY METHOD", amount: null },
    ...(methodRows.length ? methodRows : [{ item: "  No money collected", amount: null }]),
    { item: "Total collected", amount: collected.toFixed(2), _href: "/reports/collection-by-method" },
    { item: "Tax on sales (not in the figures above)", amount: v("sale_tax").toFixed(2), _href: "/reports/tax" },
  ];
  return {
    columns: [{ key: "item", label: "Item", href: "_href" }, { key: "amount", label: "Amount", kind: "money" }],
    rows, totals: null,
    kpis: [
      { label: "Bills", value: String(v("bills").toNumber()), kind: "int" },
      { label: "Net sales", value: netSales.toFixed(2) },
      { label: "Sales in hand", value: inHand.toFixed(2), tone: inHand.gte(0) ? "green" : "red" },
      { label: "Collected", value: collected.toFixed(2), tone: "blue" },
    ],
    note: "All sales, purchase and expense figures are before tax; they match Profit & loss for the same dates. Item sales before discounts = net line sales + line discounts. "
      + "Sales in hand = net sales + delivery & other charges − net purchases − expenses (a cash-style view, not profit, which uses the cost of what was sold). "
      + "Collected by method = money received in the window less refunds and change given back, including tax and old dues collected today.",
  };
}

export const Z_REPORTS: ReportDef[] = [
  { slug: "z-report", title: "Z report", group: "profit", description: "Day-end summary: item sales, discounts, returns, purchases, expenses, sales in hand and money collected by method.",
    perm: "report.profit_loss", defaultRange: "today", ranges: ["today", "yesterday", "week", "this_month", "month", "fy"],
    links: [{ label: "Profit & loss", href: "/reports/profit-loss", perm: "report.profit_loss" }], run: zReport },
];
