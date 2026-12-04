import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { locScope, window } from "@/lib/reports/sql";
import { vatPresetOf } from "@/lib/tax-system";
import { docWhere, KF, PURCHASE_DOCS, SALES_DOCS, UNTAXED } from "./tax";
import { LINE_TAX_CLASS } from "../tax-class";

/** Advance tax invoices and their credit notes (ZATCA, docs/36 §B2): VAT is due when an advance is received. */
const ADVANCE_DOCS = sql`(d.type = 'advance' and d.status = 'final')`;

/**
 * VAT return (docs/modules/tax-and-invoice-templates.md §Tax systems) — one report for every VAT country: output VAT
 * on sales against input VAT on purchases and expenses, with the net to pay. Lines are read like the GST reports
 * (stored tax, bill-discount factor, margin-scheme taxable value; credit / debit notes negative). A line's class is
 * frozen when it posts (document_lines.tax_class, tax-class.ts); lines from before are classed as it was then:
 *   • standard-rated (per rate) when it carries tax,
 *   • zero-rated when it carries none and the buyer is abroad (export) or its category is not "Exempt…",
 *   • exempt when its category is named "Exempt…".
 * The "By region" tab splits standard-rated sales by the location's state / emirate. UAE businesses also get the
 * VAT 201 itself (`uae-vat-201`, box 1a–14 with reverse charge).
 */

type Agg = {
  side: "out" | "in"; cls: "std" | "zero" | "exempt" | "rc"; rate: string; region: string | null; taxable: string; tax: string;
  /** Reverse-charge lines (category named "…reverse charge…"): the category's rate, and whether it is goods (VAT 201 box 6) or services (box 3). */
  rc_rate?: string | null; goods?: boolean | null;
};

async function load(session: Session, f: ReportFilters): Promise<{ rows: Agg[]; expenseTax: string; expenseNet: string }> {
  const db = await getDb();
  const rows = await db.execute<Agg>(sql`
    select l.side, l.cls, l.rate, l.region, l.rc_rate, l.goods, sum(l.taxable) as taxable, sum(l.tax) as tax
    from (
      select case when d.type in ('sale', 'sale_return', 'advance') then 'out' else 'in' end as side,
        -- the class frozen on the line when it posted (review M13, tax-class.ts)
        case when ${LINE_TAX_CLASS} like 'rc_%' then 'rc' else ${LINE_TAX_CLASS} end as cls,
        case when abs(dl.unit_tax) > 0.00001 then dl.tax_rate else 0 end as rate,
        nullif(trim(loc.state), '') as region,
        case when ${LINE_TAX_CLASS} like 'rc_%' then tc.nominal_rate end as rc_rate,
        case when ${LINE_TAX_CLASS} like 'rc_%' then ${LINE_TAX_CLASS} = 'rc_goods' end as goods,
        (case when d.type in ('sale_return', 'purchase_return') or d.sub_type = 'refund' then -1 else 1 end) * kf.k * dl.quantity
          * (dl.unit_price_exc - case when d.type in ('sale', 'sale_return') then ${UNTAXED} else 0 end) as taxable,
        (case when d.type in ('sale_return', 'purchase_return') or d.sub_type = 'refund' then -1 else 1 end) * kf.k * dl.quantity * dl.unit_tax as tax
      from document_lines dl
      join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
      left join locations loc on loc.id = d.location_id
      left join tax_categories tc on tc.id = dl.tax_category_id
      ${KF}
      where ${docWhere(session, f, sql`(${SALES_DOCS} or ${PURCHASE_DOCS} or ${ADVANCE_DOCS})`)}
      union all
      -- VAT inside shipping / other charges (documents.charges_tax): standard-rated output at the principal supply's rate
      select 'out', 'std', d.charges_tax_rate, nullif(trim(loc.state), ''), null::numeric, null::boolean,
        (case when d.type = 'sale_return' then -1 else 1 end) * (d.shipping_charges + coalesce((select sum((o->>'amount')::numeric) from jsonb_array_elements(d.other_charges) o), 0) - d.charges_tax),
        (case when d.type = 'sale_return' then -1 else 1 end) * d.charges_tax
      from documents d
      left join locations loc on loc.id = d.location_id
      where ${docWhere(session, f, SALES_DOCS)} and d.charges_tax <> 0
      union all
      -- ZATCA: a bill that used an advance deducted it (documents.meta.zatcaPrepaid) — that VAT was already due on the advance
      select 'out', case when (p->>'tax')::numeric <> 0 then 'std' when p->>'cat' = 'E' then 'exempt' else 'zero' end,
        case when (p->>'tax')::numeric <> 0 then (p->>'rate')::numeric else 0 end, nullif(trim(loc.state), ''), null::numeric, null::boolean,
        -(p->>'taxable')::numeric, -(p->>'tax')::numeric
      from documents d
      left join locations loc on loc.id = d.location_id
      cross join lateral jsonb_array_elements(coalesce(d.meta->'zatcaPrepaid', '[]'::jsonb)) p
      where ${docWhere(session, f, SALES_DOCS)}
    ) l
    group by 1, 2, 3, 4, 5, 6`);
  const [e] = await db.execute<{ tax: string; net: string }>(sql`
    select coalesce(sum(d.tax_amount), 0) as tax, coalesce(sum(d.grand_total - d.tax_amount) filter (where d.tax_amount <> 0), 0) as net from documents d
    where d.business_id = ${session.business!.id} and d.type = 'expense' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`);
  return { rows, expenseTax: e?.tax ?? "0", expenseNet: e?.net ?? "0" };
}

