/**
 * A4 blocks the A4 templates arrange (docs/33 §2, §5): header · details · parties · items · words / totals · QR ·
 * terms and signature. They read a PrintDoc (lib/print/doc.ts) and the template's settings (lib/print/settings.ts),
 * format with lib/print/format.ts and do no maths; country rules come from blocks/common.ts. Server components.
 */
import type { PrintDoc } from "@/lib/print/doc";
import type { PrintFormat } from "@/lib/print/format";
import { Fragment, type ReactNode } from "react";
import { orderColumns, orderSections, type ColumnKey, type SectionKey, type TemplateSettings } from "@/lib/print/settings";
import { scopedCss } from "@/lib/print/html";
import { ColumnHead, SectionSlot } from "@/components/print/arrange";
import { DENSITY, QR_MM, customHtml, heading, label, numberLabelOf, qrOf, sellerNames, wordsOf, type ArKey } from "./common";

export type BlockProps = { doc: PrintDoc; f: PrintFormat; s: TemplateSettings };

/** Base CSS of an A4 page: paper size, the items grid, numbers right-aligned; `--accent` from the template's style. */
export const FONTS: Record<TemplateSettings["style"]["font"], string> = {
  sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", Times, serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  condensed: '"Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif',
};

/**
 * Base CSS of an A4 page: paper size, the items grid, numbers right-aligned. The template's style sets the colours
 * (`--accent`, `--ink`, `--muted`, `--line`, `--line-soft`, `--head`), the font and the margin; the company's own CSS
 * comes last, scoped to the page.
 */
export function a4Css(s: TemplateSettings) {
  const d = DENSITY[s.style.density];
  const st = s.style;
  return `
  .a4 { --accent: ${st.accent}; --ink: ${st.ink}; --muted: ${st.muted}; --line: ${st.line}; --line-soft: color-mix(in srgb, ${st.line} 45%, #fff); --head: ${st.headBg};
    width: 210mm; min-height: 297mm; padding: ${st.margin}mm ${st.margin}mm ${st.margin + 2}mm; box-sizing: border-box; font-size: ${d.font}px; color: var(--ink); font-family: ${FONTS[st.font]}; }
  @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } .a4 { margin: 0; box-shadow: none !important; } }
  .a4 table { width: 100%; border-collapse: collapse; }
  .a4 .items th { background: var(--head); font-weight: 600; font-size: ${d.font - 1}px; text-transform: uppercase; letter-spacing: .03em; color: color-mix(in srgb, var(--ink) 80%, #fff); padding: ${d.pad}px 6px; border-bottom: 1px solid var(--line-soft); text-align: left; }
  .a4 .items td { padding: ${d.pad}px 6px; border-bottom: 1px solid color-mix(in srgb, var(--line) 25%, #fff); vertical-align: top; }
  .a4 .items tr { break-inside: avoid; }
  .a4 .items thead { display: table-header-group; }
  .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
  .a4 .c { text-align: center !important; }
  .a4 .muted { color: var(--muted); }
  .a4 .ar { font-family: "Noto Naskh Arabic", "Geeza Pro", "Arial", sans-serif; direction: rtl; }
  .a4 .keep { break-inside: avoid; }
  .a4 .html img { max-width: 100%; }
${scopedCss(st.css)}
`;
}

/**
 * The template's parts in the company's order (Settings › Print templates › Layout: drag and drop, hide). `order`
 * is the template's own; `required` ones print even when hidden (the country needs them).
 */
export function Sections<K extends SectionKey>({ s, parts, order, required = [] }: { s: TemplateSettings; parts: Partial<Record<K, ReactNode>>; order: readonly K[]; required?: readonly K[] }) {
  // SectionSlot: draggable on the editor's preview, nothing extra on a real print
  return <>{orderSections(order, s, required).map((k) => (parts[k] ? <Fragment key={k}><SectionSlot k={k}>{parts[k]}</SectionSlot></Fragment> : null))}</>;
}

/** The company's HTML (header or footer), cleaned and filled in. */
export function HtmlBlock({ doc, s, which, className = "" }: Omit<BlockProps, "f"> & { which: "header" | "footer"; className?: string }) {
  const html = customHtml(doc, s, which);
  return html ? <div className={`html ${className}`} dangerouslySetInnerHTML={{ __html: html }} /> : null;
}

