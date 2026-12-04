import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { Column, ParamDef, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { localDate } from "@/lib/reports/range";
import { locScope, window } from "@/lib/reports/sql";
import { docWhere, KF, PURCHASE_DOCS, SALES_DOCS, UNTAXED } from "./tax";
import { buildGstr1, buildGstr3b, gstr1Json, ownStateOf, B2CL_LIMIT, type DocSeries, type Gstr1, type InLine, type Invoice, type OutLine } from "@/lib/gst/returns";
import { parsePeriod, periodOptions, type Period } from "@/lib/gst/period";
import { stateLabel, validGstin } from "@/lib/gst/states";
import Decimal from "decimal.js";

/**
 * GST returns (docs/modules/reports.md §GST returns): GSTR-1 tables + the JSON the portal uploads, and the books' side
 * of GSTR-3B. Lines are read the way the GST sales / purchases reports read them (stored breakup, bill-discount factor,
 * margin-scheme taxable value); the sorting into tables is the pure `lib/gst/returns.ts`.
 *
 * Small bills to buyers without a GSTIN (≤ the B2CL limit, also through their invoice for a credit note) only ever land
 * in B2CS, Table 8 and the B2C HSN tab, so they are summed in SQL per customer, kind and location instead of read line
 * by line — a supermarket month stays a few thousand rows.
 */

const bid = (s: Session) => s.business!.id;

async function periodParam(session: Session): Promise<ParamDef[]> {
  const p = periodOptions(localDate(session.business?.timeZone ?? "Asia/Kolkata"));
  return [{ key: "period", label: "Return period", options: p.options, default: p.default }];
}
function periodOf(f: ReportFilters): Period { return parsePeriod(f.params.period) ?? parsePeriod(periodOptions(localDate(f.tz)).default)!; }
const inPeriod = (f: ReportFilters): ReportFilters => { const p = periodOf(f); return { ...f, from: p.from, to: p.to }; };

/** Components and GST rate of a line from its stored breakup (alias `b`, on a query with `dl`). */
const BREAKUP = sql`cross join lateral (
  select
    coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cgst'), 0) as cgst,
    coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'sgst'), 0) as sgst,
    coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'igst'), 0) as igst,
    coalesce(sum((e->>'amount')::numeric) filter (where lower(e->>'component') = 'cess'), 0) as cess,
    coalesce(sum((e->>'rate')::numeric) filter (where lower(e->>'component') in ('cgst', 'sgst', 'igst')), 0) as rate
  from jsonb_array_elements(case when jsonb_typeof(dl.tax_breakup) = 'array' then dl.tax_breakup else '[]'::jsonb end) e) b`;
const PARTY_STATE = sql`(select coalesce(nullif(trim(a.state_code), ''), a.state) from contact_addresses a where a.contact_id = c.id order by a.is_default_billing desc, a.id limit 1)`;

type OutRow = { doc_id: string | null; parent_id: string | null; kind: "sale" | "credit"; contact_id: string; party: string; gst_type: string; gstin: string | null; party_state: string | null; loc_state: string | null;
  doc_no: string | null; date: string; doc_value: string; parent_value: string | null; hsn: string | null; product: string; unit: string | null; rate: string; category: string | null;
  qty: string; taxable: string; cgst: string; sgst: string; igst: string; cess: string; docs: string };

async function businessGstin(session: Session): Promise<string | null> {
  const db = await getDb();
  const [b] = await db.execute<{ gstin: string | null }>(sql`select nullif(upper(trim(tax_number_1)), '') as gstin from businesses where id = ${bid(session)}`);
  return b?.gstin ?? null;
}

async function outLines(session: Session, f: ReportFilters, gstin: string | null): Promise<{ lines: OutLine[]; links: Map<number, string> }> {
  const db = await getDb();
  const rows = await db.execute<OutRow>(sql`
    with l as (
      select d.id as doc_id, d.parent_id, case when d.type = 'sale' then 'sale' else 'credit' end as kind,
        coalesce(d.doc_no, '#' || d.id) as doc_no, to_char(d.doc_date at time zone ${f.tz}, 'YYYY-MM-DD') as date,
        d.grand_total as doc_value, pd.grand_total as parent_value,
        coalesce(c.id, 0) as contact_id, coalesce(c.display_name, 'Walk-in') as party, coalesce(c.gst_type, 'unregistered') as gst_type,
        nullif(upper(trim(c.tax_number)), '') as gstin, ${PARTY_STATE} as party_state, loc.state_code as loc_state,
        nullif(trim(p.hsn_code), '') as hsn, p.name as product, u.short_name as unit,
        dl.quantity as qty,
        kf.k * dl.quantity * (dl.unit_price_exc - ${UNTAXED}) as taxable,
        kf.k * b.cgst as cgst, kf.k * b.sgst as sgst, kf.k * b.igst as igst, kf.k * b.cess as cess,
        case when b.rate > 0 then b.rate else coalesce(tc.nominal_rate, 0) end as rate, tc.name as category,
        (nullif(trim(c.tax_number), '') is null and coalesce(c.gst_type, 'unregistered') not in ('export', 'sez')
          and coalesce(pd.grand_total, d.grand_total) <= ${B2CL_LIMIT}) as grp
      from document_lines dl
      join documents d on d.id = dl.document_id
      join products p on p.id = dl.product_id
      left join documents pd on pd.id = d.parent_id
      left join contacts c on c.id = d.contact_id
      left join locations loc on loc.id = d.location_id
      left join units u on u.id = coalesce(dl.unit_id, p.unit_id) -- lines billed in the product's own unit store none
      left join tax_categories tc on tc.id = dl.tax_category_id
      ${KF}
      ${BREAKUP}
      where ${docWhere(session, f, SALES_DOCS)}
    )
    select case when grp then null else doc_id end as doc_id, case when grp then null else max(parent_id) end as parent_id, kind,
      contact_id, party, gst_type, gstin, party_state, loc_state,
      case when grp then null else doc_no end as doc_no, max(date) as date,
      case when grp then 0 else max(doc_value) end as doc_value, case when grp then null else max(parent_value) end as parent_value,
      hsn, min(product) as product, unit, rate, category,
      sum(qty) as qty, sum(taxable) as taxable, sum(cgst) as cgst, sum(sgst) as sgst, sum(igst) as igst, sum(cess) as cess,
      count(distinct doc_id) as docs
    from l
    group by grp, case when grp then null else doc_id end, kind, contact_id, party, gst_type, gstin, party_state, loc_state,
      case when grp then null else doc_no end, hsn, unit, rate, category`);

  const synthetic = new Map<string, number>();
  const links = new Map<number, string>();
  const lines = rows.map((r): OutLine => {
    let docId: number;
    if (r.doc_id) { docId = Number(r.doc_id); links.set(docId, `/sales/${r.parent_id ?? r.doc_id}`); }
    else {
      const k = `${r.kind}|${r.contact_id}|${r.loc_state ?? ""}`;
      if (!synthetic.has(k)) synthetic.set(k, -(synthetic.size + 1));
      docId = synthetic.get(k)!;
    }
    return {
      docId, kind: r.kind, docNo: r.doc_no ?? (r.kind === "sale" ? "Small B2C bills" : "Credit notes on small B2C bills"), date: r.date,
      docValue: r.doc_value, parentValue: r.parent_value, party: r.party, gstType: r.gst_type, gstin: r.gstin, partyState: r.party_state,
      ownState: ownStateOf(r.loc_state, gstin), hsn: r.hsn, product: r.product, unit: r.unit, qty: r.qty,
      taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, cess: r.cess, rate: r.rate, category: r.category,
    };
  });
  return { lines, links };
}

async function inLines(session: Session, f: ReportFilters, gstin: string | null): Promise<InLine[]> {
  const db = await getDb();
  const rows = await db.execute<{ kind: "purchase" | "debit"; gst_type: string; party_state: string | null; loc_state: string | null; rate: string; category: string | null; taxable: string; cgst: string; sgst: string; igst: string; cess: string }>(sql`
    select case when d.type = 'purchase' then 'purchase' else 'debit' end as kind, coalesce(c.gst_type, 'unregistered') as gst_type,
      ${PARTY_STATE} as party_state, loc.state_code as loc_state,
      case when b.rate > 0 then b.rate else coalesce(tc.nominal_rate, 0) end as rate, tc.name as category,
      sum(kf.k * dl.quantity * dl.unit_price_exc) as taxable, sum(kf.k * b.cgst) as cgst, sum(kf.k * b.sgst) as sgst, sum(kf.k * b.igst) as igst, sum(kf.k * b.cess) as cess
    from document_lines dl
    join documents d on d.id = dl.document_id
    left join contacts c on c.id = d.contact_id
    left join locations loc on loc.id = d.location_id
    left join tax_categories tc on tc.id = dl.tax_category_id
    ${KF}
    ${BREAKUP}
    where ${docWhere(session, f, PURCHASE_DOCS)}
    group by 1, 2, 3, 4, 5, 6`);
  return rows.map((r) => ({ kind: r.kind, gstType: r.gst_type, partyState: r.party_state, ownState: ownStateOf(r.loc_state, gstin), taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, cess: r.cess, rate: r.rate, category: r.category }));
}

/** Table 13 summed in SQL: numbered invoices and credit notes per series (number without its running digits). */
async function issuedSeries(session: Session, f: ReportFilters): Promise<DocSeries[]> {
  const db = await getDb();
  const rows = await db.execute<{ kind: string; first: string; last: string; total: string; cancelled: string }>(sql`
    with x as (
      select case when d.type = 'sale' then 'sale' else 'credit' end as kind, d.doc_no, d.status = 'cancelled' as cancelled,
        regexp_replace(d.doc_no, '[0-9]+$', '') as prefix, nullif(substring(d.doc_no from '[0-9]+$'), '')::numeric as n
      from documents d
      where d.business_id = ${bid(session)} and d.type in ('sale', 'sale_return') and d.status in ('final', 'cancelled') and d.doc_no is not null
        and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")})
    select kind, (array_agg(doc_no order by n nulls first, doc_no))[1] as first, (array_agg(doc_no order by n desc nulls last, doc_no desc))[1] as last,
      count(*) as total, count(*) filter (where cancelled) as cancelled
    from x group by kind, prefix order by kind desc, prefix`);
  return rows.map((r) => ({ nature: r.kind === "credit" ? 5 : 1, label: r.kind === "credit" ? "Credit note" : "Invoices for outward supply", from: r.first, to: r.last, total: Number(r.total), cancelled: Number(r.cancelled) }));
}

async function expenseTax(session: Session, f: ReportFilters): Promise<string> {
  const db = await getDb();
  const [e] = await db.execute<{ tax: string }>(sql`select coalesce(sum(d.tax_amount), 0) as tax from documents d
    where d.business_id = ${bid(session)} and d.type = 'expense' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`);
  return e?.tax ?? "0";
}

async function loadGstr1(session: Session, f0: ReportFilters) {
  const f = inPeriod(f0);
  const gstin = await businessGstin(session);
  const [{ lines, links }, docs] = await Promise.all([outLines(session, f, gstin), issuedSeries(session, f)]);
  return { gstin, period: periodOf(f0), r: buildGstr1(lines, docs, { gstin }), links };
}

// ---------------------------------------------------------------- GSTR-1 report

const AMT: Column[] = [
  { key: "txval", label: "Taxable value", kind: "money" }, { key: "iamt", label: "IGST", kind: "money" }, { key: "camt", label: "CGST", kind: "money" },
  { key: "samt", label: "SGST", kind: "money" }, { key: "csamt", label: "Cess", kind: "money" },
];
const AMT_KEYS = ["txval", "iamt", "camt", "samt", "csamt"] as const;

function invoiceRows(invs: Invoice[], links: Map<number, string>, extra?: (i: Invoice) => Row): Row[] {
  return invs.flatMap((i) => i.items.map((it) => ({
    gstin: i.gstin, party: i.party, no: i.no, _href: links.get(i.docId) ?? null, date: i.date, value: i.value, pos: stateLabel(i.pos), rt: it.rt,
    ...(extra?.(i) ?? {}), txval: it.txval, iamt: it.iamt, camt: it.camt, samt: it.samt, csamt: it.csamt,
  })));
}
const invCols = (no: string, extra: Column[] = [], withGstin = true): Column[] => [
  ...(withGstin ? [{ key: "gstin", label: "GSTIN", kind: "mono" } as Column] : []), { key: "party", label: "Customer" },
  { key: "no", label: no, kind: "mono", href: "_href" }, { key: "date", label: "Date", kind: "date" },
  { key: "value", label: `${no} value`, kind: "money", noTotal: true }, { key: "pos", label: "Place of supply" }, ...extra,
  { key: "rt", label: "Rate", kind: "pct", noTotal: true }, ...AMT,
];
function totalsOf(rows: Row[], label: string): Row {
  const t: Row = { [Object.keys(rows[0] ?? {})[0] ?? "label"]: label };
  for (const k of AMT_KEYS) t[k] = rows.reduce((a, r) => a.plus(String(r[k] ?? 0) || 0), new Decimal(0)).toFixed(2);
  return t;
}
const sumItems = (invs: Invoice[]) => {
  const a = { txval: new Decimal(0), iamt: new Decimal(0), camt: new Decimal(0), samt: new Decimal(0), csamt: new Decimal(0) };
  for (const i of invs) for (const it of i.items) for (const k of AMT_KEYS) a[k] = a[k].plus(it[k]);
  return Object.fromEntries(AMT_KEYS.map((k) => [k, a[k].toDecimalPlaces(2).toNumber()])) as Record<(typeof AMT_KEYS)[number], number>;
};

function summary(r: Gstr1, f: ReportFilters): Row[] {
  const qs = (view: string) => `?${new URLSearchParams({ view, period: periodOf(f).value, ...(f.locationId ? { locationId: String(f.locationId) } : {}) })}`;
  const row = (section: string, label: string, records: number, a: { txval: number; iamt: number; camt: number; samt: number; csamt: number }, view: string): Row =>
    ({ section, label, records, txval: a.txval.toFixed(2), iamt: a.iamt.toFixed(2), camt: a.camt.toFixed(2), samt: a.samt.toFixed(2), csamt: a.csamt.toFixed(2), _href: qs(view) });
  const b2cs = r.b2cs.reduce((a, x) => { for (const k of AMT_KEYS) a[k] += x[k]; return a; }, { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 });
  const hsn = (rows: typeof r.hsnB2b) => rows.reduce((a, x) => { for (const k of AMT_KEYS) a[k] += x[k]; return a; }, { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 });
  const nil = r.nil.reduce((a, n) => a + n.nil + n.expt + n.ngsup, 0);
  const z = { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
  return [
    row("4A, 4B", "B2B invoices (buyers with a GSTIN, SEZ included)", r.b2b.length, sumItems(r.b2b), "b2b"),
    row("5", `B2C large invoices (inter-state, over ₹${B2CL_LIMIT.toLocaleString("en-IN")}, no GSTIN)`, r.b2cl.length, sumItems(r.b2cl), "b2cl"),
    row("6A", "Exports", r.exp.length, sumItems(r.exp), "exp"),
    row("7", "B2C others (net of their credit notes)", r.b2cs.length, b2cs, "b2cs"),
    row("8", "Nil rated, exempted and non-GST supplies", r.nil.length, { ...z, txval: nil }, "nil"),
    row("9B", "Credit notes to registered buyers (reduce the totals)", r.cdnr.length, sumItems(r.cdnr), "cdnr"),
    row("9B", "Credit notes to unregistered buyers (B2C large, exports)", r.cdnur.length, sumItems(r.cdnur), "cdnur"),
    row("12", "HSN summary — B2B tab", r.hsnB2b.length, hsn(r.hsnB2b), "hsn"),
    row("12", "HSN summary — B2C tab", r.hsnB2c.length, hsn(r.hsnB2c), "hsn"),
    row("13", "Documents issued (series)", r.docs.length, z, "docs"),
  ];
}

async function gstr1Report(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { r, links, period, gstin } = await loadGstr1(session, f);
  const net = (k: (typeof AMT_KEYS)[number]) => {
    const pos = sumItems(r.b2b)[k] + sumItems(r.b2cl)[k] + sumItems(r.exp)[k] + r.b2cs.reduce((a, x) => a + x[k], 0);
    return pos - sumItems(r.cdnr)[k] - sumItems(r.cdnur)[k];
  };
  const tax = net("iamt") + net("camt") + net("samt") + net("csamt");
  const kpis: ReportResult["kpis"] = [
    { label: "Return period", value: period.label, kind: "text", hint: `fp ${period.fp}` },
    { label: "Business GSTIN", value: gstin ?? "—", kind: "text", tone: validGstin(gstin) ? "neutral" : "red" },
    { label: "Taxable value", value: net("txval").toFixed(2), hint: "Invoices less credit notes, nil rated excluded" },
    { label: "Total tax", value: tax.toFixed(2) },
    { label: "Problems", value: String(r.issues.length), kind: "int", tone: r.issues.length ? "red" : "green", hint: r.issues.length ? "See the Check tab before uploading" : "None found" },
  ];
  const posNote = "Place of supply: the buyer's state for inter-state bills (address state code, else the GSTIN), ours for the rest.";
  switch (f.view) {
    case "b2b": { const rows = invoiceRows(r.b2b, links, (i) => ({ typ: i.invTyp === "R" ? "Regular" : i.invTyp === "SEWP" ? "SEZ with payment" : "SEZ without payment" }));
      return { columns: invCols("Invoice", [{ key: "typ", label: "Invoice type" }]), rows, totals: totalsOf(rows, "Total"), kpis, note: `One row per invoice and rate. ${posNote} Reverse charge is always N.` }; }
    case "b2cl": { const rows = invoiceRows(r.b2cl, links);
      return { columns: invCols("Invoice", [], false), rows, totals: totalsOf(rows, "Total"), kpis, note: `Inter-state invoices over ₹${B2CL_LIMIT.toLocaleString("en-IN")} to buyers without a GSTIN. ${posNote}` }; }
    case "exp": { const rows = invoiceRows(r.exp, links, (i) => ({ typ: (i as typeof r.exp[number]).expTyp === "WPAY" ? "With payment of IGST" : "Without payment (LUT / bond)" }));
      return { columns: invCols("Invoice", [{ key: "typ", label: "Export type" }], false), rows, totals: totalsOf(rows, "Total"), kpis, note: "Customers marked Export. Shipping bill number, date and port are not recorded — add them in the offline tool or on the portal if you have them." }; }
    case "cdnr": { const rows = invoiceRows(r.cdnr, links);
      return { columns: invCols("Credit note"), rows, totals: totalsOf(rows, "Total"), kpis, note: "Sales returns to buyers with a GSTIN; note type C, reverse charge N." }; }
    case "cdnur": { const rows = invoiceRows(r.cdnur, links, (i) => ({ typ: (i as typeof r.cdnur[number]).typ }));
      return { columns: invCols("Credit note", [{ key: "typ", label: "UR type" }], false), rows, totals: totalsOf(rows, "Total"), kpis, note: "Credit notes on B2C large invoices and on exports. Credit notes on small B2C bills are netted into B2C others." }; }
    case "b2cs": { const rows: Row[] = r.b2cs.map((x) => ({ typ: x.splyTy === "INTER" ? "Inter-state" : "Intra-state", pos: stateLabel(x.pos), rt: x.rt, txval: x.txval, iamt: x.iamt, camt: x.camt, samt: x.samt, csamt: x.csamt }));
      return { columns: [{ key: "typ", label: "Supply" }, { key: "pos", label: "Place of supply" }, { key: "rt", label: "Rate", kind: "pct", noTotal: true }, ...AMT], rows, totals: totalsOf(rows, "Total"), kpis, note: "Every other sale to buyers without a GSTIN, per place of supply and rate, net of the credit notes on them. Type OE (not through an e-commerce operator)." }; }
    case "nil": { const label = { INTRB2B: "Inter-state supplies to registered persons", INTRAB2B: "Intra-state supplies to registered persons", INTRB2C: "Inter-state supplies to unregistered persons", INTRAB2C: "Intra-state supplies to unregistered persons" };
      const rows: Row[] = r.nil.map((n) => ({ typ: label[n.splyTy], nil: n.nil, expt: n.expt, ngsup: n.ngsup }));
      return { columns: [{ key: "typ", label: "Description" }, { key: "nil", label: "Nil rated", kind: "money" }, { key: "expt", label: "Exempted", kind: "money" }, { key: "ngsup", label: "Non-GST", kind: "money" }], rows, kpis, note: "0% lines. A tax category named \"Exempt…\" counts as exempted, \"Non-GST…\" as non-GST, any other 0% one as nil rated." }; }
    case "hsn": { const rows: Row[] = [...r.hsnB2b.map((h) => ({ tab: "B2B", ...h })), ...r.hsnB2c.map((h) => ({ tab: "B2C", ...h }))].map((h) => ({ tab: h.tab, hsn: h.hsn, desc: h.desc, uqc: h.uqc, qty: h.qty, rt: h.rt, txval: h.txval, iamt: h.iamt, camt: h.camt, samt: h.samt, csamt: h.csamt }));
      return { columns: [{ key: "tab", label: "Tab" }, { key: "hsn", label: "HSN / SAC", kind: "mono" }, { key: "desc", label: "Description" }, { key: "uqc", label: "UQC" }, { key: "qty", label: "Quantity", kind: "qty", noTotal: true }, { key: "rt", label: "Rate", kind: "pct", noTotal: true }, ...AMT], rows, totals: totalsOf(rows, "Total"), kpis,
        note: "Table 12 per HSN, unit and rate, credit notes netted. B2B tab = buyers with a GSTIN, B2C tab = everyone else. UQC comes from the line's unit (OTH when it has no GST code); SAC codes (99…) are services with UQC NA." }; }
    case "docs": { const rows: Row[] = r.docs.map((d) => ({ label: d.label, from: d.from, to: d.to, total: d.total, cancelled: d.cancelled, net: d.total - d.cancelled }));
      return { columns: [{ key: "label", label: "Nature of document" }, { key: "from", label: "Sr. no. from", kind: "mono" }, { key: "to", label: "Sr. no. to", kind: "mono" }, { key: "total", label: "Total number", kind: "int" }, { key: "cancelled", label: "Cancelled", kind: "int" }, { key: "net", label: "Net issued", kind: "int" }], rows, kpis, note: "Numbered invoices and credit notes per series (the number without its running digits). Total = documents in the period, so a gap in a series is not counted." }; }
    case "check": { const rows: Row[] = r.issues.map((i) => ({ docNo: i.docNo ?? "", _href: i.docId && i.docId > 0 ? links.get(i.docId) ?? null : null, party: i.party ?? "", problem: i.problem }));
      return { columns: [{ key: "docNo", label: "Bill", kind: "mono", href: "_href" }, { key: "party", label: "Customer" }, { key: "problem", label: "Problem" }], rows, totals: null, kpis, note: rows.length ? "Fix these on the bill, customer, product or business settings, then download again." : "Nothing to fix — the file should upload as it is." }; }
    default:
      return { columns: [{ key: "section", label: "Table" }, { key: "label", label: "Section", href: "_href" }, { key: "records", label: "Records", kind: "int", noTotal: true }, ...AMT], rows: summary(r, f), totals: null, kpis,
        note: `Final invoices and credit notes dated in ${period.label}. Download the JSON and upload it on the GST portal: GSTR-1 → Prepare offline → Upload. Small B2C bills are summed per customer.` };
  }
}

async function gstr1Download(session: Session, f: ReportFilters): Promise<{ filename: string; type: string; body: string } | { error: string }> {
  const { r, period, gstin } = await loadGstr1(session, f);
  if (!validGstin(gstin)) return { error: "The business needs a valid GSTIN (Settings › Business, tax number) before the GSTR-1 file can be made." };
  return { filename: `GSTR1_${gstin}_${period.fp}.json`, type: "application/json; charset=utf-8", body: JSON.stringify(gstr1Json(r, gstin!, period.fp)) };
}

// ---------------------------------------------------------------- GSTR-3B report

async function gstr3bReport(session: Session, f0: ReportFilters): Promise<ReportResult> {
  const f = inPeriod(f0); const period = periodOf(f0);
  const gstin = await businessGstin(session);
  const [{ lines }, ins, exp] = await Promise.all([outLines(session, f, gstin), inLines(session, f, gstin), expenseTax(session, f)]);
  const b = buildGstr3b(lines, ins, { tax: exp });
  const taxOf = (pick: (x: (typeof b.rows)[number]) => boolean) => { const x = b.rows.find(pick); return x ? (x.iamt + x.camt + x.samt + x.csamt).toFixed(2) : "0.00"; };
  const balance = Number(taxOf((x) => x.label.startsWith("Balance")));
  const kpis: ReportResult["kpis"] = [
    { label: "Return period", value: period.label, kind: "text" },
    { label: "Output tax", value: taxOf((x) => x.label.startsWith("Tax payable")), hint: "3.1(a) + 3.1(b)" },
    { label: "ITC from purchases", value: taxOf((x) => x.code === "4(A)(5)"), hint: "Compare with GSTR-2B" },
    { label: "Balance before set-off", value: balance.toFixed(2), tone: balance > 0.005 ? "amber" : "green", hint: balance < -0.005 ? "Credit left to carry forward" : undefined },
  ];
  if (f0.view === "states") {
    const rows: Row[] = b.states.map((s) => ({ pos: stateLabel(s.pos), unregTxval: s.unregTxval, unregIamt: s.unregIamt, compTxval: s.compTxval, compIamt: s.compIamt }));
    return { columns: [{ key: "pos", label: "Place of supply" }, { key: "unregTxval", label: "Unregistered: taxable", kind: "money" }, { key: "unregIamt", label: "Unregistered: IGST", kind: "money" }, { key: "compTxval", label: "Composition: taxable", kind: "money" }, { key: "compIamt", label: "Composition: IGST", kind: "money" }], rows, kpis,
      note: "Table 3.2 — inter-state taxable supplies to unregistered and composition buyers (part of 3.1(a)), per place of supply. UIN holders are not recorded." };
  }
  const rows: Row[] = b.rows.map((x) => ({ code: x.code, label: x.label, txval: x.txval, iamt: x.iamt, camt: x.camt, samt: x.samt, csamt: x.csamt, note: x.note ?? "" }));
  return { columns: [{ key: "code", label: "Table" }, { key: "label", label: "Nature of supplies" }, ...AMT, { key: "note", label: "Note" }], rows, totals: null, kpis,
    note: `The books' figures for ${period.label} to type into GSTR-3B on the portal. Input tax credit is what the purchase bills charged — the portal's GSTR-2B decides what you may claim, so compare 4(A)(5) with it first.` };
}

export const GSTR_REPORTS: ReportDef[] = [
  { slug: "gstr-1", title: "GSTR-1", group: "tax", taxSystems: ["gst"], description: "Outward supplies by GSTR-1 table — B2B, B2C large, B2C others, exports, credit notes, nil rated, HSN summary, documents issued — with a check list and the JSON file the GST portal uploads.",
    perm: "report.gst_sales", dated: false, params: periodParam, subtitle: (f) => periodOf(f).label,
    views: [
      { value: "summary", label: "Summary", hint: "Every table with its totals" }, { value: "b2b", label: "B2B", hint: "Table 4" }, { value: "b2cl", label: "B2C large", hint: "Table 5" },
      { value: "b2cs", label: "B2C others", hint: "Table 7" }, { value: "exp", label: "Exports", hint: "Table 6A" }, { value: "cdnr", label: "Credit notes (reg.)", hint: "Table 9B" },
      { value: "cdnur", label: "Credit notes (unreg.)", hint: "Table 9B" }, { value: "nil", label: "Nil / exempt", hint: "Table 8" }, { value: "hsn", label: "HSN", hint: "Table 12" },
      { value: "docs", label: "Documents", hint: "Table 13" }, { value: "check", label: "Check", hint: "Problems to fix before uploading" },
    ],
    links: [{ label: "GSTR-3B", href: "/reports/gstr-3b" }, { label: "GST sales", href: "/reports/gst-sales" }],
    download: { label: "Download JSON for the portal", run: gstr1Download }, run: gstr1Report },
  { slug: "gstr-3b", title: "GSTR-3B", group: "tax", taxSystems: ["gst"], description: "The books' side of GSTR-3B: outward supplies (3.1), inter-state supplies to unregistered buyers (3.2), input tax credit from purchases (4), exempt inward supplies (5) and the tax left to pay.",
    perm: "report.tax", dated: false, params: periodParam, subtitle: (f) => periodOf(f).label,
    views: [{ value: "summary", label: "Summary", hint: "Tables 3.1, 4, 5 and 6.1" }, { value: "states", label: "3.2 by state", hint: "Inter-state supplies to unregistered buyers" }],
    links: [{ label: "GSTR-1", href: "/reports/gstr-1" }, { label: "GST purchases", href: "/reports/gst-purchases" }], run: gstr3bReport },
];
