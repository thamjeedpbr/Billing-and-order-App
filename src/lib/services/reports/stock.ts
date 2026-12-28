import "server-only";
import { STOCK_VALUE_BY_PAIR } from "../stock-value";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row, Kpi } from "@/lib/reports/types";
import { window, localDay, locScope, pick, optionRows, userName, n2, capRows } from "@/lib/reports/sql";

/**
 * Stock reports (modules/reports.md §Stock). Snapshots (stock, value, expiry, batches, ageing, low stock, opening) read
 * `stock_levels` and the FIFO layers: stock value = Σ layer.qty_remaining × layer.unit_cost (docs/06 §4), falling back to
 * qty × the variation's purchase price where a variation has no open layer (e.g. negative stock). Dated reports read
 * the append-only `stock_movements` ledger (quantity +in / −out in base units, unit_cost = the frozen FIFO cost).
 * Products with `stock_from_variation_id` keep no stock of their own (their sales consume the source variation) and are
 * left out of every snapshot.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Local calendar date "today" in the business time zone (the DB session is UTC). */
const today = (f: ReportFilters) => sql`(now() at time zone ${f.tz})::date`;

/** Stock-holding variations of the business: not deleted, not a cut/prepared product that draws from another variation, not a variant selling from its core item's stock. */
export const OWN_STOCK = sql`p.deleted_at is null and v.deleted_at is null and p.stock_from_variation_id is null and (v.base_variation_id is null or v.own_stock)`;

/** Cost value of a variation × location: the stock ledger's FIFO value (stock-value.ts) — the figure the books use. */
const COST_VALUE = sql`coalesce(lay.cost_value, 0)`;
const SALE_VALUE = sql`sl.qty_on_hand * v.sell_price_inc`;

/** Per variation × location: the stock ledger's value (one valuation everywhere, review H10). */
const LAYER_VALUES = STOCK_VALUE_BY_PAIR;

const CATEGORY_LABEL = sql`case when d.meta->>'category' = 'abnormal' then 'Abnormal (count correction)' else 'Normal (real loss)' end`;

const MOVE_TYPES = ["purchase", "purchase_return", "sale", "sale_return", "adjustment_in", "adjustment_out", "transfer_in", "transfer_out", "opening", "production_in", "production_out", "revaluation", "refurbish_out"] as const;
const MOVE_LABELS: Record<(typeof MOVE_TYPES)[number], string> = {
  purchase: "Purchase", purchase_return: "Purchase return", sale: "Sale", sale_return: "Sale return", adjustment_in: "Adjustment in", adjustment_out: "Adjustment out",
  transfer_in: "Transfer in", transfer_out: "Transfer out", opening: "Opening stock", production_in: "Production output", production_out: "Production input", revaluation: "Cost change", refurbish_out: "Refurbish parts",
};
const MOVE_LABEL_SQL = sql`case m.type ${sql.join(MOVE_TYPES.map((t) => sql`when ${t} then ${MOVE_LABELS[t]}`), sql` `)} else m.type end`;

type Group = { label: string; key: SQL; name: SQL; href: SQL; col: string };
const groupOptions = (groups: Record<string, Group>) => Object.entries(groups).map(([value, g]) => ({ value, label: g.label }));
const groupParam = (groups: Record<string, Group>, d: string) => ({ key: "groupBy", label: "Group by", options: groupOptions(groups), default: d });

const sumOf = (rows: Row[], key: string) => rows.reduce((a, r) => a + Number(r[key] ?? 0), 0);
const q3 = (v: number) => v.toFixed(3);

