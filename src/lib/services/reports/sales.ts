import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { NOT_ASSET, REAL_MONEY, window, localDay, locScope, pick, optionRows, userName, n2, capRows, dayDate } from "@/lib/reports/sql";
import { can } from "@/lib/auth/session";
import { agentFilterOptions } from "@/lib/services/commissions";
import { DISC_EXC } from "./profit";

/**
 * Sales reports (modules/reports.md §Sales). Every figure comes from final documents; returns are netted where a
 * report says so. Revenue "exc" = Σ qty × unit_price_exc (before tax, after discounts); COGS = the frozen cost on the
 * stock movements the sale consumed, so profit never reads the latest purchase price (docs/06 §4).
 */

const bidOf = (s: Session) => s.business!.id;

/** Final sales (and returns when `withReturns`) inside the window and the user's locations. */
function docWhere(session: Session, f: ReportFilters, withReturns: boolean): SQL {
  return sql`d.business_id = ${bidOf(session)} and d.type in ${withReturns ? sql`('sale', 'sale_return')` : sql`('sale')`} and d.status = 'final'
    and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
}
const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
const LINE_DISCOUNT = sql`(case dl.line_discount_type when 'percentage' then dl.unit_price_before_discount * dl.line_discount_value / 100 when 'fixed' then dl.line_discount_value else 0 end) * dl.quantity`;

/** How a line-level report is grouped: key, label, link. All joins below are always present so any group works. */
const GROUPS = {
  product:   { label: "Product",   key: sql`p.id`,   name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
  variation: { label: "Variation", key: sql`v.id`,   name: sql`p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end`, href: sql`'/products/' || p.id`, col: "Variation" },
  category:  { label: "Category",  key: sql`coalesce(cat.id, 0)`, name: sql`coalesce(cat.name, 'Uncategorised')`, href: sql`null`, col: "Category" },
  brand:     { label: "Brand",     key: sql`coalesce(b.id, 0)`,   name: sql`coalesce(b.name, 'No brand')`, href: sql`null`, col: "Brand" },
  customer:  { label: "Customer",  key: sql`coalesce(c.id, 0)`,   name: sql`coalesce(c.display_name, 'Walk-in')`, href: sql`'/contacts/' || c.id`, col: "Customer" },
  invoice:   { label: "Invoice",   key: sql`d.id`,   name: sql`coalesce(d.doc_no, '#' || d.id)`, href: sql`'/sales/' || d.id`, col: "Invoice" },
  location:  { label: "Location",  key: sql`coalesce(l.id, 0)`,   name: sql`coalesce(l.name, '—')`, href: sql`null`, col: "Location" },
  user:      { label: "Sold by",   key: sql`d.created_by`, name: userName("u"), href: sql`null`, col: "Sold by" },
  agent:     { label: "Sales agent", key: sql`coalesce(ag.id, 0)`, name: sql`coalesce(${userName("ag")}, 'No agent')`, href: sql`null`, col: "Sales agent" },
  day:       { label: "Day",       key: sql`(d.doc_date at time zone 'TZ')::date`, name: sql`(d.doc_date at time zone 'TZ')::date::text`, href: sql`null`, col: "Day" },
} as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];
/** Grouping by agent only where the shop has the commissions module. */
const groupOptions = (s: Session, keys: readonly GroupKey[]) => keys.filter((k) => k !== "agent" || s.business!.enabledModules?.commissions).map((k) => ({ value: k, label: GROUPS[k].label }));

function groupExprs(g: GroupKey, f: ReportFilters) {
  const G = GROUPS[g];
  if (g !== "day") return G;
  const day = dayDate(f, "d.doc_date");
  return { ...G, key: day, name: sql`${day}::text` };
}

const LINE_JOINS = sql`
  from document_lines dl
  join documents d on d.id = dl.document_id
  join products p on p.id = dl.product_id
  join variations v on v.id = dl.variation_id
  left join categories cat on cat.id = p.category_id
  left join brands b on b.id = p.brand_id
  left join contacts c on c.id = d.contact_id
  left join locations l on l.id = d.location_id
  left join users u on u.id = d.created_by
  -- a return counts for the agent of the bill it is for
  left join documents rb on rb.id = d.parent_id and d.type = 'sale_return'
  left join users ag on ag.id = coalesce(d.commission_agent_id, rb.commission_agent_id)`;

/**
 * The bill-level discount (an invoice / credit-note discount, never folded into line prices — documents.ts) shared out
 * over the bill's lines by their value before tax, so item-wise figures add up to the bills and to the profit & loss
 * (reports/profit.ts DISC_EXC). Join after LINE_JOINS; `bd` is null on a bill with no discount.
 *  - DISC_EXC_LINE: the line's share of the discount before tax (what comes off revenue)
 *  - DISC_GROSS_LINE: its share of the whole discount (what comes off the line's total; the difference is tax not charged)
 */
const BILL_DISC = (session: Session, f: ReportFilters, withReturns: boolean) => sql`
  left join (select d.id, ${DISC_EXC} as exc, d.discount_amount as gross,
      (select sum(x.quantity * x.unit_price_exc) from document_lines x where x.document_id = d.id) as base
    from documents d where ${docWhere(session, f, withReturns)} and d.discount_amount > 0) bd on bd.id = d.id`;
const SHARE = sql`coalesce(dl.quantity * dl.unit_price_exc / nullif(bd.base, 0), 0)`;
const DISC_EXC_LINE = sql`(coalesce(bd.exc, 0) * ${SHARE})`;
const DISC_GROSS_LINE = sql`(coalesce(bd.gross, 0) * ${SHARE})`;

const MAX = 2000;

// ---------------------------------------------------------------- invoice-wise / item-wise
/** The agent picked in a filter: one person, `none` = bills without an agent, else everything. */
const agentWhere = (v: string | undefined) => (v === "none" ? sql`and d.commission_agent_id is null` : Number(v) ? sql`and d.commission_agent_id = ${Number(v)}` : sql``);
const agentParam = async (s: Session, any: string) => { const a = await agentFilterOptions(s); return a.length ? [{ key: "agent", label: "Sales agent", options: [...a.map((u) => ({ value: String(u.id), label: u.name })), { value: "none", label: "No agent" }], any }] : []; };

/** Header filters shared by both views of the sales report (status, payment, source, customer group, user). */
function invoiceWhere(session: Session, f: ReportFilters): { where: SQL; status: "final" | "cancelled" | "draft" } {
  const status = pick(f.params.status, ["final", "cancelled", "draft"] as const, "final");
  const pay = f.params.paymentStatus, group = Number(f.params.customerGroup) || null, user = Number(f.params.user) || null, source = f.params.source, agent = f.params.agent;
  return { status, where: sql`d.business_id = ${bidOf(session)} and d.type = 'sale' and d.status = ${status}
      and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
      ${pay === "paid" || pay === "partial" || pay === "due" ? sql`and d.payment_status = ${pay}` : sql``}
      ${group ? sql`and coalesce(d.customer_group_id, c.customer_group_id) = ${group}` : sql``}
      ${user ? sql`and d.created_by = ${user}` : sql``}
      ${agentWhere(agent)}
      ${source === "pos" || source === "invoice" ? sql`and d.sub_type = ${source}` : sql``}` };
}

async function salesReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  if (f.view === "items") return salesItemLines(session, f);
  const { where, status } = invoiceWhere(session, f);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.id, d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/sales/' || d.id as _href,
      coalesce(c.display_name, 'Walk-in') as customer, '/contacts/' || c.id as _chref, l.name as location,
      case d.sub_type when 'pos' then 'POS' when 'invoice' then 'Invoice' else coalesce(d.sub_type, '') end as source,
      d.payment_status, d.subtotal, d.discount_amount, d.tax_amount, d.grand_total, d.paid_total,
      (d.grand_total - d.paid_total) as due,
      (select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
        where pa.document_id = d.id and p.deleted_at is null) as methods,
      ${userName("u")} as sold_by, ${userName("ag")} as agent
    from documents d
    left join contacts c on c.id = d.contact_id
    left join locations l on l.id = d.location_id
    left join users u on u.id = d.created_by
    left join users ag on ag.id = d.commission_agent_id
    where ${where}
    order by d.doc_date desc, d.id desc`, MAX, ["subtotal", "discount_amount", "tax_amount", "grand_total", "paid_total", "due"]);
  const total = all.reduce((a, r) => a + Number(r.grand_total), 0), paid = all.reduce((a, r) => a + Number(r.paid_total), 0);
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Invoice", kind: "mono", href: "_href" }, { key: "customer", label: "Customer", href: "_chref" },
      { key: "location", label: "Location" }, { key: "source", label: "Source" }, { key: "payment_status", label: "Payment" },
      { key: "subtotal", label: "Subtotal", kind: "money" }, { key: "discount_amount", label: "Discount", kind: "money" }, { key: "tax_amount", label: "Tax", kind: "money" },
      { key: "grand_total", label: "Total", kind: "money" }, { key: "paid_total", label: "Paid", kind: "money" }, { key: "due", label: "Due", kind: "money" },
      { key: "methods", label: "Paid by" }, { key: "sold_by", label: "Sold by" }, ...(session.business!.enabledModules?.commissions ? [{ key: "agent", label: "Sales agent" }] : []),
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Invoices", value: String(all.length), kind: "int" },
      { label: "Sold", value: n2(total) },
      { label: "Collected", value: n2(paid), tone: "green" },
      { label: "Due", value: n2(total - paid), tone: total - paid > 0.005 ? "red" : "neutral" },
    ],
    note: status === "final" ? "Final invoices in the window. Due = invoice total − what has been allocated to it; advances held for the customer are not netted here." : `${status[0]!.toUpperCase() + status.slice(1)} invoices only.`,
  };
}