const D = (v: string | number | null | undefined) => new Decimal(v || 0);

const m2 = (d: Decimal) => d.toDecimalPlaces(2).toFixed(2);
const pct = (r: string) => `${D(r).toDecimalPlaces(2).toNumber()}%`;

export type VatBox = { box: string; label: string; net: string; vat: string; strong?: boolean };

/** The return's rows from the summed lines (pure; tests/vat-return.test.ts). */
export function vatBoxes(rows: Agg[], expenses: { tax: string; net: string }, tax = "VAT"): VatBox[] {
  const sum = (pick: (r: Agg) => boolean, k: "taxable" | "tax") => rows.filter(pick).reduce((a, r) => a.plus(D(r[k])), D(0));
  const rates = (side: "out" | "in") => [...new Set(rows.filter((r) => r.side === side && r.cls === "std").map((r) => D(r.rate).toFixed(4)))].sort((a, b) => Number(b) - Number(a));
  const out: VatBox[] = [];
  for (const r of rates("out")) out.push({ box: "Sales", label: `Standard-rated sales at ${pct(r)}`, net: m2(sum((x) => x.side === "out" && x.cls === "std" && D(x.rate).eq(r), "taxable")), vat: m2(sum((x) => x.side === "out" && x.cls === "std" && D(x.rate).eq(r), "tax")) });
  out.push({ box: "Sales", label: "Zero-rated sales (exports included)", net: m2(sum((x) => x.side === "out" && (x.cls === "zero" || x.cls === "rc"), "taxable")), vat: "0.00" });
  out.push({ box: "Sales", label: "Exempt sales", net: m2(sum((x) => x.side === "out" && x.cls === "exempt", "taxable")), vat: "0.00" });
  const outNet = sum((x) => x.side === "out", "taxable"), outVat = sum((x) => x.side === "out", "tax");
  out.push({ box: "Sales", label: `Total sales and output ${tax}`, net: m2(outNet), vat: m2(outVat), strong: true });
  for (const r of rates("in")) out.push({ box: "Purchases", label: `Standard-rated purchases at ${pct(r)}`, net: m2(sum((x) => x.side === "in" && x.cls === "std" && D(x.rate).eq(r), "taxable")), vat: m2(sum((x) => x.side === "in" && x.cls === "std" && D(x.rate).eq(r), "tax")) });
  out.push({ box: "Purchases", label: "Zero-rated and exempt purchases", net: m2(sum((x) => x.side === "in" && x.cls !== "std", "taxable")), vat: "0.00" });
  out.push({ box: "Purchases", label: `Expenses with ${tax}`, net: m2(D(expenses.net)), vat: m2(D(expenses.tax)) });
  const inNet = sum((x) => x.side === "in", "taxable").plus(D(expenses.net)), inVat = sum((x) => x.side === "in", "tax").plus(D(expenses.tax));
  out.push({ box: "Purchases", label: `Total purchases and recoverable ${tax}`, net: m2(inNet), vat: m2(inVat), strong: true });
  const due = outVat.minus(inVat);
  out.push({ box: "Net", label: due.gte(0) ? `${tax} payable for the period` : `${tax} refundable / carried forward`, net: "", vat: m2(due), strong: true });
  return out;
}