// ---------------------------------------------------------------- 1. stock (per variation × location)
async function stockReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const show = pick(f.params.show, ["nonzero", "all"] as const, "nonzero");
  const cat = Number(f.params.category) || null, brand = Number(f.params.brand) || null;
  const { rows, truncated, whole } = await capRows(f, sql`
    with lay as (${LAYER_VALUES(bid)}),
    mv as (
      select m.variation_id, m.location_id,
        sum(case when m.type in ('sale', 'sale_return') then -m.quantity else 0 end) as sold,
        sum(case when m.type in ('adjustment_in', 'adjustment_out') then m.quantity else 0 end) as adjusted,
        sum(case when m.type = 'transfer_in' then m.quantity else 0 end) as transferred_in,
        sum(case when m.type = 'transfer_out' then -m.quantity else 0 end) as transferred_out
      from stock_movements m
      where m.business_id = ${bid} and ${window(f, "m.moved_at")} and ${locScope(session, f, "m.location_id")}
      group by 1, 2)
    select p.name as product, '/products/' || p.id as _href, case when v.name = 'DEFAULT' then '' else v.name end as variation, v.sku, l.name as location,
      sl.qty_on_hand, sl.qty_reserved,
      ${COST_VALUE} as cost_value, ${SALE_VALUE} as sale_value, ${SALE_VALUE} - ${COST_VALUE} as potential_profit,
      coalesce(mv.sold, 0) as sold, coalesce(mv.adjusted, 0) as adjusted, coalesce(mv.transferred_in, 0) as transferred_in, coalesce(mv.transferred_out, 0) as transferred_out,
      p.alert_quantity,
      count(*) over () as _n, sum(sl.qty_on_hand) over () as _qty, sum(${COST_VALUE}) over () as _cost, sum(${SALE_VALUE}) over () as _sale
    from stock_levels sl
    join variations v on v.id = sl.variation_id
    join products p on p.id = v.product_id
    join locations l on l.id = sl.location_id
    left join lay on lay.variation_id = sl.variation_id and lay.location_id = sl.location_id
    left join mv on mv.variation_id = sl.variation_id and mv.location_id = sl.location_id
    where v.business_id = ${bid} and ${OWN_STOCK} and ${locScope(session, f, "sl.location_id")}
      ${show === "nonzero" ? sql`and sl.qty_on_hand <> 0` : sql``}
      ${cat ? sql`and p.category_id = ${cat}` : sql``} ${brand ? sql`and p.brand_id = ${brand}` : sql``}
    order by p.name, v.name, l.name`, MAX, ["qty_on_hand", "qty_reserved", "cost_value", "sale_value", "potential_profit", "sold", "adjusted", "transferred_in", "transferred_out"]);
  const t = rows[0];
  return {
    columns: [
      { key: "product", label: "Product", href: "_href" }, { key: "variation", label: "Variation" }, { key: "sku", label: "SKU", kind: "mono" }, { key: "location", label: "Location" },
      { key: "qty_on_hand", label: "On hand", kind: "qty" }, { key: "qty_reserved", label: "Reserved", kind: "qty" },
      { key: "cost_value", label: "Cost value", kind: "money" }, { key: "sale_value", label: "Sale value", kind: "money" }, { key: "potential_profit", label: "Potential profit", kind: "money" },
      { key: "sold", label: "Sold", kind: "qty" }, { key: "adjusted", label: "Adjusted", kind: "qty" }, { key: "transferred_in", label: "Transferred in", kind: "qty" }, { key: "transferred_out", label: "Transferred out", kind: "qty" },
      { key: "alert_quantity", label: "Alert qty", kind: "qty", noTotal: true },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Items", value: String(Number(t?._n ?? 0)), kind: "int" },
      { label: "Total qty", value: q3(Number(t?._qty ?? 0)), kind: "qty" },
      { label: "Cost value", value: n2(t?._cost) },
      { label: "Sale value", value: n2(t?._sale), tone: "green" },
    ],
    note: `${show === "nonzero" ? "Variations with stock on hand (≠ 0)" : "Every variation with a stock record"}. Cost value = open FIFO batches at their cost (level × purchase price when there is no batch); sale value at the current selling price inc tax. Sold / adjusted / transferred are the movements in the date window — the quantities on hand are as of now.${truncated ? ` Showing the first ${MAX} rows.` : ""}`,
  };
}