/** Item name as printed on the bill: product, plus the variation unless it is the default one. */
const ITEM_NAME = sql`p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end`;
/** Free-text match on item name, SKU or the line's own description. */
function itemSearch(q: string): SQL {
  if (!q) return sql``;
  const like = `%${q}%`;
  return sql`and (p.name ilike ${like} or v.name ilike ${like} or v.sku ilike ${like} or p.sku ilike ${like} or dl.description ilike ${like})`;
}
const LINE_MAX = 5000;

/** One row per invoice line — every item sold, with its invoice, without opening each invoice. */
async function salesItemLines(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { where, status } = invoiceWhere(session, f);
  const cat = Number(f.params.category) || null;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/sales/' || d.id as _href, d.id as doc_id,
      coalesce(c.display_name, 'Walk-in') as customer, '/contacts/' || c.id as _chref, l.name as location,
      ${ITEM_NAME} as item, '/products/' || p.id as _phref, coalesce(v.sku, p.sku) as sku, cat.name as category, b.name as brand,
      dl.quantity as qty, un.short_name as unit, dl.unit_price_before_discount as rate,
      ${LINE_DISCOUNT} as discount, dl.quantity * dl.unit_price_exc as net, dl.tax_rate, dl.quantity * dl.unit_tax as tax, dl.line_total as total,
      ${userName("u")} as sold_by
    ${LINE_JOINS}
    left join units un on un.id = dl.unit_id
    where ${where} ${cat ? sql`and p.category_id = ${cat}` : sql``} ${itemSearch(f.q)}
    order by d.doc_date desc, d.id desc, dl.line_no`, LINE_MAX, ["qty", "discount", "net", "tax", "total", "doc_id", "item"]);
  const sum = (k: string) => all.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Invoice", kind: "mono", href: "_href" }, { key: "customer", label: "Customer", href: "_chref" },
      { key: "item", label: "Item", href: "_phref" }, { key: "sku", label: "SKU", kind: "mono" }, { key: "category", label: "Category" }, { key: "brand", label: "Brand" },
      { key: "qty", label: "Qty", kind: "qty" }, { key: "unit", label: "Unit" }, { key: "rate", label: "Rate", kind: "money", noTotal: true },
      { key: "discount", label: "Discount", kind: "money" }, { key: "net", label: "Net of tax", kind: "money" }, { key: "tax_rate", label: "Tax %", kind: "pct", noTotal: true },
      { key: "tax", label: "Tax", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "location", label: "Location" }, { key: "sold_by", label: "Sold by" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Invoices", value: String(new Set(all.map((r) => r.doc_id)).size), kind: "int" },
      { label: "Line items", value: String(all.length), kind: "int", hint: `${new Set(all.map((r) => r.item)).size} different items` },
      { label: "Net of tax", value: n2(sum("net")) },
      { label: "Tax", value: n2(sum("tax")) },
      { label: "Total", value: n2(sum("total")), tone: "green" },
    ],
    note: `Every line of ${status === "final" ? "final" : status} invoices in the window, newest first. Rate is the unit price before discount; Net = qty × price after discount, before tax; Total includes tax. Invoice-level discounts and charges are not spread over lines.`,
  };
}

// ---------------------------------------------------------------- by item / grouped
async function salesByItem(session: Session, f: ReportFilters): Promise<ReportResult> {
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  const net = f.params.returns !== "exclude";
  const cat = Number(f.params.category) || null;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as invoices,
      sum(${SIGN} * dl.quantity * dl.unit_multiplier) as qty,
      sum(${SIGN} * (${LINE_DISCOUNT} + ${DISC_GROSS_LINE})) as discount,
      sum(${SIGN} * (dl.quantity * dl.unit_price_exc - ${DISC_EXC_LINE})) as revenue_exc,
      sum(${SIGN} * (dl.quantity * dl.unit_tax - (${DISC_GROSS_LINE} - ${DISC_EXC_LINE}))) as tax,
      sum(${SIGN} * (dl.line_total - ${DISC_GROSS_LINE})) as total
    ${LINE_JOINS}
    ${BILL_DISC(session, f, net)}
    where ${docWhere(session, f, net)} ${cat ? sql`and p.category_id = ${cat}` : sql``}
    group by 1, 2, 3 order by total desc`, MAX, ["invoices", "qty", "revenue_exc", "discount", "tax", "total"]);
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "qty", label: "Qty", kind: "qty" },
      { key: "revenue_exc", label: "Net of tax", kind: "money" }, { key: "discount", label: "Discount", kind: "money" }, { key: "tax", label: "Tax", kind: "money" }, { key: "total", label: "Total", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Qty", value: String(all.reduce((a, r) => a + Number(r.qty), 0)), kind: "qty" },
      { label: "Net of tax", value: n2(all.reduce((a, r) => a + Number(r.revenue_exc), 0)) },
      { label: "Total", value: n2(all.reduce((a, r) => a + Number(r.total), 0)) },
    ],
    note: (net ? "Returns are netted off (a credit note reduces the qty and value of its items)." : "Sales only — returns are not deducted.") + " A bill-level discount is shared over the bill's items by their value, so the figures add up to the bills.",
  };
}

