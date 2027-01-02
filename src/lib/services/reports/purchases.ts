import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope, pick, userName, n2, optionRows, capRows, inList, dayDate, dayClock, lineStockUnits, saleNetPerStockUnit } from "@/lib/reports/sql";
import { lastMonths } from "@/lib/reports/periods";
import { localDate } from "@/lib/reports/range";

/**
 * Purchase reports (modules/reports.md §Purchases). A purchase "counts" once stock has come in — status received or
 * partially_received (docs/03 statuses). Line values are what was ordered: `quantity` is the ordered qty (an optional
 * `quantity_ordered` overrides it), `quantity_received` accumulates receipts (services/purchases.ts). Shipping and other
 * charges live on the document header and are landed into the FIFO layer cost, never on the lines.
 */

const bidOf = (s: Session) => s.business!.id;

const BILLED = sql`('received', 'partially_received')`;
const ORDERED = sql`('ordered', 'pending')`;

/** Billed purchases (or a chosen status set) inside the window and the user's locations. */
function docWhere(session: Session, f: ReportFilters, statuses: SQL = BILLED): SQL {
  return sql`d.business_id = ${bidOf(session)} and d.type = 'purchase' and d.status in ${statuses}
    and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
}
const ORDERED_QTY = sql`coalesce(dl.quantity_ordered, dl.quantity)`;

/** How a line-level report is grouped: key, label, link. All joins below are always present so any group works. */
const GROUPS = {
  product:   { label: "Product",   key: sql`p.id`,   name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
  variation: { label: "Variation", key: sql`v.id`,   name: sql`p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end`, href: sql`'/products/' || p.id`, col: "Variation" },
  category:  { label: "Category",  key: sql`coalesce(cat.id, 0)`, name: sql`coalesce(cat.name, 'Uncategorised')`, href: sql`null`, col: "Category" },
  brand:     { label: "Brand",     key: sql`coalesce(b.id, 0)`,   name: sql`coalesce(b.name, 'No brand')`, href: sql`null`, col: "Brand" },
  supplier:  { label: "Supplier",  key: sql`coalesce(c.id, 0)`,   name: sql`coalesce(c.display_name, 'No supplier')`, href: sql`'/contacts/' || c.id`, col: "Supplier" },
  purchase:  { label: "Purchase",  key: sql`d.id`,   name: sql`coalesce(d.doc_no, '#' || d.id)`, href: sql`'/purchases/' || d.id`, col: "Purchase" },
  location:  { label: "Location",  key: sql`coalesce(l.id, 0)`,   name: sql`coalesce(l.name, '—')`, href: sql`null`, col: "Location" },
  day:       { label: "Day",       key: sql`(d.doc_date at time zone 'TZ')::date`, name: sql`(d.doc_date at time zone 'TZ')::date::text`, href: sql`null`, col: "Day" },
} as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];
const groupOptions = (keys: readonly GroupKey[]) => keys.map((k) => ({ value: k, label: GROUPS[k].label }));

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
  left join locations l on l.id = d.location_id`;

const MAX = 2000;
const LINE_MAX = 5000;

// ---------------------------------------------------------------- order-wise / item-wise
/** Header filters shared by both views of the purchase report (status set, payment status). */
function purchaseWhere(session: Session, f: ReportFilters) {
  const status = pick(f.params.status, ["billed", "ordered", "cancelled", "all"] as const, "billed");
  const statuses = status === "billed" ? BILLED : status === "ordered" ? ORDERED : status === "cancelled" ? sql`('cancelled')` : sql`('ordered', 'pending', 'partially_received', 'received', 'cancelled')`;
  const pay = f.params.paymentStatus;
  return { status, where: sql`${docWhere(session, f, statuses)}
      ${pay === "paid" || pay === "partial" || pay === "due" ? sql`and d.payment_status = ${pay}` : sql``}` };
}
const STATUS_LABEL = sql`case d.status when 'partially_received' then 'Partially received' else initcap(d.status) end`;

async function purchaseReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  if (f.view === "items") return purchaseItemLines(session, f);
  const { where, status } = purchaseWhere(session, f);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.id, d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/purchases/' || d.id as _href,
      coalesce(c.display_name, '—') as supplier, '/contacts/' || c.id as _shref, l.name as location,
      ${STATUS_LABEL} as status,
      d.expected_at, d.payment_status, d.subtotal, d.discount_amount, d.tax_amount, d.shipping_charges, d.grand_total, d.paid_total,
      (d.grand_total - d.paid_total) as due,
      (select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
        where pa.document_id = d.id and p.deleted_at is null) as methods,
      ${userName("u")} as created_by
    from documents d
    left join contacts c on c.id = d.contact_id
    left join locations l on l.id = d.location_id
    left join users u on u.id = d.created_by
    where ${where}
    order by d.doc_date desc, d.id desc`, MAX, ["subtotal", "discount_amount", "tax_amount", "shipping_charges", "grand_total", "paid_total", "due"]);
  const total = all.reduce((a, r) => a + Number(r.grand_total), 0), paid = all.reduce((a, r) => a + Number(r.paid_total), 0);
  const notes: Record<typeof status, string> = {
    billed: "Received and partially received purchases in the window. Due = purchase total − what has been paid against it; supplier credits held on account are not netted here.",
    ordered: "Purchases ordered or pending that have not been received yet — nothing has entered stock and they are not counted as purchases.",
    cancelled: "Cancelled purchases only.",
    all: "Every purchase in the window regardless of status, including ordered and cancelled ones.",
  };
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Purchase", kind: "mono", href: "_href" }, { key: "supplier", label: "Supplier", href: "_shref" },
      { key: "location", label: "Location" }, { key: "status", label: "Status" }, { key: "expected_at", label: "Expected", kind: "date" }, { key: "payment_status", label: "Payment" },
      { key: "subtotal", label: "Subtotal", kind: "money" }, { key: "discount_amount", label: "Discount", kind: "money" }, { key: "tax_amount", label: "Tax", kind: "money" },
      { key: "shipping_charges", label: "Shipping", kind: "money" }, { key: "grand_total", label: "Total", kind: "money" }, { key: "paid_total", label: "Paid", kind: "money" }, { key: "due", label: "Due", kind: "money" },
      { key: "methods", label: "Paid by" }, { key: "created_by", label: "Created by" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Purchases", value: String(all.length), kind: "int" },
      { label: "Total", value: n2(total) },
      { label: "Paid", value: n2(paid), tone: "green" },
      { label: "Due", value: n2(total - paid), tone: total - paid > 0.005 ? "red" : "neutral" },
    ],
    note: notes[status],
  };
}

/** One row per purchase line — every item bought, with its purchase, without opening each one. */
async function purchaseItemLines(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { where, status } = purchaseWhere(session, f);
  const cat = Number(f.params.category) || null;
  const q = f.q ? `%${f.q}%` : "";
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/purchases/' || d.id as _href, d.id as doc_id,
      coalesce(c.display_name, '—') as supplier, '/contacts/' || c.id as _shref, l.name as location, ${STATUS_LABEL} as status,
      p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end as item, '/products/' || p.id as _phref,
      coalesce(v.sku, p.sku) as sku, cat.name as category,
      ${ORDERED_QTY} as qty_ordered, dl.quantity_received as qty_received, un.short_name as unit, dl.unit_price_before_discount as rate,
      (case dl.line_discount_type when 'percentage' then dl.unit_price_before_discount * dl.line_discount_value / 100 when 'fixed' then dl.line_discount_value else 0 end) * dl.quantity as discount,
      dl.quantity * dl.unit_price_exc as cost_exc, dl.tax_rate, dl.quantity * dl.unit_tax as tax, dl.line_total as total,
      dl.lot_number as lot, dl.expiry_date
    ${LINE_JOINS}
    left join units un on un.id = dl.unit_id
    where ${where} ${cat ? sql`and p.category_id = ${cat}` : sql``}
      ${q ? sql`and (p.name ilike ${q} or v.name ilike ${q} or v.sku ilike ${q} or p.sku ilike ${q} or dl.description ilike ${q} or dl.lot_number ilike ${q})` : sql``}
    order by d.doc_date desc, d.id desc, dl.line_no`, LINE_MAX, ["qty_ordered", "qty_received", "discount", "cost_exc", "tax", "total", "doc_id", "item"]);
  const sum = (k: string) => all.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const labels: Record<typeof status, string> = { billed: "received and partially received purchases", ordered: "purchases ordered or pending (not received yet)", cancelled: "cancelled purchases", all: "every purchase regardless of status" };
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Purchase", kind: "mono", href: "_href" }, { key: "supplier", label: "Supplier", href: "_shref" },
      { key: "item", label: "Item", href: "_phref" }, { key: "sku", label: "SKU", kind: "mono" }, { key: "category", label: "Category" },
      { key: "qty_ordered", label: "Qty", kind: "qty" }, { key: "qty_received", label: "Received", kind: "qty" }, { key: "unit", label: "Unit" },
      { key: "rate", label: "Rate", kind: "money", noTotal: true }, { key: "discount", label: "Discount", kind: "money" }, { key: "cost_exc", label: "Cost (exc tax)", kind: "money" },
      { key: "tax_rate", label: "Tax %", kind: "pct", noTotal: true }, { key: "tax", label: "Tax", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "lot", label: "Lot", kind: "mono" }, { key: "expiry_date", label: "Expiry", kind: "date" }, { key: "status", label: "Status" }, { key: "location", label: "Location" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Purchases", value: String(new Set(all.map((r) => r.doc_id)).size), kind: "int" },
      { label: "Line items", value: String(all.length), kind: "int", hint: `${new Set(all.map((r) => r.item)).size} different items` },
      { label: "Cost (exc tax)", value: n2(sum("cost_exc")) },
      { label: "Tax", value: n2(sum("tax")) },
      { label: "Total", value: n2(sum("total")), tone: "blue" },
    ],
    note: `Every line of ${labels[status]} in the window, newest first. Qty is what was ordered, in the line's unit; Rate is the unit price before discount. Shipping and other header charges are not spread over lines.`,
  };
}