/** The seven emirates in VAT 201 order (box 1a–1g), with the spellings a location's State field may carry. */
export const EMIRATES: Array<{ box: string; name: string; alias: RegExp }> = [
  { box: "1a", name: "Abu Dhabi", alias: /^(abu\s*dhabi|auh|ad|abudhabi|al\s*ain)$/i },
  { box: "1b", name: "Dubai", alias: /^(dubai|dxb|du)$/i },
  { box: "1c", name: "Sharjah", alias: /^(sharjah|shj|sh)$/i },
  { box: "1d", name: "Ajman", alias: /^(ajman|ajm|aj)$/i },
  { box: "1e", name: "Umm Al Quwain", alias: /^(umm\s*al[\s-]*quwain|uaq|uq)$/i },
  { box: "1f", name: "Ras Al Khaimah", alias: /^(ras\s*al[\s-]*khaimah|rak)$/i },
  { box: "1g", name: "Fujairah", alias: /^((al[\s-]*)?fujairah|fuj|fu)$/i },
];
/** The emirate of a location's State text ("Dubai", "DXB", "Emirate of Sharjah"…), or null. */
export function emirateOf(state: string | null | undefined): (typeof EMIRATES)[number] | null {
  const s = (state ?? "").trim().replace(/^emirate\s+of\s+/i, "").replace(/\s+emirate$/i, "").trim();
  return s ? EMIRATES.find((e) => e.alias.test(s)) ?? null : null;
}

/**
 * The UAE VAT 201 (pure; tests/vat-return.test.ts). Box by box as the FTA's form:
 *   1a–1g standard-rated supplies per emirate (the bill's location) · 2 tourist refunds (not recorded) · 3 reverse-charge
 *   supplies (imported services: VAT due at the category's rate) · 4 zero-rated · 5 exempt · 6 goods imported (reverse
 *   charge) · 7 import adjustments (not recorded) · 8 totals · 9 standard-rated expenses (purchases + expenses) ·
 *   10 reverse-charge supplies recoverable · 11 totals · 12 total due · 13 recoverable · 14 payable.
 * A reverse-charge line is counted as fully recoverable (box 10 = box 3 + 6); restrict it on the form if not.
 * A sale under a reverse-charge category (domestic reverse charge) goes to its emirate's box with no VAT.
 */