export const Label = ({ children }: { children: React.ReactNode }) => <div className="muted text-[0.87em] font-semibold uppercase tracking-[.1em]">{children}</div>;

export function CancelledStamp({ doc }: { doc: PrintDoc }) {
  if (doc.status !== "cancelled" && doc.status !== "draft") return null;
  return <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[24deg] rounded-lg border-[6px] border-red-600/25 px-8 py-2 text-[72px] font-black tracking-widest text-red-600/20">{doc.status === "draft" ? "DRAFT" : "CANCELLED"}</span></div>;
}

/** True when the header is a letterhead image or the company's HTML: it runs across the page, the rest goes under it. */
export const wideHeader = (doc: PrintDoc, s: TemplateSettings) =>
  (s.header.mode === "letterhead" && !!s.header.letterheadUrl) || (s.header.mode === "html" && !!customHtml(doc, s, "header"));

/** Seller block: logo + name + address lines, or the company's letterhead image across the top. */
export function SellerBlock({ doc, s }: Omit<BlockProps, "f">) {
  const sl = doc.seller;
  const n = sellerNames(doc, s);
  if (s.header.mode === "html" && customHtml(doc, s, "header")) return <HtmlBlock doc={doc} s={s} which="header" className="w-full" />;
  if (s.header.mode === "letterhead" && s.header.letterheadUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- print page: the company's letterhead, printed as is
    return <img src={s.header.letterheadUrl} alt="" className="block max-h-[38mm] w-full object-contain object-left" />;
  }
  const logo = s.header.logoUrl || sl.logoUrl;
  return (
    <div className="flex min-w-0 items-start gap-3">
      {logo && (
        // eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host, printed as is
        <img src={logo} alt="" className="h-14 w-14 shrink-0 object-contain" />
      )}
      <div className="min-w-0">
        <div className="text-[1.75em] font-bold leading-tight">{n.en}</div>
        {n.ar && <div className="ar text-[1.3em] font-bold leading-tight">{n.ar}</div>}
        {sl.branch && <div className="font-medium">{sl.branch}</div>}
        {s.header.useBranchAddress && sl.address && <div className="muted max-w-[95mm]">{sl.address}</div>}
        {s.header.lines.map((l, i) => <div key={i} className="muted">{l}</div>)}
        <div className="muted">{[sl.phone && `Ph: ${sl.phone}`, sl.email].filter(Boolean).join("  ·  ")}</div>
        {s.header.showTaxNo && sl.taxNumber && <div className="mt-0.5 font-semibold">{sl.taxLabel}: {sl.taxNumber}</div>}
        {s.header.showCrNo && (sl.crn ? <div className="font-medium">CR no.: {sl.crn}</div> : sl.otherId ? <div className="font-medium">{sl.otherIdLabel}: {sl.otherId}</div> : null)}
        {sl.stateLabel && <div className="muted">State: {sl.stateLabel}</div>}
      </div>
    </div>
  );
}

/** Rows of the details strip: number, date, due date, reference, the document's extra refs, IRN acknowledgement. */
export function metaRows({ doc, f, s }: BlockProps): Array<{ label: string; value: string; mono?: boolean; strong?: boolean }> {
  const numberLabel = numberLabelOf(doc.kind);
  return [
    { label: label(s, "number", numberLabel), value: doc.number, mono: true, strong: true },
    { label: label(s, "date", "Date"), value: doc.kind === "pos_bill" ? f.dateTime(doc.date) : f.day(doc.date) },
    ...(doc.dueDate ? [{ label: label(s, "due", "Due date"), value: f.day(doc.dueDate) }] : []),
    ...(doc.reference ? [{ label: label(s, "reference", "Reference"), value: doc.reference }] : []),
    ...doc.refs.map((r) => ({ label: r.label, value: r.value })),
    ...(doc.placeOfSupply ? [{ label: "Place of supply", value: doc.placeOfSupply }] : []),
    ...(doc.irn?.ackNo ? [{ label: "Ack no.", value: doc.irn.ackNo, mono: true }] : []),
    ...(doc.irn?.ackDate ? [{ label: "Ack date", value: doc.irn.ackDate }] : []),
    ...(doc.irn?.ewbNo ? [{ label: "E-way bill", value: `${doc.irn.ewbNo}${doc.irn.ewbValidTill ? ` · till ${doc.irn.ewbValidTill}` : ""}`, mono: true }] : []),
  ];
}

