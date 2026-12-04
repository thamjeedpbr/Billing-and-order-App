import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { Column, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope, pick, n2 } from "@/lib/reports/sql";
import Decimal from "decimal.js";

/**
 * Tax reports (modules/reports.md §Tax, tax-and-invoice-templates.md Part 1). Every figure is read from what the
 * document stored at billing time — never recomputed from today's rules:
 *   • `document_lines.unit_price_exc` / `unit_tax` are per unit, so a line's taxable value is qty × unit_price_exc and
 *     its tax is qty × unit_tax;
 *   • `document_lines.tax_breakup` is `[{component, rate, amount}]` where `amount` is already the whole line's amount
 *     for that component (services/documents.ts multiplies the per-unit breakup by qty), so Σ amounts = qty × unit_tax;
 *   • `documents.tax_amount` is Σ line tax and `documents.tax_breakup` the same components aggregated per document —
 *     less a bill discount's share since 2026-10-14, so every line figure here is scaled by the document's factor (KF).
 * Output tax = sales side (invoices − credit notes); input tax = purchase side (billed purchases − debit notes) plus the
 * tax on final expenses.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Sales side: final invoices and credit notes. Purchase side: billed purchases and final debit notes. */
export const SALES_DOCS = sql`(d.type in ('sale', 'sale_return') and d.status = 'final')`;
export const PURCHASE_DOCS = sql`((d.type = 'purchase' and d.status in ('received', 'partially_received')) or (d.type = 'purchase_return' and d.status = 'final'))`;
/** Returns count negative on their side. */
const SIGN = sql`(case when d.type in ('sale_return', 'purchase_return') then -1 else 1 end)`;

/**
 * Per document: the share of its lines' tax it actually charges (tax_amount ÷ Σ line tax). A bill discount lowers the
 * taxable value and the tax of every line by the same share (documents.ts computeTotals); 1 when there is none and for
 * documents billed before 2026-10-14. Alias `kf.k`, on a query with `d`.
 */
export const KF = sql`cross join lateral (select case when s.lt > 0.0001 then least((d.tax_amount - d.charges_tax) / s.lt, 1) else 1 end as k
  from (select sum(x.quantity * x.unit_tax) as lt from document_lines x where x.document_id = d.id) s) kf`;

/**
 * Used phones sold under the GST margin scheme (used_margin_lines, modules/used-devices.md §Tax): the part of the
 * price without tax that is the seller's price is not taxable — only the margin is. 0 for every other line; a credit
 * note line finds the row of the sale line it came from.
 */
export const UNTAXED = sql`coalesce((select dl.unit_price_exc - ml.taxable from used_margin_lines ml where ml.document_line_id in (dl.id, dl.source_line_id) limit 1), 0)`;