export function vat201Boxes(rows: Agg[], expenses: { tax: string; net: string }): VatBox[] {
  const sum = (pick: (r: Agg) => boolean, k: "taxable" | "tax") => rows.filter(pick).reduce((a, r) => a.plus(D(r[k])), D(0));
  const rcVat = (pick: (r: Agg) => boolean) => rows.filter(pick).reduce((a, r) => a.plus(D(r.taxable).mul(D(r.rc_rate)).div(100)), D(0));
  const out: VatBox[] = [];
  const supply = (x: Agg) => x.side === "out" && (x.cls === "std" || x.cls === "rc");
  const unknown = (x: Agg) => !emirateOf(x.region);
  for (const e of EMIRATES) {
    const pick = (x: Agg) => supply(x) && emirateOf(x.region)?.box === e.box;
    out.push({ box: e.box, label: `Standard-rated supplies in ${e.name}`, net: m2(sum(pick, "taxable")), vat: m2(sum(pick, "tax")) });
  }
  const lost = (x: Agg) => supply(x) && unknown(x);
  if (rows.some(lost)) out.push({ box: "1?", label: "Standard-rated supplies — shop's emirate not set (Settings › Locations › State)", net: m2(sum(lost, "taxable")), vat: m2(sum(lost, "tax")) });
  out.push({ box: "2", label: "Tax refunds provided to tourists (not recorded — enter on the form)", net: "0.00", vat: "0.00" });
  const rcServ = (x: Agg) => x.side === "in" && x.cls === "rc" && !x.goods, rcGoods = (x: Agg) => x.side === "in" && x.cls === "rc" && !!x.goods;
  out.push({ box: "3", label: "Supplies subject to the reverse charge (imported services)", net: m2(sum(rcServ, "taxable")), vat: m2(rcVat(rcServ)) });
  out.push({ box: "4", label: "Zero-rated supplies (exports included)", net: m2(sum((x) => x.side === "out" && x.cls === "zero", "taxable")), vat: "0.00" });
  out.push({ box: "5", label: "Exempt supplies", net: m2(sum((x) => x.side === "out" && x.cls === "exempt", "taxable")), vat: "0.00" });
  out.push({ box: "6", label: "Goods imported into the UAE (reverse charge)", net: m2(sum(rcGoods, "taxable")), vat: m2(rcVat(rcGoods)) });
  out.push({ box: "7", label: "Adjustments to goods imported (not recorded — enter on the form)", net: "0.00", vat: "0.00" });
  const rcIn = (x: Agg) => x.side === "in" && x.cls === "rc";
  const net8 = sum((x) => x.side === "out", "taxable").plus(sum(rcIn, "taxable"));
  const vat8 = sum((x) => x.side === "out", "tax").plus(rcVat(rcIn));
  out.push({ box: "8", label: "Totals", net: m2(net8), vat: m2(vat8), strong: true });
  const std = (x: Agg) => x.side === "in" && x.cls === "std";
  const net9 = sum(std, "taxable").plus(D(expenses.net)), vat9 = sum(std, "tax").plus(D(expenses.tax));
  out.push({ box: "9", label: "Standard-rated expenses (purchases and expenses with VAT)", net: m2(net9), vat: m2(vat9) });
  out.push({ box: "10", label: "Supplies subject to the reverse charge (recoverable)", net: m2(sum(rcIn, "taxable")), vat: m2(rcVat(rcIn)) });
  const net11 = net9.plus(sum(rcIn, "taxable")), vat11 = vat9.plus(rcVat(rcIn));
  out.push({ box: "11", label: "Totals", net: m2(net11), vat: m2(vat11), strong: true });
  out.push({ box: "12", label: "Total value of due tax for the period", net: "", vat: m2(vat8) });
  out.push({ box: "13", label: "Total value of recoverable tax for the period", net: "", vat: m2(vat11) });
  const due = vat8.minus(vat11);
  out.push({ box: "14", label: due.gte(0) ? "Payable tax for the period" : "Refundable / carried forward", net: "", vat: m2(due), strong: true });
  return out;
}

async function vat201(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, expenseTax, expenseNet } = await load(session, f);
  const boxes = vat201Boxes(rows, { tax: expenseTax, net: expenseNet });
  const v = (b: string) => boxes.find((x) => x.box === b)!.vat;
  const due = D(v("14"));
  return {
    columns: [{ key: "box", label: "Box" }, { key: "label", label: "Description" }, { key: "net", label: "Amount (AED)", kind: "money" }, { key: "vat", label: "VAT (AED)", kind: "money" }],
    rows: boxes.map((b) => ({ box: b.box, label: b.label, net: b.net === "" ? null : b.net, vat: b.vat })), totals: null,
    kpis: [
      { label: "Due tax (box 12)", value: v("12") },
      { label: "Recoverable (box 13)", value: v("13") },
      { label: due.gte(0) ? "Payable (box 14)" : "Refundable (box 14)", value: m2(due.abs()), tone: due.gt(0.005) ? "amber" : "green" },
    ],
    note: "Final invoices and credit notes, received purchases and debit notes, and final expenses in the window, laid out as the FTA's VAT 201. Box 1 is split by the State field of each bill's location (the emirate). Reverse charge: purchases under a \"…reverse charge (imported services / goods)\" category — their VAT is due in box 3 / 6 and recovered in box 10 (treated as fully recoverable). Tourist refunds (box 2) and import adjustments (box 7) are not recorded: add them on EmaraTax. Since 1 Jan 2026 a self-invoice is no longer needed for reverse charge, but keep the supplier's invoice and import papers.",
  };
}