/** Seller on the left; heading and the document's numbers on the right. */
export function DocHeader(p: BlockProps) {
  const { doc, s } = p;
  const h = heading(doc, s);
  // a letterhead or the company's HTML runs across the page; the heading and numbers go under it
  const wide = wideHeader(doc, s);
  return (
    <>
      <header className={wide ? "border-b-2 border-[var(--accent)] pb-4" : "flex items-start justify-between gap-6 border-b-2 border-[var(--accent)] pb-4"}>
        <SellerBlock doc={doc} s={s} />
        <div className={wide ? "mt-3 flex items-start justify-between gap-6" : "shrink-0 text-right"}>
          <div>
            <div className="text-[1.55em] font-bold uppercase tracking-[.08em] text-[var(--accent)]">{h.en}</div>
            {h.ar && <div className="ar text-[1.3em] font-bold">{h.ar}</div>}
          </div>
          <table className={`${wide ? "" : "mt-2"} ml-auto !w-auto`}><tbody>
            {metaRows(p).map((m) => <tr key={m.label}><td className="muted pr-3">{m.label}</td><td className={`r ${m.mono ? "font-mono" : ""} ${m.strong ? "font-semibold" : ""}`}>{m.value}</td></tr>)}
          </tbody></table>
        </div>
      </header>
      {doc.irn && <div className="border-b border-black/20 pb-1 text-[0.9em]"><span className="muted">IRN: </span><span className="break-all font-mono">{doc.irn.irn}</span></div>}
    </>
  );
}

/** The other party (left) and the document's details (right). */
export function PartyBlock({ doc, s }: Omit<BlockProps, "f">) {
  const c = doc.customer;
  const p = s.party;
  return (
    <section className="grid grid-cols-2 gap-6 py-4">
      <div>
        <div className="mb-0.5"><Label>{label(s, "customer", doc.partyRole)}</Label></div>
        {c ? (<>
          <div className="text-[1.13em] font-semibold">{c.name}</div>
          {c.company && <div>{c.company}</div>}
          {p.showAddress && c.address && <div className="muted">{c.address}</div>}
          {p.showPhone && c.phone && <div className="muted">Ph: {c.phone}</div>}
          {p.showTaxNo && c.taxNumber && <div className="font-medium">{c.taxLabel}: {c.taxNumber}</div>}
          {c.stateLabel && <div className="muted">State: {c.stateLabel}</div>}
        </>) : <div className="text-[1.13em] font-semibold">Walk-in customer</div>}
      </div>
      <div className="text-right">
        <div className="mb-0.5"><Label>Details</Label></div>
        {doc.branch && <div>Branch: {doc.branch}</div>}
        {doc.preparedBy && <div>Prepared by: {doc.preparedBy}</div>}
        {doc.paymentStatus && <div>Status: <span className="font-semibold">{doc.paymentStatus}</span></div>}
      </div>
    </section>
  );
}

/** Which item columns print: what the document has, and what the template's settings allow. */
export function columnsOf(doc: PrintDoc, s: TemplateSettings) {
  return {
    sku: s.columns.sku && doc.lines.some((r) => r.sku),
    hsn: s.columns.hsn && doc.flags.showHsn,
    disc: s.columns.discount && doc.flags.showDisc,
    tax: doc.flags.showTax && s.columns.taxPerLine,
    serial: s.columns.serial,
    incl: s.columns.unitPriceIncl,
  };
}

/** One column of an items table: its heading, its cell per line, and its cell in the totals row. */
export type Col = { key: ColumnKey; th: ReactNode; td: (r: PrintDoc["lines"][number], i: number) => ReactNode; foot?: ReactNode; thClass?: string; tdClass?: string };