// ---------------------------------------------------------------- profit
async function salesProfit(session: Session, f: ReportFilters): Promise<ReportResult> {
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as invoices,
      sum(${SIGN} * dl.quantity * dl.unit_multiplier) as qty,
      sum(${SIGN} * (dl.quantity * dl.unit_price_exc - ${DISC_EXC_LINE})) as revenue,
      sum(coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_line_id = dl.id and m.type in ('sale', 'sale_return')), 0)
        -- a repair job's outside part (bought from another shop, no stock): what the shop paid for it (reports/profit.ts OUTSIDE_COST)
        + case when d.type = 'sale' then coalesce((select dl.quantity * rc.unit_cost from repair_line_costs rc where rc.document_line_id = dl.id), 0) else 0 end) as cogs
    ${LINE_JOINS}
    ${BILL_DISC(session, f, true)}
    where ${docWhere(session, f, true)}
    group by 1, 2, 3 order by revenue desc`, MAX, ["invoices", "qty", "revenue", "cogs"]);
  for (const r of rows) { const rev = Number(r.revenue), cogs = Number(r.cogs); r.profit = n2(rev - cogs); r.margin = rev ? ((rev - cogs) / rev) * 100 : null; }
  const rev = all.reduce((a, r) => a + Number(r.revenue), 0), cogs = all.reduce((a, r) => a + Number(r.cogs), 0);
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "qty", label: "Qty", kind: "qty" },
      { key: "revenue", label: "Revenue (exc tax)", kind: "money" }, { key: "cogs", label: "Cost of goods", kind: "money" }, { key: "profit", label: "Gross profit", kind: "money" }, { key: "margin", label: "Margin", kind: "pct" },
    ],
    rows, truncated, whole,
    totals: { name: "Total", invoices: String(all.reduce((a, r) => a + Number(r.invoices), 0)), qty: all.reduce((a, r) => a + Number(r.qty), 0).toFixed(3), revenue: n2(rev), cogs: n2(cogs), profit: n2(rev - cogs), margin: rev ? ((rev - cogs) / rev) * 100 : null },
    kpis: [
      { label: "Revenue (exc tax)", value: n2(rev) }, { label: "Cost of goods", value: n2(cogs) },
      { label: "Gross profit", value: n2(rev - cogs), tone: rev - cogs >= 0 ? "green" : "red" },
      { label: "Margin", value: String(rev ? ((rev - cogs) / rev) * 100 : 0), kind: "pct" },
    ],
    note: "Revenue is before tax and after discounts — a bill-level discount is shared over the bill's items by their value, as the profit & loss deducts it. Cost of goods is the FIFO cost frozen when each unit left stock (returns restore it), plus what the shop paid for the outside parts on repair bills. Items that do not track stock carry no cost, so their whole revenue shows as profit.",
  };
}

// ---------------------------------------------------------------- trending
async function trending(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const by = pick(f.params.by, ["qty", "value"] as const, "qty");
  const top = Number(pick(f.params.top, ["10", "20", "50", "100"] as const, "20"));
  const cat = Number(f.params.category) || null, brand = Number(f.params.brand) || null;
  const rows = await db.execute<Row>(sql`
    select p.id::text as gkey, p.name as name, '/products/' || p.id as _href, cat.name as category, b.name as brand,
      count(distinct d.id)::int as invoices,
      sum(${SIGN} * dl.quantity * dl.unit_multiplier) as qty,
      sum(${SIGN} * (dl.line_total - ${DISC_GROSS_LINE})) as total
    ${LINE_JOINS}
    ${BILL_DISC(session, f, true)}
    where ${docWhere(session, f, true)} ${cat ? sql`and p.category_id = ${cat}` : sql``} ${brand ? sql`and p.brand_id = ${brand}` : sql``}
    group by 1, 2, 3, 4, 5 order by ${by === "qty" ? sql`qty` : sql`total`} desc limit ${top}`);
  return {
    columns: [{ key: "rank", label: "#", kind: "int", noTotal: true }, { key: "name", label: "Product", href: "_href" }, { key: "category", label: "Category" }, { key: "brand", label: "Brand" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "total", label: "Value", kind: "money" }],
    rows: rows.map((r, i) => ({ ...r, rank: i + 1 })),
    note: `Top ${top} by ${by === "qty" ? "quantity" : "value"}, returns netted.`,
  };
}

// ---------------------------------------------------------------- customer groups
async function customerGroups(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select coalesce(g.name, 'No group') as name, count(distinct d.id) filter (where d.type = 'sale')::int as invoices, count(distinct d.contact_id)::int as customers,
      sum(case when d.type = 'sale' then d.grand_total else 0 end) as sales,
      sum(case when d.type = 'sale_return' then d.grand_total else 0 end) as returns,
      sum(${SIGN} * d.grand_total) as net
    from documents d left join contacts c on c.id = d.contact_id
    left join customer_groups g on g.id = coalesce(d.customer_group_id, c.customer_group_id)
    where ${docWhere(session, f, true)}
    group by 1 order by net desc`);
  return {
    columns: [{ key: "name", label: "Customer group" }, { key: "customers", label: "Customers", kind: "int" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "sales", label: "Sales", kind: "money" }, { key: "returns", label: "Returns", kind: "money" }, { key: "net", label: "Net", kind: "money" }],
    rows,
  };
}