async function vatReturn(session: Session, f: ReportFilters): Promise<ReportResult> {
  const p = vatPresetOf(session.business);
  const { rows, expenseTax, expenseNet } = await load(session, f);
  if (f.view === "region") {
    const by = new Map<string, { net: Decimal; vat: Decimal }>();
    for (const r of rows.filter((x) => x.side === "out" && x.cls === "std")) {
      const k = r.region ?? "—"; const a = by.get(k) ?? { net: D(0), vat: D(0) };
      a.net = a.net.plus(D(r.taxable)); a.vat = a.vat.plus(D(r.tax)); by.set(k, a);
    }
    const out: Row[] = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([region, a]) => ({ region, net: m2(a.net), vat: m2(a.vat) }));
    return { columns: [{ key: "region", label: "State / emirate / region of the shop" }, { key: "net", label: "Standard-rated sales", kind: "money" }, { key: "vat", label: p.tax, kind: "money" }], rows: out,
      note: "Standard-rated sales split by the State field of each bill's location (Settings › Locations) — in the UAE that is the emirate of VAT 201 box 1a–1g. A location with no State shows as —." };
  }
  const boxes = vatBoxes(rows, { tax: expenseTax, net: expenseNet }, p.tax);
  const outVat = boxes.find((b) => b.label.startsWith("Total sales"))!.vat, inVat = boxes.find((b) => b.label.startsWith("Total purchases"))!.vat;
  const due = D(outVat).minus(inVat);
  return {
    columns: [{ key: "box", label: "Part" }, { key: "label", label: "Description" }, { key: "net", label: "Net value", kind: "money" }, { key: "vat", label: p.tax, kind: "money" }],
    rows: boxes.map((b) => ({ box: b.box, label: b.label, net: b.net === "" ? null : b.net, vat: b.vat })), totals: null,
    kpis: [
      { label: `Output ${p.tax}`, value: outVat, hint: "On sales, credit notes netted" },
      { label: `Input ${p.tax}`, value: inVat, hint: "On purchases and expenses, debit notes netted" },
      { label: due.gte(0) ? "Payable" : "Refundable", value: m2(due.abs()), tone: due.gt(0.005) ? "amber" : "green" },
    ],
    note: `Final invoices and credit notes (ZATCA advance invoices in the period received, less what later bills deducted), received purchases and debit notes, and final expenses in the window — the figures for your ${p.returnName}. A taxed line is standard-rated at its own rate; untaxed lines are zero-rated (exports included) unless their tax category is named "Exempt…". Reverse charge and imports are not recorded — add them on the return yourself.`,
  };
}

export const VAT_REPORTS: ReportDef[] = [
  { slug: "vat-return", title: "VAT return", group: "tax", taxSystems: ["vat"], perm: "report.tax", defaultRange: "this_month",
    description: "Output VAT on sales against input VAT on purchases and expenses: standard-rated per rate, zero-rated, exempt and the net to pay — with sales by region (UAE emirates).",
    views: [{ value: "summary", label: "Return", hint: "Every box with its net value and VAT" }, { value: "region", label: "By region", hint: "Standard-rated sales per state / emirate" }],
    links: [{ label: "Tax report", href: "/reports/tax" }], run: vatReturn },
  { slug: "uae-vat-201", title: "VAT 201 (UAE)", group: "tax", taxSystems: ["vat"], countries: ["AE"], perm: "report.tax", defaultRange: "this_month",
    description: "The FTA's VAT 201 box by box: standard-rated supplies per emirate, reverse charge (imported services and goods), zero-rated, exempt, recoverable VAT and the payable — ready to copy into EmaraTax.",
    links: [{ label: "VAT return", href: "/reports/vat-return" }], run: vat201 },
];