// ---------------------------------------------------------------- by item / grouped
async function purchaseByItem(session: Session, f: ReportFilters): Promise<ReportResult> {
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as purchases,
      sum(${ORDERED_QTY} * dl.unit_multiplier) as qty_ordered,
      sum(coalesce(dl.quantity_received, 0) * dl.unit_multiplier) as qty_received,
      sum(dl.quantity * dl.unit_price_exc) as cost_exc,
      sum(dl.quantity * dl.unit_tax) as tax,
      sum(dl.line_total) as total,
      case when sum(${ORDERED_QTY} * dl.unit_multiplier) <> 0 then sum(dl.quantity * dl.unit_price_exc) / sum(${ORDERED_QTY} * dl.unit_multiplier) end as avg_unit_cost
    ${LINE_JOINS}
    where ${docWhere(session, f)}
    group by 1, 2, 3 order by total desc`, MAX, ["purchases", "qty_ordered", "qty_received", "cost_exc", "tax", "total"]);
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "purchases", label: "Purchases", kind: "int" },
      { key: "qty_ordered", label: "Qty ordered", kind: "qty" }, { key: "qty_received", label: "Qty received", kind: "qty" },
      { key: "cost_exc", label: "Cost (exc tax)", kind: "money" }, { key: "tax", label: "Tax", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "avg_unit_cost", label: "Avg unit cost", kind: "money", noTotal: true },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Qty received", value: String(all.reduce((a, r) => a + Number(r.qty_received), 0)), kind: "qty" },
      { label: "Cost (exc tax)", value: n2(all.reduce((a, r) => a + Number(r.cost_exc), 0)) },
      { label: "Total", value: n2(all.reduce((a, r) => a + Number(r.total), 0)) },
    ],
    note: "Lines of received and partially received purchases; purchase returns are not deducted. Quantities are in base units; cost is the ordered line value before tax (shipping is landed into stock cost, not shown here). Avg unit cost = cost ÷ qty ordered.",
  };
}

// ---------------------------------------------------------------- returns
async function purchaseReturns(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no,
      coalesce(pd.doc_no, '#' || pd.id) as purchase, '/purchases/' || pd.id as _phref,
      coalesce(c.display_name, '—') as supplier, '/contacts/' || c.id as _shref, l.name as location,
      (select sum(dl.quantity * dl.unit_multiplier) from document_lines dl where dl.document_id = d.id) as qty,
      d.tax_amount, d.grand_total, d.paid_total as refunded, ${userName("u")} as by_user, d.notes
    from documents d
    left join documents pd on pd.id = d.parent_id
    left join contacts c on c.id = d.contact_id
    left join locations l on l.id = d.location_id
    left join users u on u.id = d.created_by
    where d.business_id = ${bidOf(session)} and d.type = 'purchase_return' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
    order by d.doc_date desc, d.id desc`, MAX, ["qty", "tax_amount", "grand_total", "refunded"]);
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Return", kind: "mono" }, { key: "purchase", label: "Against purchase", kind: "mono", href: "_phref" },
      { key: "supplier", label: "Supplier", href: "_shref" }, { key: "location", label: "Location" }, { key: "qty", label: "Qty", kind: "qty" },
      { key: "tax_amount", label: "Tax", kind: "money" }, { key: "grand_total", label: "Total", kind: "money" }, { key: "refunded", label: "Refunded", kind: "money" },
      { key: "by_user", label: "By" }, { key: "notes", label: "Notes" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Returns", value: String(all.length), kind: "int" },
      { label: "Returned", value: n2(all.reduce((a, r) => a + Number(r.grand_total), 0)), tone: "red" },
      { label: "Refunded", value: n2(all.reduce((a, r) => a + Number(r.refunded), 0)) },
    ],
    note: "Final purchase returns in the window with the purchase they were raised against. Refunded = what the supplier has paid back or credited against the return.",
  };
}