/** Heading, rows and a totals row from columns in the company's order (Layout › Columns). */
export function ColumnTable({ cols, doc, s, className = "items", footLabel = true }: { cols: Col[]; doc: PrintDoc; s: TemplateSettings; className?: string; footLabel?: boolean }) {
  // a key may have more than one cell (tax: rate and amount; CGST and SGST): they move together
  const order = orderColumns([...new Set(cols.map((c) => c.key))], s);
  const list = order.flatMap((k) => cols.filter((c) => c.key === k));
  const t = doc.totals;
  const foot = "!border-b-0 pt-2";
  const hasFoot = cols.some((c) => c.foot !== undefined);
  return (
    <table className={className}>
      <thead><tr>{list.map((c, j) => <ColumnHead key={j} k={c.key} className={c.thClass}>{c.th}</ColumnHead>)}</tr></thead>
      <tbody>
        {doc.lines.map((r, i) => <tr key={r.id}>{list.map((c, j) => <td key={j} className={c.tdClass}>{c.td(r, i)}</td>)}</tr>)}
      </tbody>
      {hasFoot && (
        <tfoot><tr className="font-semibold">
          {list.map((c, j) => (
            <td key={j} className={`${/(^| )r( |$)/.test(c.tdClass ?? "") ? "r " : ""}${foot}`}>
              {c.key === "item" && footLabel ? `Total (${t.itemCount} item${t.itemCount === 1 ? "" : "s"})` : c.foot}
            </td>
          ))}
        </tr></tfoot>
      )}
    </table>
  );
}

/** The item's name and what is printed under it (note, used-device line, serials). */
function ItemCell({ r, serial }: { r: PrintDoc["lines"][number]; serial: boolean }) {
  return (
    <>
      <div className="font-medium">{r.name}</div>
      {r.note && <div className="muted whitespace-pre-wrap text-[0.9em]">{r.note}</div>}
      {r.usedNote && <div className="muted text-[0.9em]">{r.usedNote}</div>}
      {serial && r.serials && <div className="muted break-all font-mono text-[0.9em]">{r.serials}</div>}
    </>
  );
}

/** # · Item · HSN · Qty · Rate · Disc · Taxable · Tax % · Tax · Amount, with a totals row. `gst`: CGST/SGST/IGST columns (India). */
export function ItemsTable({ doc, f, s, gst = false }: BlockProps & { gst?: boolean }) {
  if (doc.flags.noPrices) return <QtyTable doc={doc} f={f} s={s} />;
  const col = columnsOf(doc, s);
  const t = doc.totals;
  const split = gst && col.tax;
  const igst = split && doc.interState;
  const sum = (k: "cgst" | "sgst" | "igst") => t.gst?.[k] ?? "0";
  const pct = (v: string | undefined, rate: number) => <>{f.n2(v)}<div className="muted text-[0.85em]">{rate}%</div></>;
  const cols: Col[] = [
    { key: "no", th: "#", thClass: "w-7", tdClass: "muted", td: (_r, i) => i + 1, foot: null },
    { key: "item", th: label(s, "item", "Item"), td: (r) => <ItemCell r={r} serial={col.serial} /> },
    ...(col.sku ? [{ key: "sku", th: "SKU", thClass: "w-20", tdClass: "font-mono text-[0.9em]", td: (r) => r.sku ?? "—", foot: null } satisfies Col] : []),
    ...(col.hsn ? [{ key: "hsn", th: doc.tax.india ? "HSN/SAC" : "HS code", thClass: "w-20", tdClass: "font-mono text-[0.9em]", td: (r) => r.hsn ?? "—", foot: null } satisfies Col] : []),
    { key: "qty", th: label(s, "qty", "Qty"), thClass: "r w-16", tdClass: "r whitespace-nowrap", td: (r) => `${f.q(r.qty)}${r.unit ? ` ${r.unit}` : ""}`, foot: f.q(t.qty) },
    { key: "rate", th: col.incl ? "Rate (incl.)" : label(s, "rate", "Rate"), thClass: "r w-20", tdClass: "r", td: (r) => f.n2(col.incl ? r.rateInc : r.rateExc), foot: null },
    ...(col.disc ? [{ key: "discount", th: "Disc.", thClass: "r w-16", tdClass: "r", td: (r) => (Number(r.discExc) > 0.004 ? <>{f.n2(r.discExc)}{r.discLabel && <div className="muted text-[0.85em]">{r.discLabel}</div>}</> : "—"), foot: f.n2(t.lineDisc) } satisfies Col] : []),
    { key: "taxable", th: "Taxable", thClass: "r w-20", tdClass: "r", td: (r) => (r.margin ? "—" : f.n2(r.taxable)), foot: f.n2(t.lineTaxable) },
    ...(col.tax && !split ? [
      { key: "tax", th: doc.tax.tax, thClass: "r w-12", tdClass: "r", td: (r) => (r.margin ? "Margin" : r.taxRate ? `${r.taxRate}%` : "—"), foot: null },
      { key: "tax", th: "Tax", thClass: "r w-16", tdClass: "r", td: (r) => (r.margin ? "—" : f.n2(r.tax)), foot: f.n2(t.lineTax) },
    ] satisfies Col[] : []),
    ...(split && !igst ? [
      { key: "tax", th: "CGST", thClass: "r w-16", tdClass: "r", td: (r) => (r.margin ? "—" : pct(r.cgst, r.taxRate / 2)), foot: f.n2(sum("cgst")) },
      { key: "tax", th: "SGST", thClass: "r w-16", tdClass: "r", td: (r) => (r.margin ? "—" : pct(r.sgst, r.taxRate / 2)), foot: f.n2(sum("sgst")) },
    ] satisfies Col[] : []),
    ...(igst ? [{ key: "tax", th: "IGST", thClass: "r w-16", tdClass: "r", td: (r) => (r.margin ? "—" : pct(r.igst, r.taxRate)), foot: f.n2(sum("igst")) } satisfies Col] : []),
    { key: "amount", th: "Amount", thClass: "r w-20", tdClass: "r font-semibold", td: (r) => f.n2(r.amount), foot: f.n2(t.lineAmount) },
  ];
  return <ColumnTable cols={cols} doc={doc} s={s} />;
}