export function docWhere(session: Session, f: ReportFilters, docs: SQL): SQL {
  return sql`d.business_id = ${bidOf(session)} and ${docs} and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
}

// ---------------------------------------------------------------- tax: output vs input per category
async function taxReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const rows = await db.execute<Row>(sql`
    select coalesce(tc.name, 'No tax') as category, coalesce(tc.nominal_rate, 0) as rate,
      sum(case d.type when 'sale' then dl.quantity * (dl.unit_price_exc - ${UNTAXED}) * kf.k when 'sale_return' then -dl.quantity * (dl.unit_price_exc - ${UNTAXED}) * kf.k else 0 end) as taxable_sales,
      sum(case d.type when 'sale' then dl.quantity * dl.unit_tax * kf.k when 'sale_return' then -dl.quantity * dl.unit_tax * kf.k else 0 end) as output_tax,
      sum(case d.type when 'purchase' then dl.quantity * dl.unit_price_exc * kf.k when 'purchase_return' then -dl.quantity * dl.unit_price_exc * kf.k else 0 end) as taxable_purchases,
      sum(case d.type when 'purchase' then dl.quantity * dl.unit_tax * kf.k when 'purchase_return' then -dl.quantity * dl.unit_tax * kf.k else 0 end) as input_tax
    from document_lines dl
    join documents d on d.id = dl.document_id
    left join tax_categories tc on tc.id = dl.tax_category_id
    ${KF}
    where ${docWhere(session, f, sql`(${SALES_DOCS} or ${PURCHASE_DOCS})`)}
    group by tc.id, tc.name, tc.nominal_rate
    order by coalesce(tc.nominal_rate, 0), 1`);
  const [exp] = await db.execute<{ taxable: string; tax: string }>(sql`
    select coalesce(sum(d.grand_total - d.tax_amount), 0) as taxable, coalesce(sum(d.tax_amount), 0) as tax
    from documents d
    where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`);
  // decimal arithmetic (review L3), back to numbers only for display
  for (const r of rows) r.net = n2(new Decimal(String(r.output_tax ?? 0)).minus(String(r.input_tax ?? 0)).toNumber());
  const expTax = new Decimal(exp?.tax ?? 0);
  rows.push({ category: "Expenses", rate: null, taxable_sales: null, output_tax: null, taxable_purchases: n2(new Decimal(exp?.taxable ?? 0).toNumber()), input_tax: n2(expTax.toNumber()), net: n2(expTax.neg().toNumber()) });
  const sumD = (k: string) => rows.reduce((a, r) => a.plus(String(r[k] ?? 0) || 0), new Decimal(0));
  const output = sumD("output_tax").toNumber(), input = sumD("input_tax").toNumber(), net = sumD("output_tax").minus(sumD("input_tax")).toNumber();
  return {
    columns: [
      { key: "category", label: "Tax category" }, { key: "rate", label: "Rate", kind: "pct", noTotal: true },
      { key: "taxable_sales", label: "Taxable sales", kind: "money" }, { key: "output_tax", label: "Output tax", kind: "money" },
      { key: "taxable_purchases", label: "Taxable purchases", kind: "money" }, { key: "input_tax", label: "Input tax", kind: "money" },
      { key: "net", label: "Net payable", kind: "money" },
    ],
    rows,
    totals: { category: "Total", taxable_sales: n2(sumD("taxable_sales").toNumber()), output_tax: n2(output), taxable_purchases: n2(sumD("taxable_purchases").toNumber()), input_tax: n2(input), net: n2(net) },
    kpis: [
      { label: "Output tax", value: n2(output), hint: "On sales, credit notes netted" },
      { label: "Input tax", value: n2(input), hint: "On purchases and expenses, debit notes netted" },
      { label: "Net payable", value: n2(net), tone: net > 0.005 ? "amber" : net < -0.005 ? "green" : "neutral", hint: net < -0.005 ? "Input exceeds output (credit)" : undefined },
    ],
    note: "Output tax = tax charged on final invoices less credit notes; input tax = tax on received purchases less debit notes, plus the tax on final expenses (the Expenses row). Lines billed without a tax category appear as \"No tax\". Net payable = output − input.",
  };
}

// ---------------------------------------------------------------- GST sales / purchases
const GST_GROUPS = ["invoice", "hsn", "rate", "customer"] as const;
type GstGroup = (typeof GST_GROUPS)[number];
type Side = "sales" | "purchases";

const MONEY_COLS: Column[] = [
  { key: "taxable", label: "Taxable value", kind: "money" }, { key: "cgst", label: "CGST", kind: "money" }, { key: "sgst", label: "SGST", kind: "money" },
  { key: "igst", label: "IGST", kind: "money" }, { key: "cess", label: "CESS", kind: "money" }, { key: "other", label: "Other tax", kind: "money" },
  { key: "tax", label: "Total tax", kind: "money" }, { key: "value", label: "Invoice value", kind: "money" },
];
const MONEY_KEYS = MONEY_COLS.map((c) => c.key);

async function gstReport(session: Session, f: ReportFilters, side: Side): Promise<ReportResult> {
  const db = await getDb();
  const g = pick(f.params.groupBy, GST_GROUPS, "invoice");
  const sales = side === "sales";
  const partyLabel = sales ? "Customer" : "Supplier";
  const docLabel = sales ? "Invoice" : "Purchase";
  const typeLabel = sales ? sql`case d.type when 'sale' then 'Invoice' else 'Credit note' end` : sql`case d.type when 'purchase' then 'Purchase' else 'Debit note' end`;
  const base = sales ? sql`'/sales/'` : sql`'/purchases/'`;
  const noParty = sales ? sql`'Walk-in'` : sql`'No supplier'`;

  // One row per line with the stored breakup split into the GST components; anything else (or a line whose breakup is
  // empty) lands in `other`, so the components always add up to the line's tax.
  const lines = sql`
    select d.id as doc_id, d.doc_date, coalesce(d.doc_no, '#' || d.id) as doc_no, ${typeLabel} as doc_type,
      ${base} || coalesce(d.parent_id, d.id) as doc_href,
      coalesce(c.id, 0) as contact_id, coalesce(c.display_name, ${noParty}) as party, c.tax_number as gstin,
      (select coalesce(a.state, a.state_code) from contact_addresses a where a.contact_id = c.id order by a.is_default_billing desc, a.id limit 1) as place,
      p.hsn_code as hsn, dl.tax_rate as rate,
      ${SIGN} * kf.k * dl.quantity * (dl.unit_price_exc - ${sales ? UNTAXED : sql`0`}) as taxable,
      ${SIGN} * kf.k * dl.quantity * dl.unit_tax as tax,
      ${SIGN} * kf.k * b.cgst as cgst, ${SIGN} * kf.k * b.sgst as sgst, ${SIGN} * kf.k * b.igst as igst, ${SIGN} * kf.k * b.cess as cess,
      ${SIGN} * kf.k * (dl.quantity * dl.unit_tax - b.known) as other
    from document_lines dl
    join documents d on d.id = dl.document_id
    join products p on p.id = dl.product_id
    left join contacts c on c.id = d.contact_id
    ${KF}
    cross join lateral (
      select
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cgst'), 0) as cgst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'sgst'), 0) as sgst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'igst'), 0) as igst,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cess'), 0) as cess,
        coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') in ('cgst', 'sgst', 'igst', 'cess')), 0) as known
      from jsonb_array_elements(case when jsonb_typeof(dl.tax_breakup) = 'array' then dl.tax_breakup else '[]'::jsonb end) e) b
    where ${docWhere(session, f, sales ? SALES_DOCS : PURCHASE_DOCS)}`;

  const sums = sql`sum(l.taxable) as taxable, sum(l.cgst) as cgst, sum(l.sgst) as sgst, sum(l.igst) as igst, sum(l.cess) as cess, sum(l.other) as other, sum(l.tax) as tax, sum(l.taxable + l.tax) as value`;
  const query = {
    invoice: sql`select l.doc_date, l.doc_no, l.doc_href as _href, l.doc_type, l.party, l.gstin, l.place, string_agg(distinct l.hsn, ', ') as hsn, l.rate, ${sums}
      from (${lines}) l group by l.doc_id, l.doc_date, l.doc_no, l.doc_href, l.doc_type, l.party, l.gstin, l.place, l.rate
      order by l.doc_date desc, l.doc_id desc, l.rate`,
    hsn: sql`select coalesce(l.hsn, '—') as hsn, l.rate, count(distinct l.doc_id)::int as invoices, ${sums}
      from (${lines}) l group by 1, 2 order by 1, 2`,
    rate: sql`select l.rate, count(distinct l.doc_id)::int as invoices, ${sums}
      from (${lines}) l group by 1 order by 1`,
    customer: sql`select l.party, case when l.contact_id > 0 then '/contacts/' || l.contact_id end as _href, l.gstin, l.place, count(distinct l.doc_id)::int as invoices, ${sums}
      from (${lines}) l group by l.contact_id, l.party, l.gstin, l.place order by taxable desc`,
  }[g];
  const rows = await db.execute<Row>(sql`${query} limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;

  const head: Record<GstGroup, Column[]> = {
    invoice: [
      { key: "doc_date", label: "Date", kind: "datetime" }, { key: "doc_no", label: docLabel, kind: "mono", href: "_href" }, { key: "doc_type", label: "Type" },
      { key: "party", label: partyLabel }, { key: "gstin", label: "GSTIN", kind: "mono" }, { key: "place", label: "Place" }, { key: "hsn", label: "HSN" }, { key: "rate", label: "Rate", kind: "pct", noTotal: true },
    ],
    hsn: [{ key: "hsn", label: "HSN" }, { key: "rate", label: "Rate", kind: "pct", noTotal: true }, { key: "invoices", label: `${docLabel}s`, kind: "int" }],
    rate: [{ key: "rate", label: "Rate", kind: "pct", noTotal: true }, { key: "invoices", label: `${docLabel}s`, kind: "int" }],
    customer: [{ key: "party", label: partyLabel, href: "_href" }, { key: "gstin", label: "GSTIN", kind: "mono" }, { key: "place", label: "Place" }, { key: "invoices", label: `${docLabel}s`, kind: "int" }],
  };
  const sum = (k: string) => rows.reduce((a, r) => a.plus(String(r[k] ?? 0) || 0), new Decimal(0)).toNumber();
  const t = Object.fromEntries(MONEY_KEYS.map((k) => [k, sum(k)])) as Record<string, number>;
  const known = t.cgst! + t.sgst! + t.igst! + t.cess!;
  const noBreakup = Math.abs(t.other!) > 0.005 && Math.abs(known) < 0.005;

  const negDoc = sales ? "credit notes" : "debit notes";
  const per = { invoice: `one row per ${docLabel.toLowerCase()} and rate`, hsn: "grouped by HSN and rate", rate: "grouped by rate", customer: `grouped by ${partyLabel.toLowerCase()}` }[g];
  return {
    columns: [...head[g], ...MONEY_COLS],
    rows, truncated,
    kpis: [
      { label: "Taxable value", value: n2(t.taxable!) }, { label: "Total tax", value: n2(t.tax!) },
      { label: "CGST", value: n2(t.cgst!) }, { label: "SGST", value: n2(t.sgst!) }, { label: "IGST", value: n2(t.igst!) },
    ],
    note: `${sales ? "Final invoices" : "Received purchases"} and ${negDoc} (negative) in the window, ${per}. Taxable value is net of line discounts and before tax; CGST/SGST/IGST/CESS come from the tax breakup stored on each line, any other component goes to "Other tax".`
      + (noBreakup ? " These lines carry a tax amount but no component breakup, so their whole tax is shown under Other tax." : "")
      + (truncated ? ` Only the first ${MAX} rows are shown — narrow the range or group by rate.` : ""),
  };
}