// ---------------------------------------------------------------- reps
async function salesReps(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const rows = await db.execute<Row>(sql`
    with sold as (
      select d.created_by as user_id, count(*) filter (where d.type = 'sale')::int as invoices,
        sum(case when d.type = 'sale' then d.grand_total else 0 end) as sales, sum(case when d.type = 'sale_return' then d.grand_total else 0 end) as returns
      from documents d where ${docWhere(session, f, true)} group by 1),
    got as (
      -- money handed back (a credit note's refund, a cancelled bill's mirror refund, payment-reverse.ts) comes off
      select p.created_by as user_id, count(*) filter (where p.direction = 'in' and not p.is_refund)::int as payments,
        sum(case when p.direction = 'in' and not p.is_refund then p.amount else 0 end) as taken,
        sum(case when p.direction = 'out' and p.is_refund then p.amount else 0 end) as refunded from payments p
      where p.business_id = ${bid} and p.deleted_at is null and not p.is_change_return and ${REAL_MONEY}
        and ((p.direction = 'in' and not p.is_refund) or (p.direction = 'out' and p.is_refund))
        and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")} group by 1),
    spent as (
      select coalesce(d.expense_for_user_id, d.created_by) as user_id, sum(d.grand_total) as expenses from documents d
      where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and ${NOT_ASSET} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")} group by 1)
    select ${userName("u")} as name, coalesce(sold.invoices, 0)::int as invoices, coalesce(sold.sales, 0) as sales, coalesce(sold.returns, 0) as returns,
      coalesce(sold.sales, 0) - coalesce(sold.returns, 0) as net, coalesce(got.payments, 0)::int as payments, coalesce(got.taken, 0) as taken, coalesce(got.refunded, 0) as refunded, coalesce(got.taken, 0) - coalesce(got.refunded, 0) as collected, coalesce(spent.expenses, 0) as expenses
    from users u
    left join sold on sold.user_id = u.id left join got on got.user_id = u.id left join spent on spent.user_id = u.id
    where u.business_id = ${bid} and u.deleted_at is null and (sold.user_id is not null or got.user_id is not null or spent.user_id is not null)
    order by net desc`);
  return {
    columns: [{ key: "name", label: "User" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "sales", label: "Sales", kind: "money" }, { key: "returns", label: "Returns", kind: "money" }, { key: "net", label: "Net sales", kind: "money" }, { key: "payments", label: "Payments", kind: "int" }, { key: "taken", label: "Taken", kind: "money" }, { key: "refunded", label: "Refunded", kind: "money" }, { key: "collected", label: "Collected (net)", kind: "money" }, { key: "expenses", label: "Expenses", kind: "money" }],
    rows,
    note: "Sales are credited to who raised the invoice; collections to who took the money (often a different person, on a later day).",
  };
}