/** Amount in words, tax summary, payments, notes. */
export function WordsBlock({ doc, f, s }: BlockProps) {
  if (doc.flags.noPrices) return <NotesBlock doc={doc} />;
  const w = wordsOf(doc, s);
  return (
    <div className="space-y-3">
      {(w.en || w.ar) && (
        <div>
          <Label>{label(s, "words", "Amount in words")}</Label>
          {w.en && <div className="font-medium">{w.en}</div>}
          {w.ar && <div dir="rtl" lang="ar" className="ar font-medium">{w.ar}</div>}
        </div>
      )}
      {s.totals.taxSummary && doc.taxSummary.length > 0 && (
        <div>
          <Label>Tax summary</Label>
          <table className="mt-1 !w-auto text-[0.95em]"><tbody>
            {doc.taxSummary.map((t) => <tr key={t.component + t.rate}><td className="pr-4">{t.component} @ {t.rate}%</td><td className="r">{f.money(t.amount)}</td></tr>)}
          </tbody></table>
        </div>
      )}
      {doc.marginNote && <div className="text-[0.9em]">{doc.marginNote}</div>}
      {s.totals.showPaidAndDue && doc.payments.length > 0 && (
        <div>
          <Label>Payments received</Label>
          <table className="mt-1 !w-auto text-[0.95em]"><tbody>
            {doc.payments.map((p, i) => <tr key={i}><td className="pr-4">{f.day(p.date)}</td><td className="pr-4">{p.method}{p.reference ? ` · ${p.reference}` : ""}</td><td className="r">{f.money(p.amount)}</td></tr>)}
          </tbody></table>
        </div>
      )}
      <NotesBlock doc={doc} />
    </div>
  );
}

export function NotesBlock({ doc }: { doc: PrintDoc }) {
  if (!doc.notes && !doc.repairNote) return null;
  return (
    <div>
      <Label>Notes</Label>
      {doc.repairNote && <div className="font-semibold">{doc.repairNote}</div>}
      {doc.notes && !(doc.repairNote && doc.repairNote.startsWith(doc.notes)) && <div className="whitespace-pre-wrap">{doc.notes}</div>}
    </div>
  );
}