// ---------------------------------------------------------------- 2. stock value
const VALUE_GROUPS: Record<string, Group> = {
  location: { label: "Location", key: sql`l.id`, name: sql`l.name`, href: sql`null`, col: "Location" },
  category: { label: "Category", key: sql`coalesce(cat.id, 0)`, name: sql`coalesce(cat.name, 'Uncategorised')`, href: sql`null`, col: "Category" },
  brand:    { label: "Brand",    key: sql`coalesce(b.id, 0)`, name: sql`coalesce(b.name, 'No brand')`, href: sql`null`, col: "Brand" },
  product:  { label: "Product",  key: sql`p.id`, name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
};

async function stockValue(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const G = VALUE_GROUPS[pick(f.params.groupBy, Object.keys(VALUE_GROUPS), "location")]!;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    with lay as (${LAYER_VALUES(bid)})
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(*)::int as items, sum(sl.qty_on_hand) as qty, sum(${COST_VALUE}) as cost_value, sum(${SALE_VALUE}) as sale_value, sum(${SALE_VALUE} - ${COST_VALUE}) as potential_profit
    from stock_levels sl
    join variations v on v.id = sl.variation_id
    join products p on p.id = v.product_id
    join locations l on l.id = sl.location_id
    left join categories cat on cat.id = p.category_id
    left join brands b on b.id = p.brand_id
    left join lay on lay.variation_id = sl.variation_id and lay.location_id = sl.location_id
    where v.business_id = ${bid} and ${OWN_STOCK} and sl.qty_on_hand <> 0 and ${locScope(session, f, "sl.location_id")}
    group by 1, 2, 3 order by cost_value desc`, MAX, ["items", "qty", "cost_value", "sale_value", "potential_profit"]);
  const cost = sumOf(all, "cost_value"), sale = sumOf(all, "sale_value");
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "items", label: "Variations", kind: "int" }, { key: "qty", label: "Qty on hand", kind: "qty" },
      { key: "cost_value", label: "Cost value", kind: "money" }, { key: "sale_value", label: "Sale value", kind: "money" }, { key: "potential_profit", label: "Potential profit", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Qty on hand", value: q3(sumOf(all, "qty")), kind: "qty" },
      { label: "Cost value", value: n2(cost) },
      { label: "Sale value", value: n2(sale) },
      { label: "Potential profit", value: n2(sale - cost), tone: sale - cost >= 0 ? "green" : "red" },
    ],
    note: "Stock as of now. Cost value = Σ open FIFO batches × their cost (docs/06); where a variation has no open batch its level × purchase price is used. Sale value at the current selling price inc tax.",
  };
}

// ---------------------------------------------------------------- 3. stock adjustments
const ADJ_GROUPS: Record<string, Group> = {
  reason:     { label: "Reason",     key: sql`coalesce(r.id, 0)`, name: sql`coalesce(r.name, d.meta->>'reasonCode', '—')`, href: sql`null`, col: "Reason" },
  category:   { label: "Category",   key: sql`coalesce(d.meta->>'category', 'normal')`, name: CATEGORY_LABEL, href: sql`null`, col: "Category" },
  location:   { label: "Location",   key: sql`coalesce(l.id, 0)`, name: sql`coalesce(l.name, '—')`, href: sql`null`, col: "Location" },
  user:       { label: "User",       key: sql`coalesce(d.created_by, 0)`, name: sql`coalesce(${userName("u")}, '—')`, href: sql`null`, col: "User" },
  product:    { label: "Product",    key: sql`coalesce(p.id, 0)`, name: sql`coalesce(p.name, '—')`, href: sql`'/products/' || p.id`, col: "Product" },
  adjustment: { label: "Adjustment", key: sql`d.id`, name: sql`coalesce(d.doc_no, '#' || d.id)`, href: sql`'/inventory/adjustments/' || d.id`, col: "Adjustment" },
};

async function stockAdjustments(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const G = ADJ_GROUPS[pick(f.params.groupBy, Object.keys(ADJ_GROUPS), "reason")]!;
  // Recovered is stored once per document; it is shared out over the document's products in proportion to their loss
  // value (equally when nothing was lost) so every grouping sums back to the same total.
  const { rows, all, truncated, whole } = await capRows(f, sql`
    with docs as (
      select d.id, d.doc_no, d.location_id, d.created_by, d.meta, coalesce(nullif(d.meta->>'amountRecovered', '')::numeric, 0) as recovered
      from documents d
      where d.business_id = ${bid} and d.type = 'stock_adjustment' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}),
    mv as (
      select m.document_id, m.product_id,
        sum(case when m.type = 'adjustment_out' then -m.quantity else 0 end) as qty_out,
        sum(case when m.type = 'adjustment_in' then m.quantity else 0 end) as qty_in,
        sum(case when m.type = 'adjustment_out' then -m.quantity * coalesce(m.unit_cost, 0) else 0 end) as loss,
        sum(case when m.type = 'adjustment_in' then m.quantity * coalesce(m.unit_cost, 0) else 0 end) as gain
      from stock_movements m join docs on docs.id = m.document_id
      where m.type in ('adjustment_in', 'adjustment_out') group by 1, 2),
    per as (
      select docs.id as document_id, mv.product_id, coalesce(mv.qty_out, 0) as qty_out, coalesce(mv.qty_in, 0) as qty_in, coalesce(mv.loss, 0) as loss, coalesce(mv.gain, 0) as gain,
        case when sum(mv.loss) over (partition by docs.id) > 0 then docs.recovered * coalesce(mv.loss, 0) / sum(mv.loss) over (partition by docs.id)
             else docs.recovered / count(*) over (partition by docs.id) end as recovered
      from docs left join mv on mv.document_id = docs.id)
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as adjustments, sum(per.qty_out) as qty_out, sum(per.qty_in) as qty_in,
      sum(per.loss) as loss, sum(per.gain) as gain, sum(per.recovered) as recovered, sum(per.loss - per.gain - per.recovered) as net_loss
    from per
    join documents d on d.id = per.document_id
    left join stock_adjustment_reasons r on r.id = nullif(d.meta->>'reasonId', '')::bigint
    left join locations l on l.id = d.location_id
    left join users u on u.id = d.created_by
    left join products p on p.id = per.product_id
    group by 1, 2, 3 order by net_loss desc`, MAX, ["adjustments", "qty_out", "qty_in", "loss", "gain", "recovered", "net_loss"]);
  const loss = sumOf(all, "loss"), gain = sumOf(all, "gain"), rec = sumOf(all, "recovered");
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "adjustments", label: "Adjustments", kind: "int" },
      { key: "qty_out", label: "Qty out", kind: "qty" }, { key: "qty_in", label: "Qty in", kind: "qty" },
      { key: "loss", label: "Loss value", kind: "money" }, { key: "gain", label: "Gain value", kind: "money" }, { key: "recovered", label: "Recovered", kind: "money" }, { key: "net_loss", label: "Net loss", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Adjustments", value: String(sumOf(all, "adjustments")), kind: "int" },
      { label: "Loss value", value: n2(loss), tone: "red" },
      { label: "Gain value", value: n2(gain), tone: "green" },
      { label: "Recovered", value: n2(rec) },
      { label: "Net loss", value: n2(loss - gain - rec), tone: loss - gain - rec > 0.005 ? "red" : "neutral" },
    ],
    note: "Final adjustments in the window. Loss / gain are valued at the FIFO cost of the units moved; Normal = a real loss (wastage, damage), Abnormal = a count correction. Net loss = loss − gain − amount recovered.",
  };
}

// ---------------------------------------------------------------- 4. expiry
async function stockExpiry(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const days = Number(pick(f.params.days, ["30", "60", "90", "180"] as const, "30"));
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.name as product, '/products/' || p.id as _href, case when v.name = 'DEFAULT' then '' else v.name end as variation, sl.lot_number as lot, l.name as location,
      sl.expiry_date::text as expiry, (sl.expiry_date - ${today(f)})::int as days_left,
      sl.qty_remaining, sl.unit_cost, sl.qty_remaining * sl.unit_cost as value
    from stock_layers sl
    join variations v on v.id = sl.variation_id
    join products p on p.id = sl.product_id
    join locations l on l.id = sl.location_id
    where sl.business_id = ${bid} and sl.qty_remaining > 0 and sl.expiry_date is not null and sl.expiry_date <= ${today(f)} + ${days}::int
      and ${OWN_STOCK} and ${locScope(session, f, "sl.location_id")}
    order by sl.expiry_date, p.name, sl.id`, MAX, ["qty_remaining", "value", "days_left"]);
  const expired = all.filter((r) => Number(r.days_left) < 0), expiring = all.filter((r) => Number(r.days_left) >= 0);
  return {
    columns: [
      { key: "product", label: "Product", href: "_href" }, { key: "variation", label: "Variation" }, { key: "lot", label: "Lot", kind: "mono" }, { key: "location", label: "Location" },
      { key: "expiry", label: "Expiry", kind: "date" }, { key: "days_left", label: "Days left", kind: "int", noTotal: true },
      { key: "qty_remaining", label: "Qty remaining", kind: "qty" }, { key: "unit_cost", label: "Unit cost", kind: "money", noTotal: true }, { key: "value", label: "Value", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Expired batches", value: String(expired.length), kind: "int", tone: expired.length ? "red" : "neutral" },
      { label: "Expired value", value: n2(sumOf(expired, "value")), tone: "red" },
      { label: `Expiring in ${days} days`, value: String(expiring.length), kind: "int", tone: expiring.length ? "amber" : "neutral" },
      { label: "Expiring value", value: n2(sumOf(expiring, "value")), tone: "amber" },
    ],
    note: `Batches with stock left that expire within ${days} days, including those already past their date (negative days left). Value at the batch's FIFO cost.`,
  };
}