// ---------------------------------------------------------------- purchase & sale summary
async function purchaseSale(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const base = (type: string, statuses: SQL) => sql`d.business_id = ${bid} and d.type = ${type} and d.status in ${statuses} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
  const purchase = base("purchase", BILLED), pReturn = base("purchase_return", sql`('final')`);
  const sale = base("sale", sql`('final')`), sReturn = base("sale_return", sql`('final')`);
  const [t] = await db.execute<Record<string, string | number>>(sql`
    select
      (select count(*)::int from documents d where ${purchase}) as purchase_count,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${purchase}) as purchases,
      (select coalesce(sum(d.tax_amount), 0) from documents d where ${purchase}) as purchase_tax,
      (select coalesce(sum(d.grand_total - d.paid_total), 0) from documents d where ${purchase}) as purchase_due,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${pReturn}) as purchase_returns,
      (select count(*)::int from documents d where ${sale}) as sale_count,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${sale}) as sales,
      (select coalesce(sum(d.tax_amount), 0) from documents d where ${sale}) as sales_tax,
      (select coalesce(sum(d.grand_total - d.paid_total), 0) from documents d where ${sale}) as sales_due,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${sReturn}) as sales_returns`);
  const v = (k: string) => Number(t?.[k] ?? 0);
  const netPurchases = v("purchases") - v("purchase_returns"), netSales = v("sales") - v("sales_returns");
  const diff = netSales - netPurchases;
  const rows: Row[] = [
    { item: `Purchases (${v("purchase_count")})`, amount: n2(v("purchases")), _href: "/purchases", perm: "purchase.view_all" },
    { item: "  of which tax", amount: n2(v("purchase_tax")) },
    { item: "Purchase returns", amount: n2(v("purchase_returns")) },
    { item: "Purchase due", amount: n2(v("purchase_due")) },
    { item: "Net purchases", amount: n2(netPurchases) },
    { item: `Sales (${v("sale_count")})`, amount: n2(v("sales")), _href: "/sales", perm: "sale.view_own" },
    { item: "  of which tax", amount: n2(v("sales_tax")) },
    { item: "Sales returns", amount: n2(v("sales_returns")) },
    { item: "Sales due", amount: n2(v("sales_due")) },
    { item: "Net sales", amount: n2(netSales) },
    { item: "Net sales − net purchases", amount: n2(diff) },
  ];
  return {
    columns: [{ key: "item", label: "Item", href: "_href" }, { key: "amount", label: "Amount", kind: "money" }],
    rows, totals: null,
    kpis: [
      { label: "Net sales", value: n2(netSales), tone: "green" },
      { label: "Net purchases", value: n2(netPurchases) },
      { label: "Difference", value: n2(diff), tone: diff >= 0 ? "green" : "red" },
    ],
    note: "Purchases = received and partially received purchases; sales = final invoices; returns are final credit/debit notes. All figures include tax. Difference = (sales − sales returns) − (purchases − purchase returns); it is not profit, which uses the cost of what was sold.",
  };
}

// ---------------------------------------------------------------- product purchase vs sale, month by month
const PS_MONTHS = ["1", "3", "6", "12"] as const;
const PS_GROUPS = ["supplier", "category", "brand"] as const;
const psMonths = (f: ReportFilters) => lastMonths(localDate(f.tz, 0, Date.now() - (f.dayStart ?? 0) * 3_600_000), Number(pick(f.params.months, PS_MONTHS, "3")));

/**
 * One row per product bought or sold in the last N months, under its supplier / category / brand: stock on hand now,
 * then the quantity bought and sold in each month. Quantities are in base units and net of returns, dated by the bill
 * they belong to (a purchase counts what was received; returns come off the month of the original bill).
 */
async function productPurchaseSale(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const months = psMonths(f);
  const span: ReportFilters = { ...f, from: months[0]!.from, to: months[months.length - 1]!.to };
  const g = pick(f.params.groupBy, PS_GROUPS, "supplier");
  const cat = Number(f.params.category) || null;
  const ym = sql`to_char(${dayClock(f, "d.doc_date")}, 'YYYY-MM')`;
  const scope = sql`d.business_id = ${bid} and ${window(span, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
  const moves = await db.execute<{ product_id: number; ym: string; bought: string; sold: string }>(sql`
    select x.product_id, x.ym, sum(x.bought) as bought, sum(x.sold) as sold from (
      select dl.product_id, ${ym} as ym, (coalesce(dl.quantity_received, 0) - dl.quantity_returned) * dl.unit_multiplier as bought, 0 as sold
        from document_lines dl join documents d on d.id = dl.document_id where d.type = 'purchase' and d.status in ${BILLED} and ${scope}
      union all
      select dl.product_id, ${ym}, 0, (dl.quantity - dl.quantity_returned) * dl.unit_multiplier
        from document_lines dl join documents d on d.id = dl.document_id where d.type = 'sale' and d.status = 'final' and ${scope}
    ) x join products p on p.id = x.product_id
    where p.business_id = ${bid} ${cat ? sql`and p.category_id = ${cat}` : sql``}
    group by 1, 2`);
  const ids = [...new Set(moves.map((m) => Number(m.product_id)))];
  const info = ids.length ? await db.execute<{ id: number; name: string; sku: string | null; grp: string; stock: string }>(sql`
    select p.id, p.name, p.sku,
      ${g === "category" ? sql`coalesce(cat.name, 'Uncategorised')` : g === "brand" ? sql`coalesce(b.name, 'No brand')` : sql`coalesce(sup.name, 'No supplier')`} as grp,
      coalesce((select sum(sl.qty_on_hand) from stock_levels sl where sl.product_id = p.id and ${locScope(session, f, "sl.location_id")}), 0) as stock
    from products p
    left join categories cat on cat.id = p.category_id
    left join brands b on b.id = p.brand_id
    left join lateral (select c.display_name as name from documents d join document_lines dl on dl.document_id = d.id join contacts c on c.id = d.contact_id
      where dl.product_id = p.id and d.business_id = ${bid} and d.type = 'purchase' and d.status in ${BILLED}
      order by d.doc_date desc, d.id desc limit 1) sup on ${g === "supplier" ? sql`true` : sql`false`}
    where p.business_id = ${bid} and p.id in ${inList(ids)}`) : [];
  const byProduct = new Map<number, Row>();
  for (const p of info) {
    const row: Row = { grp: p.grp, product: p.name, _href: `/products/${p.id}`, sku: p.sku, stock: Number(p.stock), bought: 0, sold: 0 };
    for (const m of months) { row[`b_${m.key}`] = 0; row[`s_${m.key}`] = 0; }
    byProduct.set(Number(p.id), row);
  }
  for (const m of moves) {
    const row = byProduct.get(Number(m.product_id)); if (!row) continue;
    const b = Number(m.bought), s = Number(m.sold);
    row[`b_${m.ym}`] = Number(row[`b_${m.ym}`] ?? 0) + b; row[`s_${m.ym}`] = Number(row[`s_${m.ym}`] ?? 0) + s;
    row.bought = Number(row.bought) + b; row.sold = Number(row.sold) + s;
  }
  const rows = [...byProduct.values()].sort((a, b) => String(a.grp).localeCompare(String(b.grp)) || String(a.product).localeCompare(String(b.product)));
  const bought = rows.reduce((a, r) => a + Number(r.bought), 0), sold = rows.reduce((a, r) => a + Number(r.sold), 0);
  const groupLabel = g === "category" ? "Category" : g === "brand" ? "Brand" : "Supplier";
  return {
    columns: [
      { key: "grp", label: groupLabel, group: true }, { key: "product", label: "Product", href: "_href" }, { key: "sku", label: "SKU", kind: "mono" },
      { key: "stock", label: "Stock now", kind: "qty" },
      ...months.flatMap((m) => [{ key: `b_${m.key}`, label: `${m.label} bought`, kind: "qty" as const }, { key: `s_${m.key}`, label: `${m.label} sold`, kind: "qty" as const }]),
      { key: "bought", label: "Total bought", kind: "qty" }, { key: "sold", label: "Total sold", kind: "qty" },
    ],
    rows,
    kpis: [
      { label: "Products", value: String(rows.length), kind: "int" },
      { label: "Bought", value: String(bought), kind: "qty" },
      { label: "Sold", value: String(sold), kind: "qty" },
      { label: "Sold vs bought", value: bought ? String(Math.round((sold / bought) * 1000) / 10) : "0", kind: "pct" },
    ],
    note: `Products bought or sold from ${months[0]!.label} to ${months[months.length - 1]!.label}, month by month. Quantities are in base units and net of returns; bought = received on received and partially received purchases, sold = final invoices. `
      + (g === "supplier" ? "Each product sits under the supplier it was last bought from; its sales count there whoever supplied the stock. " : "")
      + "Stock now is today's stock on hand in the chosen locations.",
  };
}

/** Suppliers for a type-to-search picker. */
async function supplierOptions(session: Session) {
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string }>(sql`
    select id, display_name as name from contacts where business_id = ${bidOf(session)} and kind in ('supplier', 'both') and deleted_at is null order by lower(display_name)`);
  return rows.map((r) => ({ value: String(r.id), label: r.name }));
}