/** Every row of the totals box, for templates that lay it out their own way (Saudi boxed). */
export function totalRows(doc: PrintDoc, f: PrintFormat, s: TemplateSettings) {
  const t = doc.totals;
  const gt = (v: string) => Math.abs(Number(v)) > 0.004;
  const rows: Array<{ label: string; ar?: ArKey; value: string; strong?: boolean; grand?: boolean; due?: boolean }> = [];
  if (!t.afterDiscount) rows.push({ label: "Taxable value", ar: "subtotal", value: f.money(t.lineTaxable) });
  if (!t.afterDiscount && doc.flags.showTax) rows.push({ label: "Tax", ar: "totalVat", value: f.money(t.lineTax) });
  rows.push({ label: "Items total", value: f.money(t.subtotal), strong: true });
  if (gt(t.discount)) rows.push({ label: t.discountLabel, ar: "discount", value: `−${f.money(t.discount)}` });
  if (t.afterDiscount) rows.push({ label: "Taxable value", ar: "subtotal", value: f.money(t.taxableCharged) });
  if (t.afterDiscount) rows.push({ label: "Tax", ar: "totalVat", value: f.money(t.taxCharged) });
  if (gt(t.marginTotal)) rows.push({ label: "Second-hand goods (margin scheme)", value: f.money(t.marginTotal) });
  if (gt(t.shipping)) rows.push({ label: "Shipping", value: f.money(t.shipping) });
  for (const c of t.otherCharges) rows.push({ label: c.label, value: f.money(c.amount) });
  if (Math.abs(Number(t.roundOff)) >= 0.005) rows.push({ label: "Round off", value: f.money(t.roundOff) });
  rows.push({ label: label(s, "grand", "Grand total"), ar: "grand", value: f.money(t.grand), grand: true });
  if (s.totals.showPaidAndDue && gt(t.paid)) rows.push({ label: "Paid", ar: "paid", value: f.money(t.paid) });
  if (s.totals.showPaidAndDue && Number(t.due) > 0.005 && doc.status !== "cancelled") rows.push({ label: "Balance due", ar: "due_amount", value: f.money(t.due), due: true });
  return rows;
}

/** Taxable value, tax, discount, charges, grand total, paid, balance due. */
export function TotalsBlock({ doc, f, s }: BlockProps) {
  if (doc.flags.noPrices) return <ReceivedBy />;
  return (
    <table className="self-start text-[1.04em]"><tbody>
      {totalRows(doc, f, s).map((r, i) => r.grand
        ? <tr key={i}><td className="border-y-2 border-[var(--accent)] py-2 text-[1.2em] font-bold">{r.label}</td><td className="r border-y-2 border-[var(--accent)] py-2 text-[1.3em] font-bold">{r.value}</td></tr>
        : r.due
          ? <tr key={i}><td className="py-1 font-bold text-[#b91c1c]">{r.label}</td><td className="r py-1 font-bold text-[#b91c1c]">{r.value}</td></tr>
          : <tr key={i}><td className={`py-1 ${r.strong ? "font-semibold" : "muted"}`}>{r.label}</td><td className={`r py-1 ${r.strong ? "font-semibold" : ""}`}>{r.value}</td></tr>)}
    </tbody></table>
  );
}

/** The QR in its fixed spot (bottom-left on A4) with what it is. */
export function QrBlock({ doc, s, caption = true }: Omit<BlockProps, "f"> & { caption?: boolean }) {
  const qr = qrOf(doc, s);
  if (!qr) return null;
  const mm = QR_MM[s.qr.size];
  return (
    <div className="keep flex items-end gap-2">
      <div className="[&>svg]:h-full [&>svg]:w-full" style={{ width: `${mm}mm`, height: `${mm}mm` }} dangerouslySetInnerHTML={{ __html: qr.svg }} />
      {caption && <div className="muted max-w-[45mm] text-[0.82em] leading-tight">{qr.kind === "zatca" ? "ZATCA e-invoice QR · رمز الفاتورة الإلكترونية" : "e-invoice QR (IRP signed)"}</div>}
    </div>
  );
}