const gstParams = (side: Side) => async (): Promise<Array<{ key: string; label: string; options: Array<{ value: string; label: string }>; default: string }>> => [{
  key: "groupBy", label: "Group by", default: "invoice",
  options: [
    { value: "invoice", label: side === "sales" ? "Invoice" : "Purchase" }, { value: "hsn", label: "HSN" }, { value: "rate", label: "Rate" },
    { value: "customer", label: side === "sales" ? "Customer" : "Supplier" },
  ],
}];

export const TAX_REPORTS: ReportDef[] = [
  { slug: "tax", title: "Tax report", group: "tax", description: "Output tax on sales against input tax on purchases and expenses, per tax category, with the net payable.", perm: "report.tax", defaultRange: "this_month",
    run: taxReport },
  { slug: "gst-sales", title: "GST sales", group: "tax", taxSystems: ["gst"], description: "Taxable value and CGST / SGST / IGST / CESS per invoice and rate, or summarised by HSN, rate or customer (GSTR-1 working).", perm: "report.gst_sales", defaultRange: "this_month",
    links: [{ label: "Sales list", href: "/sales", perm: "sale.view_own" }], params: gstParams("sales"), run: (s, f) => gstReport(s, f, "sales") },
  { slug: "gst-purchases", title: "GST purchases", group: "tax", taxSystems: ["gst"], description: "Taxable value and CGST / SGST / IGST / CESS per received purchase and rate, or summarised by HSN, rate or supplier (input credit working).", perm: "report.gst_purchase", defaultRange: "this_month",
    links: [{ label: "Purchases list", href: "/purchases", perm: "purchase.view_all" }], params: gstParams("purchases"), run: (s, f) => gstReport(s, f, "purchases") },
];
