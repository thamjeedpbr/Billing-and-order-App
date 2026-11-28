import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope, pick, userName, n2, optionRows } from "@/lib/reports/sql";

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
  const day = sql`(d.doc_date at time zone ${f.tz})::date`;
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
  const db = await getDb();
  const { where, status } = purchaseWhere(session, f);
  const rows = await db.execute<Row>(sql`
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
    order by d.doc_date desc, d.id desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const total = rows.reduce((a, r) => a + Number(r.grand_total), 0), paid = rows.reduce((a, r) => a + Number(r.paid_total), 0);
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
    rows, truncated,
    kpis: [
      { label: "Purchases", value: String(rows.length), kind: "int" },
      { label: "Total", value: n2(total) },
      { label: "Paid", value: n2(paid), tone: "green" },
      { label: "Due", value: n2(total - paid), tone: total - paid > 0.005 ? "red" : "neutral" },
    ],
    note: notes[status],
  };
}

/** One row per purchase line — every item bought, with its purchase, without opening each one. */
async function purchaseItemLines(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const { where, status } = purchaseWhere(session, f);
  const cat = Number(f.params.category) || null;
  const q = f.q ? `%${f.q}%` : "";
  const rows = await db.execute<Row>(sql`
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
    order by d.doc_date desc, d.id desc, dl.line_no limit ${LINE_MAX + 1}`);
  const truncated = rows.length > LINE_MAX; if (truncated) rows.length = LINE_MAX;
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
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
    rows, truncated,
    kpis: [
      { label: "Purchases", value: String(new Set(rows.map((r) => r.doc_id)).size), kind: "int" },
      { label: "Line items", value: String(rows.length), kind: "int", hint: `${new Set(rows.map((r) => r.item)).size} different items` },
      { label: "Cost (exc tax)", value: n2(sum("cost_exc")) },
      { label: "Tax", value: n2(sum("tax")) },
      { label: "Total", value: n2(sum("total")), tone: "blue" },
    ],
    note: `Every line of ${labels[status]} in the window, newest first. Qty is what was ordered, in the line's unit; Rate is the unit price before discount. Shipping and other header charges are not spread over lines.`,
  };
}

// ---------------------------------------------------------------- by item / grouped
async function purchaseByItem(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  const rows = await db.execute<Row>(sql`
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
    group by 1, 2, 3 order by total desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "purchases", label: "Purchases", kind: "int" },
      { key: "qty_ordered", label: "Qty ordered", kind: "qty" }, { key: "qty_received", label: "Qty received", kind: "qty" },
      { key: "cost_exc", label: "Cost (exc tax)", kind: "money" }, { key: "tax", label: "Tax", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "avg_unit_cost", label: "Avg unit cost", kind: "money", noTotal: true },
    ],
    rows, truncated,
    kpis: [
      { label: "Qty received", value: String(rows.reduce((a, r) => a + Number(r.qty_received), 0)), kind: "qty" },
      { label: "Cost (exc tax)", value: n2(rows.reduce((a, r) => a + Number(r.cost_exc), 0)) },
      { label: "Total", value: n2(rows.reduce((a, r) => a + Number(r.total), 0)) },
    ],
    note: "Lines of received and partially received purchases; purchase returns are not deducted. Quantities are in base units; cost is the ordered line value before tax (shipping is landed into stock cost, not shown here). Avg unit cost = cost ÷ qty ordered.",
  };
}

// ---------------------------------------------------------------- returns
async function purchaseReturns(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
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
    order by d.doc_date desc, d.id desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Return", kind: "mono" }, { key: "purchase", label: "Against purchase", kind: "mono", href: "_phref" },
      { key: "supplier", label: "Supplier", href: "_shref" }, { key: "location", label: "Location" }, { key: "qty", label: "Qty", kind: "qty" },
      { key: "tax_amount", label: "Tax", kind: "money" }, { key: "grand_total", label: "Total", kind: "money" }, { key: "refunded", label: "Refunded", kind: "money" },
      { key: "by_user", label: "By" }, { key: "notes", label: "Notes" },
    ],
    rows, truncated,
    kpis: [
      { label: "Returns", value: String(rows.length), kind: "int" },
      { label: "Returned", value: n2(rows.reduce((a, r) => a + Number(r.grand_total), 0)), tone: "red" },
      { label: "Refunded", value: n2(rows.reduce((a, r) => a + Number(r.refunded), 0)) },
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
  { slug: "purchase-sale", title: "Purchase & sale", group: "purchases", description: "Purchases, sales, returns and dues side by side, with the net difference.", perm: "report.purchases", defaultRange: "month", run: purchaseSale },
];