/** HSN-wise summary (India): HSN · rate · taxable · CGST · SGST / IGST · total tax. */
export function HsnSummary({ doc, f }: Omit<BlockProps, "s">) {
  if (!doc.hsnSummary.length || !doc.flags.showTax || doc.flags.noPrices) return null;
  const igst = doc.interState;
  return (
    <div className="keep">
      <Label>HSN/SAC summary</Label>
      <table className="items mt-1 text-[0.92em]">
        <thead><tr><th>HSN/SAC</th><th className="r">Rate</th><th className="r">Taxable</th>{igst ? <th className="r">IGST</th> : <><th className="r">CGST</th><th className="r">SGST</th></>}<th className="r">Total tax</th></tr></thead>
        <tbody>{doc.hsnSummary.map((r) => (
          <tr key={r.hsn + r.rate}><td className="font-mono">{r.hsn}</td><td className="r">{r.rate}%</td><td className="r">{f.n2(r.taxable)}</td>{igst ? <td className="r">{f.n2(r.igst)}</td> : <><td className="r">{f.n2(r.cgst)}</td><td className="r">{f.n2(r.sgst)}</td></>}<td className="r">{f.n2(r.tax)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Terms and bank details, side by side. */
export function TermsBlock({ s }: { s: TemplateSettings }) {
  const ft = s.footer;
  if (!ft.terms && !ft.bank) return null;
  return (
    <div className="keep mt-6 grid grid-cols-2 gap-6 text-[0.92em]">
      {ft.terms ? <div><Label>Terms & conditions</Label><div className="whitespace-pre-wrap">{ft.terms}</div></div> : <div />}
      {ft.bank && <div><Label>Bank details</Label><div className="whitespace-pre-wrap">{ft.bank}</div></div>}
    </div>
  );
}

/** "For <business>", room to sign (and stamp), Authorised signatory — on the right. */
export function SignatureBlock({ doc, s }: Omit<BlockProps, "f">) {
  const ft = s.footer;
  if (!ft.signature) return null;
  return (
    <div className="keep mt-6 flex justify-end">
      <div className="text-center">
        <div className="mb-1 text-[0.95em] font-semibold">For {sellerNames(doc, s).en}</div>
        <div className={ft.stamp ? "h-20" : "h-12"} />
        <div className="muted border-t border-[var(--line)] px-8 pt-1 text-[0.9em]">Authorised signatory{ft.stamp ? " & stamp" : ""}</div>
      </div>
    </div>
  );
}

/** The bottom of the page: the company's footer HTML, else its footer text, else the stock line. */
export function FooterBlock({ doc, s, fallback = "Thank you for your business. This is a computer-generated invoice." }: Omit<BlockProps, "f"> & { fallback?: string }) {
  if (customHtml(doc, s, "footer")) return <footer className="keep mt-6"><HtmlBlock doc={doc} s={s} which="footer" /></footer>;
  const text = s.footer.text || fallback;
  return text ? <footer className="muted keep mt-6 whitespace-pre-wrap border-t border-[var(--line-soft)] pt-2 text-center text-[0.9em]">{text}</footer> : null;
}

/** Delivery note: what was handed over, no prices. */
function QtyTable({ doc, f, s }: BlockProps) {
  const col = columnsOf(doc, s);
  const cols: Col[] = [
    { key: "no", th: "#", thClass: "w-7", tdClass: "muted", td: (_r, i) => i + 1, foot: null },
    { key: "item", th: label(s, "item", "Item"), td: (r) => <ItemCell r={{ ...r, usedNote: null }} serial={col.serial} /> },
    ...(col.sku ? [{ key: "sku", th: "SKU", thClass: "w-24", tdClass: "font-mono text-[0.9em]", td: (r) => r.sku ?? "—", foot: null } satisfies Col] : []),
    ...(col.hsn ? [{ key: "hsn", th: doc.tax.india ? "HSN/SAC" : "HS code", thClass: "w-20", tdClass: "font-mono text-[0.9em]", td: (r) => r.hsn ?? "—", foot: null } satisfies Col] : []),
    { key: "qty", th: label(s, "qty", "Qty"), thClass: "r w-24", tdClass: "r whitespace-nowrap", td: (r) => `${f.q(r.qty)}${r.unit ? ` ${r.unit}` : ""}`, foot: f.q(doc.totals.qty) },
  ];
  return <ColumnTable cols={cols} doc={doc} s={s} />;
}

/** Delivery note: the receiver signs for the goods. */
function ReceivedBy() {
  return (
    <div className="self-start rounded border border-[var(--line-soft)] p-3">
      <div className="muted text-[0.87em] font-semibold uppercase tracking-[.1em]">Received in good condition</div>
      <div className="mt-8 grid grid-cols-2 gap-4 text-[0.9em]"><div className="border-t border-[var(--line)] pt-1">Name and signature</div><div className="border-t border-[var(--line)] pt-1">Date</div></div>
    </div>
  );
}