// ---------------------------------------------------------------- 5. batches (lot report)
async function batches(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const show = pick(f.params.show, ["remaining", "all"] as const, "remaining");
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select p.name as product, '/products/' || p.id as _href, case when v.name = 'DEFAULT' then '' else v.name end as variation, sl.lot_number as lot, l.name as location,
      sl.received_at as received, sl.mfg_date::text as mfg, sl.expiry_date::text as expiry, (sl.expiry_date - ${today(f)})::int as days_left,
      sl.qty_in, sl.qty_remaining, sl.unit_cost, sl.qty_remaining * sl.unit_cost as value,
      coalesce((select sum(a.quantity - a.qty_returned) from stock_layer_allocations a where a.layer_id = sl.id), 0) as sold,
      coalesce(sd.doc_no, case when sd.id is not null then '#' || sd.id end) as source,
      case sd.type when 'purchase' then '/purchases/' || sd.id when 'opening_stock' then '/inventory/opening-stock' else null end as _shref,
      case sd.type when 'purchase' then 'Purchase' when 'opening_stock' then 'Opening' when 'production' then 'Production' when 'stock_transfer' then 'Transfer' when 'stock_adjustment' then 'Adjustment' when 'sale_return' then 'Sale return' else sd.type end as source_type
    from stock_layers sl
    join variations v on v.id = sl.variation_id
    join products p on p.id = sl.product_id
    join locations l on l.id = sl.location_id
    left join documents sd on sd.id = sl.source_document_id
    where sl.business_id = ${bid} ${show === "remaining" ? sql`and sl.qty_remaining > 0` : sql``}
      and ${OWN_STOCK} and ${locScope(session, f, "sl.location_id")}
    order by sl.received_at desc, sl.id desc`, MAX, ["qty_in", "qty_remaining", "value", "sold"]);
  return {
    columns: [
      { key: "product", label: "Product", href: "_href" }, { key: "variation", label: "Variation" }, { key: "lot", label: "Lot", kind: "mono" }, { key: "location", label: "Location" },
      { key: "received", label: "Received", kind: "datetime" }, { key: "mfg", label: "Mfg", kind: "date" }, { key: "expiry", label: "Expiry", kind: "date" }, { key: "days_left", label: "Days left", kind: "int", noTotal: true },
      { key: "qty_in", label: "Qty in", kind: "qty" }, { key: "qty_remaining", label: "Qty remaining", kind: "qty" }, { key: "unit_cost", label: "Unit cost", kind: "money", noTotal: true }, { key: "value", label: "Value", kind: "money" },
      { key: "sold", label: "Sold from batch", kind: "qty" }, { key: "source_type", label: "Source" }, { key: "source", label: "Source doc", kind: "mono", href: "_shref" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Batches", value: String(all.length), kind: "int" },
      { label: "Qty remaining", value: q3(sumOf(all, "qty_remaining")), kind: "qty" },
      { label: "Value", value: n2(sumOf(all, "value")) },
    ],
    note: `${show === "remaining" ? "Batches with stock left" : "Every batch ever received"}, newest first. Sold from batch = units taken out of it by any issue (sales, transfers, adjustments, production) net of returns; value at the batch's FIFO cost.${truncated ? ` Showing the first ${MAX} rows.` : ""}`,
  };
}