// ---------------------------------------------------------------- sales agents
/**
 * What each sales agent's bills brought in (documents.commission_agent_id): agent-wise, or every bill. A return comes off
 * the agent of the bill it is for, on the day it was made. Cost and profit need `report.profit_loss`, commission `commissions.view_all`. Commission = what
 * those bills have earned so far, whenever it was earned (commission_entries), for the agent of the bill.
 */
async function salesAgents(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bills = f.view === "bills", profit = can(session, "report.profit_loss"), earns = can(session, "commissions.view_all"), a = f.params.agent;
  const who = sql`coalesce(d.commission_agent_id, rb.commission_agent_id)`;
  const pick = a === "none" ? sql`and ${who} is null` : Number(a) ? sql`and ${who} = ${Number(a)}` : bills ? sql`and ${who} is not null` : sql``;
  // one row per bill and per return first: lines and money never multiply each other
  const { rows, all, truncated, whole } = await capRows(f, sql`
    with x as (
      select d.id, d.type, d.doc_date, d.doc_no, d.parent_id, d.contact_id, ${who} as agent_id,
        ${SIGN} * d.grand_total as total, case when d.type = 'sale' then d.grand_total - d.paid_total else 0 end as due,
        ${SIGN} * (coalesce(ln.net, 0) - ${DISC_EXC}) as revenue, coalesce(ln.cogs, 0) as cogs,
        case when d.type = 'sale' then coalesce((select sum(e.amount) from commission_entries e where e.business_id = d.business_id and e.source_type = 'document' and e.source_id = d.id and e.user_id = d.commission_agent_id), 0) else 0 end as commission
      from documents d
      left join documents rb on rb.id = d.parent_id and d.type = 'sale_return'
      left join lateral (select sum(dl.quantity * dl.unit_price_exc) as net,
          sum(coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_line_id = dl.id and m.type in ('sale', 'sale_return')), 0)
            + case when d.type = 'sale' then coalesce((select dl.quantity * rc.unit_cost from repair_line_costs rc where rc.document_line_id = dl.id), 0) else 0 end) as cogs
        from document_lines dl where dl.document_id = d.id) ln on true
      where ${docWhere(session, f, true)} ${pick})
    ${bills ? sql`select x.doc_date, coalesce(x.doc_no, '#' || x.id) || case when x.type = 'sale_return' then ' (return)' else '' end as doc_no, '/sales/' || case when x.type = 'sale_return' then x.parent_id else x.id end as _href,
        coalesce(${userName("ag")}, 'No agent') as name, coalesce(c.display_name, 'Walk-in') as customer, x.total as net, x.due, x.revenue, x.cogs, x.revenue - x.cogs as profit, x.commission, (x.type = 'sale')::int as invoices
      from x left join users ag on ag.id = x.agent_id left join contacts c on c.id = x.contact_id order by x.doc_date desc, x.id desc`
    : sql`select coalesce(${userName("ag")}, 'No agent') as name, coalesce(x.agent_id::text, 'none') as gkey, count(*) filter (where x.type = 'sale')::int as invoices,
        sum(x.total) filter (where x.type = 'sale') as sales, -coalesce(sum(x.total) filter (where x.type = 'sale_return'), 0) as returns, sum(x.total) as net, sum(x.due) as due,
        sum(x.revenue) as revenue, sum(x.cogs) as cogs, sum(x.revenue) - sum(x.cogs) as profit, sum(x.commission) as commission
      from x left join users ag on ag.id = x.agent_id group by 1, 2 order by (coalesce(x.agent_id::text, 'none') = 'none'), net desc`}`, MAX, ["invoices", "net", "due", "revenue", "cogs", "profit", "commission"]);
  const sum = (k: string) => all.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  const money = (key: string, label: string) => ({ key, label, kind: "money" as const });
  const gain = profit ? [money("revenue", "Before tax"), money("cogs", "Cost"), money("profit", "Profit")] : [], paid = earns ? [money("commission", "Commission")] : [];
  // no permission: the figures don't leave the server either
  for (const r of new Set([...rows, ...all])) { if (!profit) { delete r.revenue; delete r.cogs; delete r.profit; } if (!earns) delete r.commission; }
  return {
    columns: bills
      ? [{ key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Bill", kind: "mono", href: "_href" }, { key: "name", label: "Sales agent" }, { key: "customer", label: "Customer" }, money("net", "Total"), money("due", "Due"), ...gain, ...paid]
      : [{ key: "name", label: "Sales agent" }, { key: "invoices", label: "Bills", kind: "int" }, money("sales", "Sales"), money("returns", "Returns"), money("net", "Net sales"), money("due", "Still to collect"), ...gain, ...paid],
    rows, truncated, whole,
    kpis: [
      { label: "Bills", value: String(sum("invoices")), kind: "int" }, { label: "Net sales", value: n2(sum("net")) },
      ...(profit ? [{ label: "Profit", value: n2(sum("profit")), tone: sum("profit") >= 0 ? "green" as const : "red" as const }] : []),
      ...(earns ? [{ label: "Commission", value: n2(sum("commission")) }] : []),
    ],
    note: `A return comes off the agent of the bill it is for.${profit ? " Profit = sales before tax and after discounts, less the cost of the goods; the agent's commission is not taken off." : ""}${earns ? " Commission is what these bills have earned the agent so far." : ""}`,
  };
}

// ---------------------------------------------------------------- returns
async function salesReturns(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, case when d.parent_id is null then null else '/sales/' || d.parent_id end as _href,
      coalesce(c.display_name, 'Walk-in') as customer, '/contacts/' || c.id as _chref,
      coalesce(pd.doc_no, '#' || pd.id) as invoice, '/sales/' || pd.id as _ihref, l.name as location,
      (select sum(dl.quantity * dl.unit_multiplier) from document_lines dl where dl.document_id = d.id) as qty,
      d.tax_amount, d.grand_total, d.paid_total as refunded, ${userName("u")} as by_user, coalesce(d.notes, '') || case when d.meta->>'moneyOnly' = 'true' then ' (money only)' else '' end as notes
    from documents d
    left join documents pd on pd.id = d.parent_id
    left join contacts c on c.id = d.contact_id
    left join locations l on l.id = d.location_id
    left join users u on u.id = d.created_by
    where d.business_id = ${bidOf(session)} and d.type = 'sale_return' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
    order by d.doc_date desc`, MAX, ["qty", "tax_amount", "grand_total", "refunded"]);
  return {
    columns: [{ key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Credit note", kind: "mono" }, { key: "invoice", label: "Against invoice", kind: "mono", href: "_ihref" }, { key: "customer", label: "Customer", href: "_chref" }, { key: "location", label: "Location" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "tax_amount", label: "Tax", kind: "money" }, { key: "grand_total", label: "Total", kind: "money" }, { key: "refunded", label: "Refunded", kind: "money" }, { key: "by_user", label: "By" }, { key: "notes", label: "Notes" }],
    rows, truncated, whole,
    kpis: [{ label: "Credit notes", value: String(all.length), kind: "int" }, { label: "Returned", value: n2(all.reduce((a, r) => a + Number(r.grand_total), 0)), tone: "red" }, { label: "Refunded", value: n2(all.reduce((a, r) => a + Number(r.refunded), 0)) }],
  };
}

// ---------------------------------------------------------------- daily
async function dailySales(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const rows = await db.execute<Row>(sql`
    with s as (
      select ${localDay(f, "d.doc_date")} as day, count(*) filter (where d.type = 'sale')::int as invoices,
        sum(case when d.type = 'sale' then d.subtotal else 0 end) as gross, sum(case when d.type = 'sale' then d.discount_amount else 0 end) as discount,
        sum(case when d.type = 'sale' then d.tax_amount else 0 end) as tax, sum(case when d.type = 'sale' then d.grand_total else 0 end) as sales,
        sum(case when d.type = 'sale_return' then d.grand_total else 0 end) as returns
      from documents d where ${docWhere(session, f, true)} group by 1),
    p as (
      select ${localDay(f, "p.paid_at")} as day, sum(case when p.direction = 'in' and not p.is_refund and not p.is_change_return then p.amount else 0 end) as taken,
        -- refunds (a credit note's, a cancelled bill's mirror — payment-reverse.ts) come off what was collected
        sum(case when p.direction = 'out' and p.is_refund and not p.is_change_return then p.amount else 0 end) as refunded
      from payments p join contacts c on c.id = p.contact_id
      where p.business_id = ${bid} and p.deleted_at is null and c.kind in ('customer', 'both') and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")} group by 1)
    select coalesce(s.day, p.day) as day, coalesce(s.invoices, 0)::int as invoices, coalesce(s.gross, 0) as gross, coalesce(s.discount, 0) as discount, coalesce(s.tax, 0) as tax,
      coalesce(s.sales, 0) as sales, coalesce(s.returns, 0) as returns, coalesce(s.sales, 0) - coalesce(s.returns, 0) as net, coalesce(p.taken, 0) as taken, coalesce(p.refunded, 0) as refunded, coalesce(p.taken, 0) - coalesce(p.refunded, 0) as collected
    from s full outer join p on p.day = s.day order by 1 desc`);
  return {
    columns: [{ key: "day", label: "Day", kind: "date" }, { key: "invoices", label: "Invoices", kind: "int" }, { key: "gross", label: "Gross", kind: "money" }, { key: "discount", label: "Discount", kind: "money" }, { key: "tax", label: "Tax", kind: "money" }, { key: "sales", label: "Sales", kind: "money" }, { key: "returns", label: "Returns", kind: "money" }, { key: "net", label: "Net", kind: "money" }, { key: "taken", label: "Taken", kind: "money" }, { key: "refunded", label: "Refunded", kind: "money" }, { key: "collected", label: "Collected (net)", kind: "money" }],
    rows,
    kpis: [
      { label: "Invoices", value: String(rows.reduce((a, r) => a + Number(r.invoices), 0)), kind: "int" },
      { label: "Net sales", value: n2(rows.reduce((a, r) => a + Number(r.net), 0)) },
      { label: "Collected", value: n2(rows.reduce((a, r) => a + Number(r.collected), 0)), tone: "green" },
    ],
    note: "Taken = every customer payment taken that day, including dues from earlier invoices and advances; Refunded = money handed back that day (credit-note refunds, cancelled bills); Collected (net) = taken − refunded.",
  };
}

const groupParam = (s: Session, keys: readonly GroupKey[], d: GroupKey) => ({ key: "groupBy", label: "Group by", options: groupOptions(s, keys), default: d });

export const SALES_REPORTS: ReportDef[] = [
  { slug: "sales", title: "Sales report", group: "sales", description: "Invoice-wise or item-wise: customer, location, totals, paid, due and payment methods — or every item sold on those invoices.", perm: "report.sales", defaultRange: "month",
    links: [{ label: "Sales list", href: "/sales", perm: "sale.view_own" }],
    views: [
      { value: "docs", label: "Invoice-wise", hint: "One row per invoice" },
      { value: "items", label: "Item-wise", hint: "Every item on those invoices", search: "Search item or SKU" },
    ],
    params: async (s) => [
      { key: "status", label: "Status", options: [{ value: "final", label: "Final" }, { value: "cancelled", label: "Cancelled" }, { value: "draft", label: "Drafts" }], default: "final" },
      { key: "paymentStatus", label: "Payment", options: [{ value: "paid", label: "Paid" }, { value: "partial", label: "Partial" }, { value: "due", label: "Due" }], any: "Any payment status" },
      { key: "source", label: "Source", options: [{ value: "pos", label: "POS" }, { value: "invoice", label: "Invoice" }], any: "POS + invoices" },
      { key: "customerGroup", label: "Customer group", options: await optionRows(s, "customer_groups"), any: "All customer groups" },
      { key: "user", label: "Sold by", options: await optionRows(s, "users"), any: "Anyone" },
      ...(await agentParam(s, "Any agent")),
      { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories", views: ["items"] },
    ], run: salesReport },
  { slug: "daily-sales", title: "Daily sales", group: "sales", description: "One row per day: invoices, gross, discount, tax, returns, net and money collected.", perm: "report.sales", defaultRange: "month", run: dailySales },
  { slug: "sales-items", title: "Sales by item", group: "sales", description: "Quantity and value sold, grouped by product, variation, category, brand, customer, invoice, location, user or day.", perm: "report.sales_items", defaultRange: "month",
    params: async (s) => [groupParam(s, GROUP_KEYS, "product"), { key: "returns", label: "Returns", options: [{ value: "net", label: "Net of returns" }, { value: "exclude", label: "Sales only" }], default: "net" }, { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories" }],
    run: salesByItem },
  { slug: "sales-profit", title: "Profit by item", group: "sales", description: "Revenue against the FIFO cost of what was sold: gross profit and margin by product, category, brand, customer, invoice, location, user or day.", perm: "report.profit_loss", defaultRange: "month",
    params: async (s) => [groupParam(s, GROUP_KEYS, "product")], run: salesProfit },
  { slug: "trending-products", title: "Trending products", group: "sales", description: "Top sellers by quantity or value, optionally within a category or brand.", perm: "report.sales_items", defaultRange: "month",
    params: async (s) => [
      { key: "by", label: "Rank by", options: [{ value: "qty", label: "Quantity" }, { value: "value", label: "Value" }], default: "qty" },
      { key: "top", label: "Top", options: ["10", "20", "50", "100"].map((v) => ({ value: v, label: `Top ${v}` })), default: "20" },
      { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories" },
      { key: "brand", label: "Brand", options: await optionRows(s, "brands"), any: "All brands" },
    ], run: trending },
  { slug: "customer-groups", title: "Customer group sales", group: "sales", description: "Sales, returns and net per customer group.", perm: "report.sales", defaultRange: "month", run: customerGroups },
  { slug: "sales-reps", title: "Sales representatives", group: "sales", description: "Per user: invoices raised, returns, money collected and expenses.", perm: "report.sales", defaultRange: "month", run: salesReps },
  { slug: "sales-agents", title: "Sales by agent", group: "sales", description: "Per sales agent: bills, sales, returns, profit and commission, or every bill that came through them.", perm: "report.sales", module: "commissions", defaultRange: "month",
    links: [{ label: "Staff commissions", href: "/commissions", perm: "commissions.view_own" }],
    views: [{ value: "agents", label: "Agent-wise", hint: "One row per agent" }, { value: "bills", label: "Bill-wise", hint: "Every bill that came through an agent" }],
    params: (s) => agentParam(s, "Every agent"), run: salesAgents },
  { slug: "sales-returns", title: "Sales returns", group: "sales", description: "Credit notes in the window with the invoice they were raised against.", perm: "report.sales", defaultRange: "month", run: salesReturns },
];
