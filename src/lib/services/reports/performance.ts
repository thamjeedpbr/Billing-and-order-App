import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { Column, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { NOT_ASSET, REAL_MONEY, window, locScope, pick, optionRows, userName, n2, capRows, dayClock } from "@/lib/reports/sql";
import { previousPeriod, agingBucket } from "@/lib/reports/periods";

/**
 * Reports added for Quikpair parity (modules/reports.md §What is built): sales / purchase performance against the
 * previous period, purchases by payment method, top and recurring expenses, credit ageing per customer and top
 * performers. Same rules as every report: business_id first, final documents only (purchases: received), the user's
 * locations, frozen FIFO cost for profit.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;
const SIGN = sql`(case when d.type in ('sale_return', 'purchase_return') then -1 else 1 end)`;

/** The same filters on another window (the previous period). */
const shifted = (f: ReportFilters, from: string, to: string): ReportFilters => ({ ...f, from, to });
const pct = (cur: Decimal, prev: Decimal) => (prev.abs().lt(0.005) ? null : cur.minus(prev).div(prev.abs()).mul(100).toNumber());
const D = (v: unknown) => new Decimal((v as string | number | null) ?? 0);

function compareRows(metrics: Array<{ metric: string; cur: Decimal; prev: Decimal; kind?: "money" | "int" | "qty" }>): Row[] {
  return metrics.map((m) => ({ metric: m.metric, cur: m.kind === "int" ? m.cur.toNumber() : m.cur.toFixed(2), prev: m.kind === "int" ? m.prev.toNumber() : m.prev.toFixed(2), change: m.cur.minus(m.prev).toFixed(2), change_pct: pct(m.cur, m.prev) }));
}
const COMPARE_COLS = (curLabel: string, prevLabel: string): Column[] => [
  { key: "metric", label: "Measure" }, { key: "cur", label: curLabel, num: true, noTotal: true }, { key: "prev", label: prevLabel, num: true, noTotal: true },
  { key: "change", label: "Change", num: true, noTotal: true }, { key: "change_pct", label: "Change %", kind: "pct", noTotal: true },
];
const tone = (p: number | null, goodUp = true) => (p == null ? "neutral" as const : (p >= 0) === goodUp ? "green" as const : "red" as const);
const pctHint = (p: number | null, prevLabel: string) => (p == null ? `no ${prevLabel.toLowerCase()} figure` : `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toFixed(1)}% vs ${prevLabel.toLowerCase()}`);
function needWindow(f: ReportFilters): ReportResult | null {
  if (f.from && f.to) return null;
  return { columns: [{ key: "metric", label: "Measure" }], rows: [], note: "Pick a date range (not All time) to compare it with the period before." };
}

// ---------------------------------------------------------------- sales performance
async function salesTotals(session: Session, f: ReportFilters) {
  const db = await getDb();
  const [r] = await db.execute<{ gross: string; returns: string; net: string; bills: number; customers: number; qty: string; cogs: string; tax: string; collected: string }>(sql`
    with d as (select d.* from documents d where d.business_id = ${bidOf(session)} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")})
    select coalesce(sum(d.grand_total) filter (where d.type = 'sale'), 0)::text as gross,
      coalesce(sum(d.grand_total) filter (where d.type = 'sale_return'), 0)::text as returns,
      coalesce((select sum(${SIGN} * dl.quantity * dl.unit_price_exc) from document_lines dl join d on d.id = dl.document_id), 0)::text as net,
      count(*) filter (where d.type = 'sale')::int as bills,
      count(distinct d.contact_id) filter (where d.type = 'sale')::int as customers,
      coalesce((select sum(${SIGN} * dl.quantity) from document_lines dl join d on d.id = dl.document_id), 0)::text as qty,
      coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.business_id = ${bidOf(session)} and m.type in ('sale', 'sale_return')
        and m.document_line_id in (select dl.id from document_lines dl join d on d.id = dl.document_id)), 0)::text as cogs,
      coalesce(sum(${SIGN} * d.tax_amount), 0)::text as tax,
      coalesce((select sum(pa.amount) from payment_allocations pa join d on d.id = pa.document_id where d.type = 'sale'), 0)::text as collected
    from d`);
  return r!;
}

async function salesPerformance(session: Session, f: ReportFilters): Promise<ReportResult> {
  const empty = needWindow(f); if (empty) return empty;
  const p = previousPeriod(f.from, f.to, f.range);
  const pf = shifted(f, p.from, p.to);
  if (f.view === "products" || f.view === "customers") return salesCompareBy(session, f, pf, f.view);
  const [c, q] = await Promise.all([salesTotals(session, f), salesTotals(session, pf)]);
  const netC = D(c.net), netQ = D(q.net), billsC = D(c.bills), billsQ = D(q.bills);
  const avgC = billsC.gt(0) ? netC.div(billsC) : D(0), avgQ = billsQ.gt(0) ? netQ.div(billsQ) : D(0);
  const profC = netC.minus(c.cogs), profQ = netQ.minus(q.cogs);
  const rows = compareRows([
    { metric: "Sales (with tax)", cur: D(c.gross), prev: D(q.gross) },
    { metric: "Returns (with tax)", cur: D(c.returns), prev: D(q.returns) },
    { metric: "Net sales (before tax)", cur: netC, prev: netQ },
    { metric: "Tax collected", cur: D(c.tax), prev: D(q.tax) },
    { metric: "Cost of goods (FIFO)", cur: D(c.cogs), prev: D(q.cogs) },
    { metric: "Gross profit", cur: profC, prev: profQ },
    { metric: "Bills", cur: billsC, prev: billsQ, kind: "int" },
    { metric: "Average bill (before tax)", cur: avgC, prev: avgQ },
    { metric: "Customers", cur: D(c.customers), prev: D(q.customers), kind: "int" },
    { metric: "Quantity sold", cur: D(c.qty), prev: D(q.qty), kind: "qty" },
    { metric: "Collected on these bills", cur: D(c.collected), prev: D(q.collected) },
  ]);
  const prevLabel = `${p.from} – ${p.to}`;
  return {
    columns: COMPARE_COLS("This period", "Previous period"), rows, totals: null,
    kpis: [
      { label: "Net sales", value: netC.toFixed(2), hint: pctHint(pct(netC, netQ), "previous period"), tone: tone(pct(netC, netQ)) },
      { label: "Gross profit", value: profC.toFixed(2), hint: pctHint(pct(profC, profQ), "previous period"), tone: tone(pct(profC, profQ)) },
      { label: "Bills", value: String(c.bills), kind: "int", hint: pctHint(pct(billsC, billsQ), "previous period") },
      { label: "Average bill", value: avgC.toFixed(2), hint: pctHint(pct(avgC, avgQ), "previous period") },
    ],
    note: `This period ${f.from} – ${f.to} against the previous period ${prevLabel} (${p.days} days each${f.range === "this_month" ? "; this month so far vs the same days of last month" : ""}). Net sales = line values before tax after returns; profit uses the frozen FIFO cost.`,
  };
}

/** Top products / customers this period with their previous-period figures. */
async function salesCompareBy(session: Session, f: ReportFilters, pf: ReportFilters, by: "products" | "customers"): Promise<ReportResult> {
  const bid = bidOf(session);
  const key = by === "products" ? sql`p.id` : sql`coalesce(c.id, 0)`;
  const name = by === "products" ? sql`max(p.name)` : sql`max(coalesce(case when c.is_default then 'Walk-in customers' else c.display_name end, 'Walk-in customers'))`;
  const href = by === "products" ? sql`'/products/' || p.id` : sql`case when c.id is null then null else '/contacts/' || c.id end`;
  const side = (ff: ReportFilters) => sql`select ${key} as k, sum(${SIGN} * dl.quantity) as qty, sum(${SIGN} * dl.quantity * dl.unit_price_exc) as net
    from document_lines dl join documents d on d.id = dl.document_id join products p on p.id = dl.product_id left join contacts c on c.id = d.contact_id
    where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(ff, "d.doc_date")} and ${locScope(session, ff, "d.location_id")} group by 1`;
  const { rows, truncated, whole } = await capRows(f, sql`
    with cur as (${side(f)}), prev as (${side(pf)})
    select ${name} as name, ${href} as _href, coalesce(cur.qty, 0) as qty, coalesce(cur.net, 0) as net, coalesce(prev.qty, 0) as prev_qty, coalesce(prev.net, 0) as prev_net,
      coalesce(cur.net, 0) - coalesce(prev.net, 0) as change
    from cur full join prev on prev.k = cur.k
    ${by === "products" ? sql`join products p on p.id = coalesce(cur.k, prev.k)` : sql`left join contacts c on c.id = coalesce(cur.k, prev.k)`}
    group by coalesce(cur.k, prev.k), cur.qty, cur.net, prev.qty, prev.net, ${by === "products" ? sql`p.id` : sql`c.id`}
    order by coalesce(cur.net, 0) desc, coalesce(prev.net, 0) desc`, MAX, ["qty", "net", "prev_qty", "prev_net", "change"]);
  for (const r of rows) r.change_pct = pct(D(r.net), D(r.prev_net));
  return {
    columns: [
      { key: "name", label: by === "products" ? "Product" : "Customer", href: "_href" },
      { key: "qty", label: "Qty", kind: "qty" }, { key: "net", label: "Net sales", kind: "money" },
      { key: "prev_qty", label: "Qty (previous)", kind: "qty" }, { key: "prev_net", label: "Net sales (previous)", kind: "money" },
      { key: "change", label: "Change", kind: "money" }, { key: "change_pct", label: "Change %", kind: "pct", noTotal: true },
    ],
    rows, truncated, whole,
    note: `Net sales before tax, returns netted: ${f.from} – ${f.to} against ${pf.from} – ${pf.to}.`,
  };
}

// ---------------------------------------------------------------- purchase performance
const BILLED = sql`('received', 'partially_received')`;
async function purchaseTotals(session: Session, f: ReportFilters) {
  const db = await getDb();
  const [r] = await db.execute<{ gross: string; returns: string; net: string; bills: number; suppliers: number; qty: string; paid: string; due: string }>(sql`
    with d as (select d.* from documents d where d.business_id = ${bidOf(session)} and ((d.type = 'purchase' and d.status in ${BILLED}) or (d.type = 'purchase_return' and d.status = 'final'))
               and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")})
    select coalesce(sum(d.grand_total) filter (where d.type = 'purchase'), 0)::text as gross,
      coalesce(sum(d.grand_total) filter (where d.type = 'purchase_return'), 0)::text as returns,
      coalesce((select sum(${SIGN} * dl.quantity * dl.unit_price_exc) from document_lines dl join d on d.id = dl.document_id), 0)::text as net,
      count(*) filter (where d.type = 'purchase')::int as bills,
      count(distinct d.contact_id) filter (where d.type = 'purchase')::int as suppliers,
      coalesce((select sum(${SIGN} * dl.quantity) from document_lines dl join d on d.id = dl.document_id), 0)::text as qty,
      coalesce(sum(d.paid_total) filter (where d.type = 'purchase'), 0)::text as paid,
      coalesce(sum(greatest(d.grand_total - d.paid_total, 0)) filter (where d.type = 'purchase'), 0)::text as due
    from d`);
  return r!;
}

async function purchasePerformance(session: Session, f: ReportFilters): Promise<ReportResult> {
  const empty = needWindow(f); if (empty) return empty;
  const p = previousPeriod(f.from, f.to, f.range);
  const pf = shifted(f, p.from, p.to);
  if (f.view === "suppliers" || f.view === "products") return purchaseCompareBy(session, f, pf, f.view);
  const [c, q] = await Promise.all([purchaseTotals(session, f), purchaseTotals(session, pf)]);
  const bc = D(c.bills), bq = D(q.bills), nc = D(c.net), nq = D(q.net);
  const rows = compareRows([
    { metric: "Purchases (with tax)", cur: D(c.gross), prev: D(q.gross) },
    { metric: "Purchase returns (with tax)", cur: D(c.returns), prev: D(q.returns) },
    { metric: "Net purchases (before tax)", cur: nc, prev: nq },
    { metric: "Bills", cur: bc, prev: bq, kind: "int" },
    { metric: "Average bill (before tax)", cur: bc.gt(0) ? nc.div(bc) : D(0), prev: bq.gt(0) ? nq.div(bq) : D(0) },
    { metric: "Suppliers", cur: D(c.suppliers), prev: D(q.suppliers), kind: "int" },
    { metric: "Quantity received", cur: D(c.qty), prev: D(q.qty), kind: "qty" },
    { metric: "Paid on these bills", cur: D(c.paid), prev: D(q.paid) },
    { metric: "Still due on these bills", cur: D(c.due), prev: D(q.due) },
  ]);
  return {
    columns: COMPARE_COLS("This period", "Previous period"), rows, totals: null,
    kpis: [
      { label: "Net purchases", value: nc.toFixed(2), hint: pctHint(pct(nc, nq), "previous period"), tone: tone(pct(nc, nq), false) },
      { label: "Bills", value: String(c.bills), kind: "int", hint: pctHint(pct(bc, bq), "previous period") },
      { label: "Suppliers", value: String(c.suppliers), kind: "int" },
      { label: "Still due", value: D(c.due).toFixed(2), tone: D(c.due).gt(0.005) ? "amber" : "neutral" },
    ],
    note: `Received purchase bills ${f.from} – ${f.to} against ${p.from} – ${p.to} (${p.days} days each). Net = line values before tax after purchase returns.`,
  };
}

async function purchaseCompareBy(session: Session, f: ReportFilters, pf: ReportFilters, by: "suppliers" | "products"): Promise<ReportResult> {
  const bid = bidOf(session);
  const key = by === "products" ? sql`dl.product_id` : sql`coalesce(d.contact_id, 0)`;
  const side = (ff: ReportFilters) => sql`select ${key} as k, sum(${SIGN} * dl.quantity) as qty, sum(${SIGN} * dl.quantity * dl.unit_price_exc) as net
    from document_lines dl join documents d on d.id = dl.document_id
    where d.business_id = ${bid} and ((d.type = 'purchase' and d.status in ${BILLED}) or (d.type = 'purchase_return' and d.status = 'final')) and ${window(ff, "d.doc_date")} and ${locScope(session, ff, "d.location_id")} group by 1`;
  const { rows, truncated, whole } = await capRows(f, sql`
    with cur as (${side(f)}), prev as (${side(pf)}), k as (select coalesce(cur.k, prev.k) as k, cur.qty, cur.net, prev.qty as prev_qty, prev.net as prev_net from cur full join prev on prev.k = cur.k)
    select ${by === "products" ? sql`p.name as name, '/products/' || p.id as _href` : sql`coalesce(c.display_name, 'No supplier') as name, case when c.id is null then null else '/contacts/' || c.id end as _href`},
      coalesce(k.qty, 0) as qty, coalesce(k.net, 0) as net, coalesce(k.prev_qty, 0) as prev_qty, coalesce(k.prev_net, 0) as prev_net, coalesce(k.net, 0) - coalesce(k.prev_net, 0) as change
    from k ${by === "products" ? sql`join products p on p.id = k.k` : sql`left join contacts c on c.id = k.k`}
    order by coalesce(k.net, 0) desc`, MAX, ["qty", "net", "prev_qty", "prev_net", "change"]);
  for (const r of rows) r.change_pct = pct(D(r.net), D(r.prev_net));
  return {
    columns: [
      { key: "name", label: by === "products" ? "Product" : "Supplier", href: "_href" },
      { key: "qty", label: "Qty", kind: "qty" }, { key: "net", label: "Net purchases", kind: "money" },
      { key: "prev_qty", label: "Qty (previous)", kind: "qty" }, { key: "prev_net", label: "Net purchases (previous)", kind: "money" },
      { key: "change", label: "Change", kind: "money" }, { key: "change_pct", label: "Change %", kind: "pct", noTotal: true },
    ],
    rows: rows, truncated, whole,
    note: `Net purchases before tax, purchase returns netted: ${f.from} – ${f.to} against ${pf.from} – ${pf.to}.`,
  };
}

// ---------------------------------------------------------------- purchases by payment method
async function purchasesByMethod(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const rows = await db.execute<Row>(sql`
    select coalesce(pm.name, 'Other') as method, coalesce(pa_acc.name, '—') as account,
      count(distinct p.id)::int as payments, count(distinct pa.document_id)::int as bills, sum(pa.amount) as amount
    from payment_allocations pa
    join payments p on p.id = pa.payment_id
    join documents d on d.id = pa.document_id
    left join payment_methods pm on pm.id = p.payment_method_id
    left join payment_accounts pa_acc on pa_acc.id = p.account_id
    where d.business_id = ${bid} and d.type = 'purchase' and d.status in ${BILLED} and p.deleted_at is null and p.direction = 'out'
      and ${window(f, "p.paid_at")} and ${locScope(session, f, "d.location_id")}
    group by 1, 2 order by amount desc`);
  const total = rows.reduce((a, r) => a.plus(D(r.amount)), D(0));
  for (const r of rows) r.share = total.gt(0) ? D(r.amount).div(total).mul(100).toNumber() : null;
  // what the purchases billed in the window still owe (credit from the supplier)
  const [due] = await db.execute<{ due: string; bills: number }>(sql`select coalesce(sum(greatest(d.grand_total - d.paid_total, 0)), 0)::text as due, count(*) filter (where d.grand_total - d.paid_total > 0.005)::int as bills
    from documents d where d.business_id = ${bid} and d.type = 'purchase' and d.status in ${BILLED} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`);
  const top = rows[0];
  return {
    columns: [
      { key: "method", label: "Paid by" }, { key: "account", label: "Account" }, { key: "payments", label: "Payments", kind: "int" }, { key: "bills", label: "Bills", kind: "int" },
      { key: "amount", label: "Amount", kind: "money" }, { key: "share", label: "Share", kind: "pct", noTotal: true },
    ],
    rows,
    kpis: [
      { label: "Paid to suppliers", value: total.toFixed(2), hint: "against purchase bills" },
      ...(top ? [{ label: "Most used", value: String(top.method), kind: "text" as const, hint: `${n2(top.amount)} · ${Number(top.share ?? 0).toFixed(1)}%` }] : []),
      { label: "Still on credit", value: D(due?.due).toFixed(2), hint: `${due?.bills ?? 0} bills of this period not fully paid`, tone: D(due?.due).gt(0.005) ? "amber" : "neutral" },
    ],
    note: "Money paid out against received purchase bills, by when it was paid and how. Payments not set against a bill (supplier advances) are not here — see Payments. Still on credit = what the bills dated in this period still owe.",
  };
}

// ---------------------------------------------------------------- top expenses
async function topExpenses(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const limit = Number(pick(f.params.limit, ["10", "25", "50", "100"] as const, "10"));
  const cat = Number(f.params.category) || null;
  const rows = await db.execute<Row>(sql`
    select d.id, d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/expenses/' || d.id as _href, coalesce(ec.name, 'Uncategorised') as category,
      c.display_name as contact, d.notes, d.grand_total, d.paid_total, d.payment_status, ${userName("u")} as by_user
    from documents d left join expense_categories ec on ec.id = d.expense_category_id left join contacts c on c.id = d.contact_id left join users u on u.id = d.created_by
    where d.business_id = ${bidOf(session)} and d.type = 'expense' and d.status = 'final' and ${NOT_ASSET} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
      ${cat ? sql`and d.expense_category_id = ${cat}` : sql``}
    order by d.grand_total desc, d.doc_date desc limit ${limit}`);
  const [all] = await db.execute<{ total: string; n: number }>(sql`select coalesce(sum(d.grand_total), 0)::text as total, count(*)::int as n from documents d
    where d.business_id = ${bidOf(session)} and d.type = 'expense' and d.status = 'final' and ${NOT_ASSET} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")} ${cat ? sql`and d.expense_category_id = ${cat}` : sql``}`);
  const total = D(all?.total), topSum = rows.reduce((a, r) => a.plus(D(r.grand_total)), D(0));
  rows.forEach((r, i) => { r.rank = i + 1; r.share = total.gt(0) ? D(r.grand_total).div(total).mul(100).toNumber() : null; });
  return {
    columns: [
      { key: "rank", label: "#", kind: "int", noTotal: true }, { key: "doc_date", label: "Date", kind: "date" }, { key: "doc_no", label: "No", kind: "mono", href: "_href" },
      { key: "category", label: "Category" }, { key: "contact", label: "Paid to" }, { key: "notes", label: "Notes" },
      { key: "grand_total", label: "Amount", kind: "money" }, { key: "share", label: "Share of all", kind: "pct", noTotal: true }, { key: "paid_total", label: "Paid", kind: "money" }, { key: "payment_status", label: "Payment" }, { key: "by_user", label: "By" },
    ],
    rows,
    kpis: [
      { label: `Top ${rows.length}`, value: topSum.toFixed(2), hint: total.gt(0) ? `${topSum.div(total).mul(100).toFixed(1)}% of all expenses` : undefined },
      { label: "All expenses", value: total.toFixed(2), hint: `${all?.n ?? 0} expenses` },
    ],
    note: "The largest booked expenses in the window (inclusive of tax), biggest first.",
  };
}

// ---------------------------------------------------------------- recurring expenses
async function recurringExpenses(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const minMonths = Number(pick(f.params.minMonths, ["2", "3", "4", "6"] as const, "3"));
  const rows = await db.execute<Row>(sql`
    with e as (
      select d.id, d.grand_total, d.doc_date, coalesce(d.expense_category_id, 0) as cat_id, coalesce(d.contact_id, 0) as contact_id,
        to_char(${dayClock(f, "d.doc_date")}, 'YYYY-MM') as month, extract(day from ${dayClock(f, "d.doc_date")})::int as dom
      from documents d where d.business_id = ${bidOf(session)} and d.type = 'expense' and d.status = 'final' and ${NOT_ASSET} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")})
    select coalesce(ec.name, 'Uncategorised') as category, coalesce(c.display_name, '—') as contact,
      case when e.contact_id = 0 then null else '/contacts/' || e.contact_id end as _chref,
      count(distinct e.month)::int as months, count(*)::int as expenses, sum(e.grand_total) as total,
      sum(e.grand_total) / count(distinct e.month) as per_month, min(e.grand_total) as min_amount, max(e.grand_total) as max_amount,
      percentile_disc(0.5) within group (order by e.dom) as usual_day, max(e.doc_date) as last_at,
      (max(e.doc_date) + interval '1 month') as next_due
    from e left join expense_categories ec on ec.id = nullif(e.cat_id, 0) left join contacts c on c.id = nullif(e.contact_id, 0)
    group by e.cat_id, e.contact_id, ec.name, c.display_name
    having count(distinct e.month) >= ${minMonths}
    order by per_month desc limit ${MAX}`);
  const monthly = rows.reduce((a, r) => a.plus(D(r.per_month)), D(0));
  for (const r of rows) r.steady = D(r.max_amount).minus(D(r.min_amount)).lte(D(r.per_month).mul(0.1)) ? "Same amount" : "Varies";
  return {
    columns: [
      { key: "category", label: "Category" }, { key: "contact", label: "Paid to", href: "_chref" }, { key: "months", label: "Months seen", kind: "int", noTotal: true },
      { key: "expenses", label: "Expenses", kind: "int" }, { key: "per_month", label: "Per month (avg)", kind: "money" }, { key: "steady", label: "Amount" },
      { key: "min_amount", label: "Lowest", kind: "money", noTotal: true }, { key: "max_amount", label: "Highest", kind: "money", noTotal: true },
      { key: "usual_day", label: "Usual day", kind: "int", noTotal: true }, { key: "last_at", label: "Last paid", kind: "date" }, { key: "next_due", label: "Next expected", kind: "date" }, { key: "total", label: "Total", kind: "money" },
    ],
    rows,
    kpis: [
      { label: "Recurring items", value: String(rows.length), kind: "int" },
      { label: "Per month", value: monthly.toFixed(2), hint: "average of the recurring items" },
      { label: "Per year (estimate)", value: monthly.mul(12).toFixed(2) },
    ],
    note: `Expenses to the same payee in the same category that came back in at least ${minMonths} different months of the window — rent, salaries, subscriptions, utilities. Use a long window (This FY) to find them.`,
  };
}

// ---------------------------------------------------------------- credit ageing
async function creditAging(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const group = Number(f.params.group) || null;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    with open_docs as (
      select d.contact_id, d.grand_total - d.paid_total as due, ((now() at time zone ${f.tz})::date - (d.doc_date at time zone ${f.tz})::date) as age, (d.doc_date at time zone ${f.tz})::date as day
      from documents d where d.business_id = ${bid} and d.type = 'sale' and d.status = 'final' and d.grand_total - d.paid_total > 0.005 and ${locScope(session, f, "d.location_id")})
    select c.id, c.display_name as name, '/contacts/' || c.id as _href, c.mobile, g.name as grp, c.credit_limit,
      count(*)::int as bills, min(o.day)::text as oldest, max(o.age)::int as oldest_days,
      coalesce(sum(o.due) filter (where o.age <= 30), 0) as b0,
      coalesce(sum(o.due) filter (where o.age between 31 and 60), 0) as b1,
      coalesce(sum(o.due) filter (where o.age between 61 and 90), 0) as b2,
      coalesce(sum(o.due) filter (where o.age > 90), 0) as b3,
      sum(o.due) as total
    from open_docs o join contacts c on c.id = o.contact_id left join customer_groups g on g.id = c.customer_group_id
    where not c.is_default ${group ? sql`and c.customer_group_id = ${group}` : sql``}
    group by c.id, c.display_name, c.mobile, g.name, c.credit_limit
    order by total desc, c.display_name`, MAX, ["bills", "b0", "b1", "b2", "b3", "total", "credit_limit"]);
  const overBy = (r: Row) => { const lim = r.credit_limit == null ? null : D(r.credit_limit); return lim && lim.gt(0) && D(r.total).gt(lim) ? D(r.total).minus(lim).toFixed(2) : null; };
  for (const r of rows) { r.over_limit = overBy(r); r.bucket = agingBucket(Number(r.oldest_days)).label; }
  const over = all.filter((r) => overBy(r)).length;
  const sum = (k: string) => all.reduce((a, r) => a.plus(D(r[k])), D(0));
  const t = { b0: sum("b0"), b1: sum("b1"), b2: sum("b2"), b3: sum("b3"), total: sum("total") };
  return {
    columns: [
      { key: "name", label: "Customer", href: "_href" }, { key: "grp", label: "Group" }, { key: "mobile", label: "Mobile", kind: "mono" },
      { key: "bills", label: "Open bills", kind: "int" }, { key: "oldest", label: "Oldest bill", kind: "date" }, { key: "bucket", label: "Oldest in" },
      { key: "b0", label: "0–30 days", kind: "money" }, { key: "b1", label: "31–60 days", kind: "money" }, { key: "b2", label: "61–90 days", kind: "money" }, { key: "b3", label: "90+ days", kind: "money" },
      { key: "total", label: "Total due", kind: "money" }, { key: "credit_limit", label: "Credit limit", kind: "money", noTotal: true }, { key: "over_limit", label: "Over limit by", kind: "money" },
    ],
    rows, truncated, whole,
    totals: { name: "Total", bills: all.reduce((a, r) => a + Number(r.bills), 0), b0: t.b0.toFixed(2), b1: t.b1.toFixed(2), b2: t.b2.toFixed(2), b3: t.b3.toFixed(2), total: t.total.toFixed(2) },
    kpis: [
      { label: "Customers on credit", value: String(all.length), kind: "int" },
      { label: "Total due", value: t.total.toFixed(2), tone: t.total.gt(0.005) ? "red" : "neutral" },
      { label: "0–30", value: t.b0.toFixed(2) }, { label: "31–60", value: t.b1.toFixed(2), tone: t.b1.gt(0.005) ? "amber" : "neutral" },
      { label: "61–90", value: t.b2.toFixed(2), tone: t.b2.gt(0.005) ? "amber" : "neutral" }, { label: "90+", value: t.b3.toFixed(2), tone: t.b3.gt(0.005) ? "red" : "neutral" },
      { label: "Over credit limit", value: String(over), kind: "int", tone: over ? "red" : "neutral" },
    ],
    note: "What each customer still owes on billed invoices, by how many days ago the bill was made (as of today). Walk-in sales are left out. For buckets by due date, see Receivables ageing.",
  };
}

// ---------------------------------------------------------------- top performers
async function topPerformers(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const by = pick(f.params.rank, ["net", "profit", "bills", "collected"] as const, "net");
  const rows = await db.execute<Row>(sql`
    with d as (select d.* from documents d where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}),
    l as (select coalesce(d.commission_agent_id, d.created_by) as uid, d.id, d.type, dl.id as line_id, ${SIGN} * dl.quantity * dl.unit_price_exc as net from document_lines dl join d on d.id = dl.document_id),
    s as (select uid, count(distinct id) filter (where type = 'sale')::int as bills, count(distinct id) filter (where type = 'sale_return')::int as returns, sum(net) as net,
            sum(net) - coalesce(sum((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.business_id = ${bid} and m.document_line_id = l.line_id and m.type in ('sale', 'sale_return'))), 0) as profit
          from l group by uid),
    col as (select p.created_by as uid, sum(p.amount) as collected from payments p where p.business_id = ${bid} and p.direction = 'in' and p.deleted_at is null and ${REAL_MONEY} and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")} group by 1),
    com as (select user_id as uid, sum(amount) as commission from commission_entries where business_id = ${bid} and ${f.from ? sql`entry_date >= ${f.from}::date` : sql`true`} and ${f.to ? sql`entry_date <= ${f.to}::date` : sql`true`} group by 1)
    select u.id, ${userName("u")} as name, coalesce(s.bills, 0) as bills, coalesce(s.returns, 0) as returns, coalesce(s.net, 0) as net, coalesce(s.profit, 0) as profit,
      case when coalesce(s.bills, 0) > 0 then s.net / s.bills end as avg_bill, coalesce(col.collected, 0) as collected, coalesce(com.commission, 0) as commission
    from users u left join s on s.uid = u.id left join col on col.uid = u.id left join com on com.uid = u.id
    where u.business_id = ${bid} and (s.uid is not null or col.uid is not null or com.uid is not null)
    order by ${sql.raw(by === "bills" ? "bills" : by === "profit" ? "profit" : by === "collected" ? "collected" : "net")} desc, name limit ${MAX}`);
  const total = rows.reduce((a, r) => a.plus(D(r.net)), D(0));
  rows.forEach((r, i) => { r.rank = i + 1; r.share = total.gt(0) ? D(r.net).div(total).mul(100).toNumber() : null; });
  const top = rows[0];
  return {
    columns: [
      { key: "rank", label: "#", kind: "int", noTotal: true }, { key: "name", label: "Staff" }, { key: "bills", label: "Bills", kind: "int" }, { key: "returns", label: "Returns", kind: "int" },
      { key: "net", label: "Net sales", kind: "money" }, { key: "share", label: "Share", kind: "pct", noTotal: true }, { key: "avg_bill", label: "Average bill", kind: "money", noTotal: true },
      { key: "profit", label: "Gross profit", kind: "money" }, { key: "collected", label: "Money collected", kind: "money" }, { key: "commission", label: "Commission earned", kind: "money" },
    ],
    rows,
    kpis: [
      ...(top ? [{ label: "Top performer", value: String(top.name), kind: "text" as const, hint: `${n2(top.net)} net sales` }] : []),
      { label: "Staff selling", value: String(rows.filter((r) => Number(r.bills) > 0).length), kind: "int" },
      { label: "Net sales", value: total.toFixed(2) },
    ],
    note: "Sales count for the bill's sales agent when one was picked, else for who billed it; net = before tax, returns netted; profit on the frozen FIFO cost. Money collected = payments each person took in the window; commission = their commission ledger in the window.",
  };
}

const LIMIT_PARAM = { key: "limit", label: "Show", options: [{ value: "10", label: "Top 10" }, { value: "25", label: "Top 25" }, { value: "50", label: "Top 50" }, { value: "100", label: "Top 100" }], default: "10" };

export const PERFORMANCE_REPORTS: Record<"sales" | "purchases" | "expenses" | "contacts", ReportDef[]> = {
  sales: [
    { slug: "sales-performance", title: "Sales performance", group: "sales", description: "Net sales, profit, bills, average bill and customers against the previous period of the same length.", perm: "report.sales", defaultRange: "this_month",
      views: [{ value: "summary", label: "Summary", hint: "This period vs the previous one" }, { value: "products", label: "By product", hint: "Each product, both periods" }, { value: "customers", label: "By customer", hint: "Each customer, both periods" }],
      run: salesPerformance },
    { slug: "top-performers", title: "Top performers", group: "sales", description: "Staff ranked by sales: bills, net sales, profit, money collected and commission earned.", perm: "report.sales", defaultRange: "this_month",
      params: async () => [{ key: "rank", label: "Rank by", options: [{ value: "net", label: "Net sales" }, { value: "profit", label: "Gross profit" }, { value: "bills", label: "Bills" }, { value: "collected", label: "Money collected" }], default: "net" }],
      links: [{ label: "Commissions", href: "/commissions", perm: "commissions.view_all" }], run: topPerformers },
  ],
  purchases: [
    { slug: "purchase-performance", title: "Purchase performance", group: "purchases", description: "Net purchases, bills, suppliers and what is still due against the previous period of the same length.", perm: "report.purchases", defaultRange: "this_month",
      views: [{ value: "summary", label: "Summary", hint: "This period vs the previous one" }, { value: "suppliers", label: "By supplier", hint: "Each supplier, both periods" }, { value: "products", label: "By product", hint: "Each product, both periods" }],
      run: purchasePerformance },
    { slug: "purchases-by-method", title: "Purchases by payment method", group: "purchases", description: "How purchase bills were paid — cash, bank, UPI, cheque — and what is still on credit.", perm: "report.purchases", defaultRange: "this_month", run: purchasesByMethod },
  ],
  expenses: [
    { slug: "top-expenses", title: "Top expenses", group: "expenses", description: "The largest expenses in the period, with their share of all spending.", perm: "report.expenses", defaultRange: "this_month",
      params: async (s) => [LIMIT_PARAM, { key: "category", label: "Category", options: await optionRows(s, "expense_categories"), any: "All categories" }], run: topExpenses },
    { slug: "recurring-expenses", title: "Recurring expenses", group: "expenses", description: "Same payee and category coming back month after month: rent, salaries, bills — per month and per year.", perm: "report.expenses", defaultRange: "fy",
      params: async () => [{ key: "minMonths", label: "Seen in at least", options: [{ value: "2", label: "2 months" }, { value: "3", label: "3 months" }, { value: "4", label: "4 months" }, { value: "6", label: "6 months" }], default: "3" }], run: recurringExpenses },
  ],
  contacts: [
    { slug: "credit-aging", title: "Credit ageing", group: "contacts", description: "Each customer's unpaid bills in 0–30, 31–60, 61–90 and 90+ day buckets, with their credit limit.", perm: "report.ageing_receivable", dated: false,
      params: async (s) => [{ key: "group", label: "Customer group", options: await optionRows(s, "customer_groups"), any: "All groups" }],
      links: [{ label: "Receivables ageing (by due date)", href: "/reports/receivables-ageing" }], run: creditAging },
  ],
};