// ---------------------------------------------------------------- 6. transfers
async function stockTransfers(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const status = pick(f.params.status, ["all", "draft", "in_transit", "received"] as const, "all");
  const statusSql = status === "all" ? sql`d.status <> 'cancelled'` : status === "received" ? sql`d.status in ('received', 'partially_received')` : sql`d.status = ${status}`;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, '/inventory/transfers/' || d.id as _href,
      lf.name as from_location, lt.name as to_location,
      case d.status when 'in_transit' then 'In transit' when 'partially_received' then 'Partially received' else initcap(d.status) end as status,
      ln.lines, coalesce(ln.qty_sent, 0) as qty_sent,
      case when d.status in ('received', 'partially_received') then coalesce(ln.qty_received, 0) end as qty_received,
      case when d.status in ('received', 'partially_received') then coalesce(ln.qty_sent, 0) - coalesce(ln.qty_received, 0) end as discrepancy,
      d.shipping_charges as shipping
    from documents d
    left join locations lf on lf.id = d.location_id
    left join locations lt on lt.id = nullif(d.meta->>'toLocationId', '')::bigint
    left join lateral (
      select count(*)::int as lines, sum(dl.quantity * dl.unit_multiplier) as qty_sent, sum(coalesce(dl.quantity_received, 0) * dl.unit_multiplier) as qty_received
      from document_lines dl where dl.document_id = d.id) ln on true
    where d.business_id = ${bid} and d.type = 'stock_transfer' and ${statusSql} and ${window(f, "d.doc_date")}
      and (${locScope(session, f, "d.location_id")} or ${locScope(session, f, "nullif(d.meta->>'toLocationId', '')::bigint")})
    order by d.doc_date desc, d.id desc`, MAX, ["lines", "qty_sent", "qty_received", "discrepancy", "shipping", "status"]);
  const inTransit = all.filter((r) => r.status === "In transit").length, withDisc = all.filter((r) => Number(r.discrepancy ?? 0) > 0).length;
  return {
    columns: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: "Transfer", kind: "mono", href: "_href" }, { key: "from_location", label: "From" }, { key: "to_location", label: "To" }, { key: "status", label: "Status" },
      { key: "lines", label: "Lines", kind: "int" }, { key: "qty_sent", label: "Qty sent", kind: "qty" }, { key: "qty_received", label: "Qty received", kind: "qty" }, { key: "discrepancy", label: "Discrepancy", kind: "qty" }, { key: "shipping", label: "Shipping", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Transfers", value: String(all.length), kind: "int" },
      { label: "In transit", value: String(inTransit), kind: "int", tone: inTransit ? "amber" : "neutral" },
      { label: "Qty sent", value: q3(sumOf(all, "qty_sent")), kind: "qty" },
      { label: "Qty received", value: q3(sumOf(all, "qty_received")), kind: "qty" },
      { label: "With discrepancy", value: String(withDisc), kind: "int", tone: withDisc ? "red" : "neutral" },
    ],
    note: `${status === "all" ? "Transfers in the window (cancelled ones left out)" : "Transfers in the window by status"}, in base units. Received and discrepancy (sent − received) are filled in only once the destination has received the transfer.`,
  };
}

// ---------------------------------------------------------------- 7. movements
const MOVE_GROUPS: Record<string, Group> = {
  type:     { label: "Type",     key: sql`m.type`, name: MOVE_LABEL_SQL, href: sql`null`, col: "Type" },
  product:  { label: "Product",  key: sql`p.id`, name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
  location: { label: "Location", key: sql`l.id`, name: sql`l.name`, href: sql`null`, col: "Location" },
  day:      { label: "Day",      key: sql`'TZ'`, name: sql`'TZ'`, href: sql`null`, col: "Day" },
};

async function stockMovements(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const g = pick(f.params.groupBy, Object.keys(MOVE_GROUPS), "type");
  const G = g === "day" ? { ...MOVE_GROUPS.day!, key: localDay(f, "m.moved_at"), name: localDay(f, "m.moved_at") } : MOVE_GROUPS[g]!;
  const type = (MOVE_TYPES as readonly string[]).includes(f.params.type ?? "") ? f.params.type : null;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(*)::int as movements,
      sum(case when m.quantity > 0 then m.quantity else 0 end) as qty_in,
      sum(case when m.quantity < 0 then -m.quantity else 0 end) as qty_out,
      sum(case when m.quantity > 0 then m.quantity * coalesce(m.unit_cost, 0) else 0 end) as value_in,
      sum(case when m.quantity < 0 then -m.quantity * coalesce(m.unit_cost, 0) else 0 end) as value_out
    from stock_movements m
    join products p on p.id = m.product_id
    join locations l on l.id = m.location_id
    where m.business_id = ${bid} and ${window(f, "m.moved_at")} and ${locScope(session, f, "m.location_id")}
      ${type ? sql`and m.type = ${type}` : sql``}
    group by 1, 2, 3 order by ${g === "day" ? sql`gkey desc` : sql`value_out desc, value_in desc`}`, MAX, ["movements", "qty_in", "qty_out", "value_in", "value_out"]);
  return {
    columns: [
      { key: "name", label: G.col, kind: g === "day" ? "date" : undefined, href: "_href" }, { key: "movements", label: "Movements", kind: "int" },
      { key: "qty_in", label: "Qty in", kind: "qty" }, { key: "qty_out", label: "Qty out", kind: "qty" }, { key: "value_in", label: "Value in", kind: "money" }, { key: "value_out", label: "Value out", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Movements", value: String(sumOf(all, "movements")), kind: "int" },
      { label: "Qty in", value: q3(sumOf(all, "qty_in")), kind: "qty" },
      { label: "Qty out", value: q3(sumOf(all, "qty_out")), kind: "qty" },
      { label: "Value in", value: n2(sumOf(all, "value_in")), tone: "green" },
      { label: "Value out", value: n2(sumOf(all, "value_out")), tone: "red" },
    ],
    note: `Every ledger entry in the window${type ? ` of type "${MOVE_LABELS[type as (typeof MOVE_TYPES)[number]]}"` : ""}, in base units, valued at the FIFO cost frozen on each movement. A cancelled document's reversal shows as an opposite movement of the same type.`,
  };
}