// ---------------------------------------------------------------- items report: each stock lot to where it went
const SOURCE_LABEL = sql`case pd.type when 'purchase' then 'Purchase' when 'opening_stock' then 'Opening stock' when 'stock_transfer' then 'Transfer in'
  when 'stock_adjustment' then 'Adjustment in' when 'production' then 'Production' when 'sale_return' then 'Sales return' else initcap(replace(coalesce(pd.type, 'stock'), '_', ' ')) end`;
const OUT_LABEL = sql`case cd.type when 'sale' then 'Sale' when 'purchase_return' then 'Purchase return' when 'stock_adjustment' then 'Adjustment out'
  when 'stock_transfer' then 'Transfer out' when 'production' then 'Used in production' else initcap(replace(cd.type, '_', ' ')) end`;
const DOC_HREF = (a: string) => sql.raw(`case ${a}.type when 'sale' then '/sales/' || ${a}.id when 'purchase' then '/purchases/' || ${a}.id end`);

/**
 * One row per stock lot taken by a bill (stock_layer_allocations): the item, which purchase it came in on (supplier,
 * cost, lot), and where it went (the sale and customer, or a return / adjustment / transfer), with the selling price
 * and the profit on that piece. Quantities are in base units, less what came back on a return.
 */
async function itemsReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const by = pick(f.params.dateOf, ["sale", "purchase"] as const, "sale");
  const supplier = Number(f.params.supplier) || null;
  const out = pick(f.params.out, ["sale", "all"] as const, "sale");
  const q = f.q ? `%${f.q}%` : "";
  const QTY = sql`(a.quantity - a.qty_returned)`;
  const PRICE = sql`(cl.unit_price_inc / ${lineStockUnits("cl")})`;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end as item, '/products/' || p.id as _phref,
      coalesce(v.sku, p.sku) as sku, coalesce(sl.lot_number, pl.lot_number) as lot,
      sl.received_at as bought_at, ${SOURCE_LABEL} as source, coalesce(pd.doc_no, case when pd.id is not null then '#' || pd.id end) as purchase, ${DOC_HREF("pd")} as _pdhref,
      sc.display_name as supplier, '/contacts/' || sc.id as _schref, a.unit_cost as unit_cost,
      cd.doc_date as out_at, ${OUT_LABEL} as went_to, coalesce(cd.doc_no, '#' || cd.id) as bill, ${DOC_HREF("cd")} as _cdhref,
      case when cd.type = 'sale' then coalesce(cc.display_name, 'Walk-in') else cc.display_name end as customer, '/contacts/' || cc.id as _cchref,
      l.name as location, ${QTY} as qty, un.short_name as unit,
      case when cd.type = 'sale' then ${PRICE} end as price,
      case when cd.type = 'sale' then ${QTY} * ${PRICE} end as amount,
      ${QTY} * a.unit_cost as cost,
      case when cd.type = 'sale' then ${QTY} * (${saleNetPerStockUnit("cl", "cd")} - a.unit_cost) end as profit,
      cl.note as note, cd.id as out_id
    from stock_layer_allocations a
    join stock_layers sl on sl.id = a.layer_id
    join document_lines cl on cl.id = a.document_line_id
    join documents cd on cd.id = cl.document_id
    join products p on p.id = sl.product_id
    join variations v on v.id = sl.variation_id
    left join units un on un.id = p.unit_id
    left join document_lines pl on pl.id = sl.source_line_id
    left join documents pd on pd.id = sl.source_document_id
    left join contacts sc on sc.id = pd.contact_id and pd.type = 'purchase'
    left join contacts cc on cc.id = cd.contact_id
    left join locations l on l.id = sl.location_id
    where sl.business_id = ${bidOf(session)} and ${locScope(session, f, "sl.location_id")}
      and cd.status not in ('cancelled', 'superseded', 'draft') and cd.type <> 'sale_revision' and ${QTY} > 0
      and ${by === "sale" ? window(f, "cd.doc_date") : window(f, "sl.received_at")}
      ${out === "sale" ? sql`and cd.type = 'sale'` : sql``}
      ${supplier ? sql`and pd.type = 'purchase' and pd.contact_id = ${supplier}` : sql``}
      ${q ? sql`and (p.name ilike ${q} or v.name ilike ${q} or v.sku ilike ${q} or p.sku ilike ${q} or sl.lot_number ilike ${q} or cd.doc_no ilike ${q} or pd.doc_no ilike ${q})` : sql``}
    order by cd.doc_date desc, cd.id desc, sl.received_at`, LINE_MAX, ["qty", "amount", "cost", "profit", "out_id"]);
  const sum = (k: string) => all.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const amount = sum("amount"), profit = sum("profit");
  return {
    columns: [
      { key: "item", label: "Item", href: "_phref" }, { key: "sku", label: "SKU", kind: "mono" }, { key: "lot", label: "Lot", kind: "mono" },
      { key: "bought_at", label: "Bought on", kind: "date" }, { key: "source", label: "Came in by" }, { key: "purchase", label: "Purchase", kind: "mono", href: "_pdhref" },
      { key: "supplier", label: "Supplier", href: "_schref" }, { key: "unit_cost", label: "Unit cost", kind: "money", noTotal: true },
      { key: "out_at", label: "Sold on", kind: "date" }, { key: "went_to", label: "Went out by" }, { key: "bill", label: "Bill", kind: "mono", href: "_cdhref" },
      { key: "customer", label: "Customer", href: "_cchref" }, { key: "location", label: "Location" },
      { key: "qty", label: "Qty", kind: "qty" }, { key: "unit", label: "Unit" },
      { key: "price", label: "Selling price", kind: "money", noTotal: true }, { key: "amount", label: "Amount", kind: "money" },
      { key: "cost", label: "Cost", kind: "money" }, { key: "profit", label: "Profit", kind: "money" }, { key: "note", label: "Note" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Bills", value: String(new Set(all.map((r) => r.out_id)).size), kind: "int" },
      { label: "Qty", value: String(sum("qty")), kind: "qty" },
      { label: "Sold for", value: n2(amount) },
      { label: "Cost", value: n2(sum("cost")) },
      { label: "Profit", value: n2(profit), tone: profit >= 0 ? "green" : "red" },
    ],
    note: `Each lot of stock taken by a ${out === "sale" ? "sale" : "sale, return, adjustment, transfer or production"} ${by === "sale" ? "in the window" : "that came in during the window"}, with the purchase it came from. `
      + "Unit cost is the FIFO cost frozen on the lot (before tax, shipping landed in); selling price is per base unit including tax; profit = qty × (price before tax − unit cost). "
      + "Stock moved in from another shop shows the transfer, not the original purchase. Items that do not track stock have no lots, so they are not listed.",
  };
}

const groupParam = (keys: readonly GroupKey[], d: GroupKey) => ({ key: "groupBy", label: "Group by", options: groupOptions(keys), default: d });

export const PURCHASE_REPORTS: ReportDef[] = [
  { slug: "purchases", title: "Purchase report", group: "purchases", description: "Order-wise or item-wise: supplier, location, status, totals, paid, due and payment methods — or every item on those purchases.", perm: "report.purchases", defaultRange: "month",
    links: [{ label: "Purchases list", href: "/purchases", perm: "purchase.view_all" }],
    views: [
      { value: "docs", label: "Order-wise", hint: "One row per purchase" },
      { value: "items", label: "Item-wise", hint: "Every item on those purchases", search: "Search item, SKU or lot" },
    ],
    params: async (s) => [
      { key: "status", label: "Status", options: [{ value: "billed", label: "Received" }, { value: "ordered", label: "Ordered / pending" }, { value: "cancelled", label: "Cancelled" }, { value: "all", label: "All statuses" }], default: "billed" },
      { key: "paymentStatus", label: "Payment", options: [{ value: "paid", label: "Paid" }, { value: "partial", label: "Partial" }, { value: "due", label: "Due" }], any: "Any payment status" },
      { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories", views: ["items"] },
    ], run: purchaseReport },
  { slug: "purchase-items", title: "Purchase by item", group: "purchases", description: "Quantity ordered and received and cost, grouped by product, variation, category, brand, supplier, purchase, location or day.", perm: "report.purchases", defaultRange: "month",
    params: async () => [groupParam(GROUP_KEYS, "product")], run: purchaseByItem },
  { slug: "purchase-returns", title: "Purchase returns", group: "purchases", description: "Goods sent back to suppliers in the window with the purchase they were raised against.", perm: "report.purchases", defaultRange: "month", run: purchaseReturns },
  { slug: "product-purchase-sale", title: "Product purchase vs sale", group: "purchases", description: "Per product, month by month: quantity bought and sold over the last 1, 3, 6 or 12 months, with stock on hand now, grouped by supplier, category or brand.",
    perm: "report.purchases", dated: false, subtitle: (f) => { const m = psMonths(f); return m.length === 1 ? m[0]!.label : `${m[0]!.label} – ${m[m.length - 1]!.label}`; },
    params: async (s) => [
      { key: "months", label: "Months", options: PS_MONTHS.map((v) => ({ value: v, label: v === "1" ? "This month" : `Last ${v} months` })), default: "3" },
      { key: "groupBy", label: "Group by", options: [{ value: "supplier", label: "Supplier" }, { value: "category", label: "Category" }, { value: "brand", label: "Brand" }], default: "supplier" },
      { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories" },
    ], run: productPurchaseSale },
  { slug: "items-report", title: "Items report", group: "purchases", description: "Every lot of stock from the purchase it came in on to the bill it went out on: supplier, cost, customer, selling price and profit.",
    perm: "report.purchases", defaultRange: "month",
    views: [{ value: "all", label: "Items", hint: "Purchase → sale, lot by lot", search: "Search item, SKU, lot or bill" }],
    params: async (s) => [
      { key: "dateOf", label: "Dates are", options: [{ value: "sale", label: "Sold in the window" }, { value: "purchase", label: "Bought in the window" }], default: "sale" },
      { key: "out", label: "Went out by", options: [{ value: "sale", label: "Sales only" }, { value: "all", label: "Any (returns, adjustments, transfers)" }], default: "sale" },
      { key: "supplier", label: "Supplier", options: await supplierOptions(s), any: "All suppliers", search: true },
    ], run: itemsReport },
  { slug: "purchase-sale", title: "Purchase & sale", group: "purchases", description: "Purchases, sales, returns and dues side by side, with the net difference.", perm: "report.purchases", defaultRange: "month", run: purchaseSale },
];
