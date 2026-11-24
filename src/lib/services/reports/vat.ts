import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { locScope, window } from "@/lib/reports/sql";
import { vatPresetOf } from "@/lib/tax-system";
import { docWhere, KF, PURCHASE_DOCS, SALES_DOCS, UNTAXED } from "./tax";

/**
 * VAT return (docs/modules/tax-and-invoice-templates.md §Tax systems) — one report for every VAT country: output VAT
 * on sales against input VAT on purchases and expenses, with the net to pay. Lines are read like the GST reports
 * (stored tax, bill-discount factor, margin-scheme taxable value; credit / debit notes negative). A line is
 *   • standard-rated (per rate) when it carries tax,
 *   • zero-rated when it carries none and the buyer is abroad (export) or its category is not "Exempt…",
 *   • exempt when its category is named "Exempt…".
 * The "By region" tab splits standard-rated sales by the location's state / emirate (UAE VAT 201 box 1a–1g).
 */

type Agg = { side: "out" | "in"; cls: "std" | "zero" | "exempt"; rate: string; region: string | null; taxable: string; tax: string };

async function load(session: Session, f: ReportFilters): Promise<{ rows: Agg[]; expenseTax: string; expenseNet: string }> {
  const db = await getDb();
  const rows = await db.execute<Agg>(sql`
    select l.side, l.cls, l.rate, l.region, sum(l.taxable) as taxable, sum(l.tax) as tax
    from (
      select case when d.type in ('sale', 'sale_return') then 'out' else 'in' end as side,
        case when abs(dl.unit_tax) > 0.00001 then 'std'
             when coalesce(c.gst_type, '') = 'export' then 'zero'
             when tc.name ~* 'exempt' then 'exempt' else 'zero' end as cls,
        case when abs(dl.unit_tax) > 0.00001 then dl.tax_rate else 0 end as rate,
        nullif(trim(loc.state), '') as region,
        (case when d.type in ('sale_return', 'purchase_return') then -1 else 1 end) * kf.k * dl.quantity
          * (dl.unit_price_exc - case when d.type in ('sale', 'sale_return') then ${UNTAXED} else 0 end) as taxable,
        (case when d.type in ('sale_return', 'purchase_return') then -1 else 1 end) * kf.k * dl.quantity * dl.unit_tax as tax
      from document_lines dl
      join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
      left join locations loc on loc.id = d.location_id
      left join tax_categories tc on tc.id = dl.tax_category_id
      ${KF}
      where ${docWhere(session, f, sql`(${SALES_DOCS} or ${PURCHASE_DOCS})`)}
    ) l
    group by 1, 2, 3, 4`);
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
  out.push({ box: "Sales", label: "Zero-rated sales (exports included)", net: m2(sum((x) => x.side === "out" && x.cls === "zero", "taxable")), vat: "0.00" });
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
    note: `Final invoices and credit notes, received purchases and debit notes, and final expenses in the window — the figures for your ${p.returnName}. A taxed line is standard-rated at its own rate; untaxed lines are zero-rated (exports included) unless their tax category is named "Exempt…". Reverse charge and imports are not recorded — add them on the return yourself.`,
  };
}

export const VAT_REPORTS: ReportDef[] = [
  { slug: "vat-return", title: "VAT return", group: "tax", taxSystems: ["vat"], perm: "report.tax", defaultRange: "this_month",
    description: "Output VAT on sales against input VAT on purchases and expenses: standard-rated per rate, zero-rated, exempt and the net to pay — with sales by region (UAE emirates).",
    views: [{ value: "summary", label: "Return", hint: "Every box with its net value and VAT" }, { value: "region", label: "By region", hint: "Standard-rated sales per state / emirate" }],
    links: [{ label: "Tax report", href: "/reports/tax" }], run: vatReturn },
];