// ---------------------------------------------------------------- 8. ageing
const AGE_GROUPS: Record<string, Group> = {
  product:  { label: "Product",  key: sql`p.id`, name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
  category: { label: "Category", key: sql`coalesce(cat.id, 0)`, name: sql`coalesce(cat.name, 'Uncategorised')`, href: sql`null`, col: "Category" },
  location: { label: "Location", key: sql`l.id`, name: sql`l.name`, href: sql`null`, col: "Location" },
};
const BUCKETS = [
  { key: "0_30", label: "0–30 days", cond: sql`age <= 30` },
  { key: "31_90", label: "31–90 days", cond: sql`age between 31 and 90` },
  { key: "91_180", label: "91–180 days", cond: sql`age between 91 and 180` },
  { key: "180", label: "180+ days", cond: sql`age > 180` },
] as const;

async function stockAgeing(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const G = AGE_GROUPS[pick(f.params.groupBy, Object.keys(AGE_GROUPS), "product")]!;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    with lay as (
      select sl.*, (${today(f)} - (sl.received_at at time zone ${f.tz})::date)::int as age
      from stock_layers sl where sl.business_id = ${bid} and sl.qty_remaining > 0 and ${locScope(session, f, "sl.location_id")})
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      ${sql.join(BUCKETS.map((b) => sql`sum(case when ${b.cond} then lay.qty_remaining else 0 end) as ${sql.raw(`qty_${b.key}`)}, sum(case when ${b.cond} then lay.qty_remaining * lay.unit_cost else 0 end) as ${sql.raw(`value_${b.key}`)}`), sql`, `)},
      sum(lay.qty_remaining) as total_qty, sum(lay.qty_remaining * lay.unit_cost) as total_value
    from lay
    join variations v on v.id = lay.variation_id
    join products p on p.id = lay.product_id
    join locations l on l.id = lay.location_id
    left join categories cat on cat.id = p.category_id
    where ${OWN_STOCK}
    group by 1, 2, 3 order by total_value desc`, MAX, [...BUCKETS.flatMap((b) => [`qty_${b.key}`, `value_${b.key}`]), "total_qty", "total_value"]);
  const kpis: Kpi[] = BUCKETS.map((b, i) => ({ label: b.label, value: n2(sumOf(all, `value_${b.key}`)), tone: i === 0 ? "green" : i === 1 ? "neutral" : i === 2 ? "amber" : "red" }));
  kpis.push({ label: "Total value", value: n2(sumOf(all, "total_value")) });
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" },
      ...BUCKETS.flatMap((b) => [{ key: `qty_${b.key}`, label: `Qty ${b.label}`, kind: "qty" as const }, { key: `value_${b.key}`, label: `Value ${b.label}`, kind: "money" as const }]),
      { key: "total_qty", label: "Total qty", kind: "qty" }, { key: "total_value", label: "Total value", kind: "money" },
    ],
    rows, truncated, whole, kpis,
    note: "Open FIFO batches bucketed by how long ago they were received, valued at their cost. Old buckets are the slow movers.",
  };
}

// ---------------------------------------------------------------- 9. low stock
/** `base`: every stock-tracked product at every location in `scope` (on `pl.location_id`) with its stock and threshold. */
export const LOW_STOCK_CTES = (bid: number, scope: SQL) => sql`
    with pl as (
      select x.product_id, x.location_id from product_locations x
      union
      select sl.product_id, sl.location_id from stock_levels sl),
    lv as (
      select sl.product_id, sl.location_id, sum(sl.qty_on_hand) as qty
      from stock_levels sl join variations v on v.id = sl.variation_id and v.deleted_at is null group by 1, 2),
    base as (
      select p.id as product_id, p.name as product, p.sku, l.id as location_id, l.name as location, coalesce(lv.qty, 0) as qty_on_hand,
        coalesce(x.reorder_level, p.reorder_level, p.alert_quantity) as threshold, coalesce(x.reorder_quantity, p.reorder_quantity) as reorder_qty
      from pl
      join products p on p.id = pl.product_id
      join locations l on l.id = pl.location_id
      left join product_locations x on x.product_id = pl.product_id and x.location_id = pl.location_id
      left join lv on lv.product_id = pl.product_id and lv.location_id = pl.location_id
      where p.business_id = ${bid} and p.deleted_at is null and p.manage_stock and p.stock_from_variation_id is null and l.business_id = ${bid} and l.deleted_at is null
        and ${scope})`;
async function lowStock(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`${LOW_STOCK_CTES(bidOf(session), locScope(session, f, "pl.location_id"))}
    select product, '/products/' || product_id as _href, sku, location, qty_on_hand, threshold, reorder_qty, threshold - qty_on_hand as shortfall
    from base where threshold is not null and qty_on_hand <= threshold
    order by shortfall desc, product`, MAX, ["qty_on_hand", "reorder_qty", "shortfall"]);
  const out = all.filter((r) => Number(r.qty_on_hand) <= 0).length;
  return {
    columns: [
      { key: "product", label: "Product", href: "_href" }, { key: "sku", label: "SKU", kind: "mono" }, { key: "location", label: "Location" },
      { key: "qty_on_hand", label: "On hand", kind: "qty" }, { key: "threshold", label: "Threshold", kind: "qty", noTotal: true }, { key: "reorder_qty", label: "Reorder qty", kind: "qty" }, { key: "shortfall", label: "Shortfall", kind: "qty" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Low items", value: String(all.length), kind: "int", tone: all.length ? "amber" : "neutral" },
      { label: "Out of stock", value: String(out), kind: "int", tone: out ? "red" : "neutral" },
      { label: "Reorder qty", value: q3(sumOf(all, "reorder_qty")), kind: "qty" },
    ],
    note: "Stock-tracked products at or below their threshold at a location (the location's reorder level, else the product's reorder level, else its alert quantity). On hand is summed across the product's variations; shortfall = threshold − on hand.",
  };
}

// ---------------------------------------------------------------- 10. opening stock
const OPEN_GROUPS: Record<string, Group> = {
  location: { label: "Location", key: sql`l.id`, name: sql`l.name`, href: sql`null`, col: "Location" },
  category: { label: "Category", key: sql`coalesce(cat.id, 0)`, name: sql`coalesce(cat.name, 'Uncategorised')`, href: sql`null`, col: "Category" },
  product:  { label: "Product",  key: sql`p.id`, name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
};

async function openingStock(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const G = OPEN_GROUPS[pick(f.params.groupBy, Object.keys(OPEN_GROUPS), "location")]!;
  const openingFrom = sql`from stock_movements m join documents d on d.id = m.document_id and d.type = 'opening_stock' and d.status = 'final'`;
  const openingWhere = sql`m.business_id = ${bid} and m.type = 'opening' and ${locScope(session, f, "m.location_id")}`;
  const [rows, [miss]] = await Promise.all([
    db.execute<Row>(sql`
      select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
        count(distinct m.product_id)::int as products, sum(m.quantity) as qty, sum(m.quantity * coalesce(m.unit_cost, 0)) as value
      ${openingFrom}
      join products p on p.id = m.product_id
      join locations l on l.id = m.location_id
      left join categories cat on cat.id = p.category_id
      where ${openingWhere} and p.deleted_at is null
      group by 1, 2, 3 order by value desc limit ${MAX + 1}`),
    db.execute<{ missing: number }>(sql`
      select count(*)::int as missing from products p
      where p.business_id = ${bid} and p.deleted_at is null and p.manage_stock and p.stock_from_variation_id is null
        and not exists (select 1 ${openingFrom} where ${openingWhere} and m.product_id = p.id)`),
  ]);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const missing = Number(miss?.missing ?? 0);
  return {
    columns: [
      { key: "name", label: G.col, href: "_href" }, { key: "products", label: "Products", kind: "int" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "value", label: "Value", kind: "money" },
    ],
    rows, truncated,
    kpis: [
      { label: "Opening value", value: n2(sumOf(rows, "value")) },
      { label: "Opening qty", value: q3(sumOf(rows, "qty")), kind: "qty" },
      { label: "Products without opening stock", value: String(missing), kind: "int", tone: missing ? "amber" : "green", hint: "Stock-tracked products with no final opening-stock entry" },
    ],
    note: "Opening stock entries that are final, valued at the cost entered. Products without opening stock counts stock-tracked products that never had one — the go-live checklist.",
  };
}

// ---------------------------------------------------------------- registry
const enumParam = (key: string, label: string, opts: Array<[string, string]>, d: string) => ({ key, label, options: opts.map(([value, l]) => ({ value, label: l })), default: d });

export const STOCK_REPORTS: ReportDef[] = [
  { slug: "stock", title: "Stock report", group: "stock", description: "Per variation and location: on hand, reserved, cost and sale value, potential profit, and what was sold, adjusted and transferred in the window.", perm: "report.stock", defaultRange: "month",
    links: [{ label: "Stock list", href: "/inventory/stock", perm: "stock.view" }],
    params: async (s) => [
      enumParam("show", "Show", [["nonzero", "In stock (qty ≠ 0)"], ["all", "All variations"]], "nonzero"),
      { key: "category", label: "Category", options: await optionRows(s, "categories"), any: "All categories" },
      { key: "brand", label: "Brand", options: await optionRows(s, "brands"), any: "All brands" },
    ], run: stockReport },
  { slug: "stock-value", title: "Stock value", group: "stock", description: "Cost value against sale value of the stock on hand, by location, category, brand or product.", perm: "report.stock_value", dated: false,
    params: async () => [groupParam(VALUE_GROUPS, "location")], run: stockValue },
  { slug: "stock-adjustments", title: "Stock adjustments", group: "stock", description: "Wastage and count corrections: quantity and value lost or gained, and amounts recovered, by reason, category, location, user, product or adjustment.", perm: "report.stock", defaultRange: "month",
    links: [{ label: "Adjustments", href: "/inventory/adjustments", perm: "stock.adjust.view" }],
    params: async () => [groupParam(ADJ_GROUPS, "reason")], run: stockAdjustments },
  { slug: "stock-expiry", title: "Stock expiry", group: "stock", description: "Batches expiring soon or already expired, with the quantity and value still on hand.", perm: "report.stock", dated: false,
    params: async () => [enumParam("days", "Within", [["30", "30 days"], ["60", "60 days"], ["90", "90 days"], ["180", "180 days"]], "30")], run: stockExpiry },
  { slug: "batches", title: "Batch-wise stock", group: "stock", description: "Every batch (lot): received, mfg and expiry dates, quantity in and remaining, value, what was sold from it and where it came from.", perm: "report.stock", dated: false,
    links: [{ label: "Batches", href: "/inventory/batches", perm: "stock.batches.view" }],
    params: async () => [enumParam("show", "Show", [["remaining", "With stock left"], ["all", "All batches"]], "remaining")], run: batches },
  { slug: "stock-transfers", title: "Stock transfers", group: "stock", description: "Transfers between locations: status, quantity sent and received, discrepancies and shipping.", perm: "report.stock", defaultRange: "month",
    links: [{ label: "Transfers", href: "/inventory/transfers", perm: "stock.transfer.view" }],
    params: async () => [enumParam("status", "Status", [["all", "All (not cancelled)"], ["draft", "Draft"], ["in_transit", "In transit"], ["received", "Received"]], "all")], run: stockTransfers },
  { slug: "stock-movements", title: "Stock movements", group: "stock", description: "The stock ledger summarised by type, product, location or day: quantity and value in and out.", perm: "report.stock", defaultRange: "month",
    links: [{ label: "Stock history", href: "/inventory/history", perm: "stock.history" }],
    params: async () => [groupParam(MOVE_GROUPS, "type"), { key: "type", label: "Type", options: MOVE_TYPES.map((t) => ({ value: t, label: MOVE_LABELS[t] })), any: "All types" }], run: stockMovements },
  { slug: "stock-ageing", title: "Stock ageing", group: "stock", description: "Quantity and value of open batches by age (0–30, 31–90, 91–180, 180+ days) — the slow movers.", perm: "report.stock_value", dated: false,
    params: async () => [groupParam(AGE_GROUPS, "product")], run: stockAgeing },
  { slug: "low-stock", title: "Low stock", group: "stock", description: "Products at or below their reorder level / alert quantity per location, with the suggested reorder quantity.", perm: "report.stock", dated: false, run: lowStock },
  { slug: "opening-stock", title: "Opening stock", group: "stock", description: "Opening stock value by location, category or product, and the products that still have no opening stock.", perm: "report.stock_value", dated: false,
    links: [{ label: "Opening stock", href: "/inventory/opening-stock", perm: "stock.opening.create" }],
    params: async () => [groupParam(OPEN_GROUPS, "location")], run: openingStock },
];
