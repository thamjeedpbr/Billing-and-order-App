/**
 * A4 blocks the A4 templates arrange (docs/33 §2, §5): header · details · parties · items · words / totals · QR ·
 * terms and signature. They read a PrintDoc (lib/print/doc.ts) and the template's settings (lib/print/settings.ts),
 * format with lib/print/format.ts and do no maths; country rules come from blocks/common.ts. Server components.
 */
import type { PrintDoc } from "@/lib/print/doc";
import { LoyaltyWords } from "./loyalty";
import type { PrintFormat } from "@/lib/print/format";
import { Fragment, type ReactNode } from "react";
import { fieldShown, orderColumns, orderKeys, orderSections, sectionGrid, type ColumnKey, type SectionKey, type TemplateSettings } from "@/lib/print/settings";
import { scopedCss } from "@/lib/print/html";
import { ColumnHead, FieldSlot, SectionColumn, SectionSlot } from "@/components/print/arrange";
import { DENSITY, QR_MM, customHtml, heading, label, numberLabelOf, qrOf, sellerNames, wordsOf, type ArKey } from "./common";

export type BlockProps = { doc: PrintDoc; f: PrintFormat; s: TemplateSettings };

/** Base CSS of an A4 page: paper size, the items grid, numbers right-aligned; `--accent` from the template's style. */
export const FONTS: Record<TemplateSettings["style"]["font"], string> = {
  // "Quikpair Currency" first: it only draws the new riyal / dirham signs (lib/currency-signs.ts), the rest falls through
  sans: '"Quikpair Currency", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
  serif: '"Quikpair Currency", Georgia, "Times New Roman", Times, serif',
  mono: '"Quikpair Currency", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  condensed: '"Quikpair Currency", "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif',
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
  @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } .a4 { margin: 0; box-shadow: none !important; } div:has(> .a4, > .tpl > .a4) { min-height: 0; padding: 0; background: #fff; } }
  .a4 table { width: 100%; border-collapse: collapse; }
  .a4 .items th { background: var(--head); font-weight: 600; font-size: ${d.font - 1}px; text-transform: uppercase; letter-spacing: .03em; color: color-mix(in srgb, var(--ink) 80%, #fff); padding: ${d.pad}px 6px; border-bottom: 1px solid var(--line-soft); text-align: left; }
  .a4 .items td { padding: ${d.pad}px 6px; border-bottom: 1px solid color-mix(in srgb, var(--line) 25%, #fff); vertical-align: top; }
  .a4 .items tr { break-inside: avoid; }
  .a4 .items thead { display: table-header-group; }
  .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
  .a4 .c { text-align: center !important; }
  .a4 .muted { color: var(--muted); }
  .a4 .ar { font-family: "Quikpair Currency", "Noto Naskh Arabic", "Geeza Pro", "Arial", sans-serif; direction: rtl; }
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
  const shown = orderSections(order, s, required).filter((k) => parts[k]);
  // SectionSlot: draggable on the editor's preview, nothing extra on a real print
  const cell = (k: K, inRow: boolean) => {
    const slot = <SectionSlot k={k} inRow={inRow}>{parts[k]}</SectionSlot>;
    const al = s.layout.align[k];
    // aligned: the part keeps its own width and goes left / centre / right; not set = the template's own place
    return <Fragment key={k}>{al ? <div style={{ display: "flex", justifyContent: al === "center" ? "center" : al === "right" ? "flex-end" : "flex-start" }}>{slot}</div> : slot}</Fragment>;
  };
  // rows → columns → sections: side by side (QR between payments and totals), stacked inside a column (words over payments)
  return <>{sectionGrid(orderKeys(order, s.layout.order), shown, s).map((row) => {
    if (row.length === 1) return <Fragment key={row[0]!.join("+")}>{row[0]!.map((k) => cell(k, false))}</Fragment>;
    const fixed = row.map((col) => col.every((k) => FIXED_SECTIONS.has(k)));
    return (
      <div key={row.map((c) => c.join("+")).join("|")} className="sec-row" style={{ display: "flex", alignItems: "flex-start", gap: "6mm", justifyContent: fixed.every(Boolean) ? "space-between" : undefined }}>
        {row.map((col, ci) => (
          <SectionColumn key={col.join("+")} k={col[0]!} width={s.layout.widths[`sec:${col[0]}`]} basis={fixed[ci] ? (col[0] === "totals" ? "78mm" : "auto") : null} last={ci === row.length - 1}>
            {col.map((k) => cell(k, true))}
          </SectionColumn>
        ))}
      </div>
    );
  })}</>;
}

/** Parts that are as wide as their content (beside others they keep their size; the rest share what is left). */
const FIXED_SECTIONS = new Set<string>(["totals", "qr", "signature"]);

/**
 * One field the company may take off the page (FIELD_LABEL in lib/print/settings.ts): nothing when it is off, else
 * the field with a − on the editor's preview. `need`: the country needs it here, it always prints (no −).
 */
export function F({ s, k, need = false, inline = false, children }: { s: TemplateSettings; k: string; need?: boolean; inline?: boolean; children: ReactNode }) {
  if (!fieldShown(s, k, need)) return null;
  return <FieldSlot k={k} inline={inline} fixed={need}>{children}</FieldSlot>;
}

/** The company's HTML (header or footer), cleaned and filled in. */
export function HtmlBlock({ doc, s, which, className = "" }: Omit<BlockProps, "f"> & { which: "header" | "footer"; className?: string }) {
  const html = customHtml(doc, s, which);
  return html ? <div className={`html ${className}`} dangerouslySetInnerHTML={{ __html: html }} /> : null;
}

export const Label = ({ children }: { children: React.ReactNode }) => <div className="muted text-[0.87em] font-semibold uppercase tracking-[.1em]">{children}</div>;

export function CancelledStamp({ doc }: { doc: PrintDoc }) {
  if (doc.status !== "cancelled" && doc.status !== "draft") return null;
  return <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[24deg] rounded-lg border-[6px] border-red-600/25 px-8 py-2 text-[72px] font-black tracking-widest text-red-600/20">{doc.status === "draft" ? "DRAFT" : "CANCELLED"}{doc.status === "cancelled" && doc.tax.zatca && <span className="ar block text-center text-[56px]">ملغاة</span>}</span></div>;
}

/** True when the header is a letterhead image or the company's HTML: it runs across the page, the rest goes under it. */
export const wideHeader = (doc: PrintDoc, s: TemplateSettings) =>
  (s.header.mode === "letterhead" && !!s.header.letterheadUrl) || (s.header.mode === "html" && !!customHtml(doc, s, "header"));

/** Seller block: logo + name + address lines, or the company's letterhead image across the top. */
export function SellerBlock({ doc, s, taxNoNeeded = false }: Omit<BlockProps, "f"> & { taxNoNeeded?: boolean }) {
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
        {sl.branch && <F s={s} k="seller.branch"><div className="font-medium">{sl.branch}</div></F>}
        {sl.address && <F s={s} k="seller.address"><div className="muted max-w-[95mm]">{sl.address}</div></F>}
        {s.header.lines.length > 0 && <F s={s} k="seller.lines">{s.header.lines.map((l, i) => <div key={i} className="muted">{l}</div>)}</F>}
        {(sl.phone || sl.email) && <F s={s} k="seller.contact"><div className="muted">{[sl.phone && `Ph: ${sl.phone}`, sl.email].filter(Boolean).join("  ·  ")}</div></F>}
        {sl.taxNumber && <F s={s} k="seller.taxNo" need={taxNoNeeded}><div className="mt-0.5 font-semibold">{sl.taxLabel}: {sl.taxNumber}</div></F>}
        {(sl.crn || sl.otherId) && <F s={s} k="seller.crNo">{sl.crn ? <div className="font-medium">CR no.: {sl.crn}</div> : <div className="font-medium">{sl.otherIdLabel}: {sl.otherId}</div>}</F>}
        {sl.stateLabel && <F s={s} k="seller.state" need={doc.tax.india}><div className="muted">State: {sl.stateLabel}</div></F>}
      </div>
    </div>
  );
}

/** Rows of the details strip: number, date, due date, reference, the document's extra refs, IRN acknowledgement. */
export type MetaRow = { label: string; value: string; mono?: boolean; strong?: boolean; /** FIELD_LABEL key; none = always printed */ k?: string };
export function metaRows({ doc, f, s }: BlockProps): MetaRow[] {
  const numberLabel = numberLabelOf(doc.kind);
  const rows: MetaRow[] = [
    { label: label(s, "number", numberLabel), value: doc.number, mono: true, strong: true },
    { label: label(s, "date", "Date"), value: doc.kind === "pos_bill" ? f.dateTime(doc.date) : f.day(doc.date), k: doc.tax.zatca || doc.tax.india ? undefined : "meta.date" },
    ...(doc.dueDate ? [{ label: label(s, "due", "Due date"), value: f.day(doc.dueDate), k: "meta.due" }] : []),
    ...(doc.reference ? [{ label: label(s, "reference", "Reference"), value: doc.reference, k: "meta.reference" }] : []),
    ...doc.refs.map((r) => ({ label: r.label, value: r.value, k: "meta.refs" })),
    ...(doc.placeOfSupply ? [{ label: "Place of supply", value: doc.placeOfSupply, k: "meta.placeOfSupply" }] : []),
    ...(doc.irn?.ackNo ? [{ label: "Ack no.", value: doc.irn.ackNo, mono: true, k: "meta.irn" }] : []),
    ...(doc.irn?.ackDate ? [{ label: "Ack date", value: doc.irn.ackDate, k: "meta.irn" }] : []),
    ...(doc.irn?.ewbNo ? [{ label: "E-way bill", value: `${doc.irn.ewbNo}${doc.irn.ewbValidTill ? ` · till ${doc.irn.ewbValidTill}` : ""}`, mono: true, k: "meta.irn" }] : []),
  ];
  return rows.filter((m) => !m.k || fieldShown(s, m.k));
}

/** A details row's label with its − on the editor's preview. */
export const MetaLabel = ({ m }: { m: MetaRow }) => <FieldSlot k={m.k} inline>{m.label}</FieldSlot>;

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
            {metaRows(p).map((m) => <tr key={m.label}><td className="muted pr-3"><MetaLabel m={m} /></td><td className={`r ${m.mono ? "font-mono" : ""} ${m.strong ? "font-semibold" : ""}`}>{m.value}</td></tr>)}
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
  return (
    <section className="grid grid-cols-2 gap-6 py-4">
      <div>
        <div className="mb-0.5"><Label>{label(s, "customer", doc.partyRole)}</Label></div>
        {c ? (<>
          <div className="text-[1.13em] font-semibold">{c.name}</div>
          {c.company && <F s={s} k="party.company"><div>{c.company}</div></F>}
          {c.address && <F s={s} k="party.address"><div className="muted">{c.address}</div></F>}
          {c.phone && <F s={s} k="party.phone"><div className="muted">Ph: {c.phone}</div></F>}
          {c.taxNumber && <F s={s} k="party.taxNo"><div className="font-medium">{c.taxLabel}: {c.taxNumber}</div></F>}
          {c.stateLabel && <F s={s} k="party.state" need={doc.tax.india}><div className="muted">State: {c.stateLabel}</div></F>}
        </>) : <div className="text-[1.13em] font-semibold">Walk-in customer</div>}
      </div>
      <DetailsLines doc={doc} s={s} />
    </section>
  );
}

/** The document's details beside the customer: branch, prepared by, payment status (each with its −). */
export function DetailsLines({ doc, s, title = "Details", className = "text-right", children }: Omit<BlockProps, "f"> & { title?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <div className={className}>
      <div className="mb-0.5"><Label>{title}</Label></div>
      {children}
      {doc.branch && <F s={s} k="details.branch"><div>Branch: {doc.branch}</div></F>}
      {doc.preparedBy && <F s={s} k="details.preparedBy"><div>Prepared by: {doc.preparedBy}</div></F>}
      {doc.paymentStatus && <F s={s} k="details.status"><div>Status: <span className="font-semibold">{doc.paymentStatus}</span></div></F>}
    </div>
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
      <thead><tr>{list.map((c, j) => <ColumnHead key={j} k={c.key} className={c.thClass} width={s.layout.widths[c.key]} cells={list.filter((x) => x.key === c.key).length}>{c.th}</ColumnHead>)}</tr></thead>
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
      {r.nameAr && <div className="font-medium" dir="rtl" lang="ar">{r.nameAr}</div>}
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

/** Amount in words (its own section: drag it above, below or beside the totals). */
export function WordsBlock({ doc, s, className = "" }: Omit<BlockProps, "f"> & { className?: string }) {
  if (doc.flags.noPrices) return null;
  const w = wordsOf(doc, s);
  if (!w.en && !w.ar) return null;
  return (
    <div className={className}>
      <Label>{label(s, "words", "Amount in words")}</Label>
      {w.en && <div className="font-medium">{w.en}</div>}
      {w.ar && <div dir="rtl" lang="ar" className="ar font-medium">{w.ar}</div>}
      {doc.marginNote && <div className="mt-1 text-[0.9em]">{doc.marginNote}</div>}
    </div>
  );
}

/** Tax by rate (VAT @ 5% …). */
export function TaxSummaryBlock({ doc, f, s, className = "" }: BlockProps & { className?: string }) {
  if (doc.flags.noPrices || !s.totals.taxSummary || !doc.taxSummary.length) return null;
  return (
    <div className={className}>
      <Label>Tax summary</Label>
      <table className="mt-1 !w-auto text-[0.95em]"><tbody>
        {doc.taxSummary.map((t) => <tr key={t.component + t.rate}><td className="pr-4">{t.component} @ {t.rate}%</td><td className="r">{f.money(t.amount)}</td></tr>)}
      </tbody></table>
    </div>
  );
}

/** Payments received against the document. */
export function PaymentsBlock({ doc, f, s, className = "" }: BlockProps & { className?: string }) {
  if (doc.flags.noPrices || !s.totals.showPaidAndDue || !doc.payments.length) return null;
  return (
    <div className={className}>
      <Label>Payments received</Label>
      <table className="mt-1 !w-auto text-[0.95em]"><tbody>
        {doc.payments.map((p, i) => <tr key={i}><td className="whitespace-nowrap pr-4">{f.day(p.date)}</td><td className="pr-4">{p.method}{p.reference ? ` · ${p.reference}` : ""}</td><td className="r">{f.money(p.amount)}</td></tr>)}
      </tbody></table>
    </div>
  );
}

/** The bottom part of an A4 bill as separate sections, each dragged on its own (Sections). */
export function bottomParts(b: BlockProps, totals?: ReactNode) {
  const top = "mt-4 border-t border-[var(--line-soft)] pt-4";
  return {
    words: <WordsBlock doc={b.doc} s={b.s} className="mt-4" />,
    taxes: <TaxSummaryBlock {...b} className="mt-3" />,
    payments: <PaymentsBlock {...b} className="mt-3" />,
    notes: <NotesBlock doc={b.doc} className="mt-3" />,
    totals: <div className={`keep ml-auto w-full max-w-[92mm] ${top}`}>{totals ?? <TotalsBlock {...b} />}</div>,
  };
}
/** The bottom sections in the template's order; by default words, tax summary, payments and notes stack on the left, the totals beside them. */
export const BOTTOM_SECTIONS = ["words", "taxes", "payments", "notes", "totals"] as const;
export const BOTTOM_LAYOUT = { join: ["totals"], stack: ["taxes", "payments", "notes"] };

export function NotesBlock({ doc, className = "", title = "Notes" }: { doc: PrintDoc; className?: string; title?: ReactNode }) {
  // modules/loyalty.md §10: the points line rides with the notes, so every A4 template prints it
  const pts = doc.loyalty ? <div className="mt-1"><LoyaltyWords loyalty={doc.loyalty} /></div> : null;
  if (!doc.notes && !doc.repairNote) return pts ? <div className={className}>{pts}</div> : null;
  return (
    <div className={className}>
      {pts}
      <Label>{title}</Label>
      {doc.repairNote && <div className="font-semibold">{doc.repairNote}</div>}
      {doc.notes && !(doc.repairNote && doc.repairNote.startsWith(doc.notes)) && <div className="whitespace-pre-wrap">{doc.notes}</div>}
    </div>
  );
}

/** Every row of the totals box, for templates that lay it out their own way (Saudi boxed). */
export type TotalRow = { label: string; ar?: ArKey; value: string; strong?: boolean; grand?: boolean; due?: boolean; /** FIELD_LABEL key; none = always printed */ k?: string };
/** `need`: rows the template must print whatever the company took off (ZATCA: taxable value and VAT). */
export function totalRows(doc: PrintDoc, f: PrintFormat, s: TemplateSettings, need: readonly string[] = []) {
  const t = doc.totals;
  const gt = (v: string) => Math.abs(Number(v)) > 0.004;
  const rows: TotalRow[] = [];
  if (!t.afterDiscount) rows.push({ label: "Taxable value", ar: "subtotal", value: f.money(t.lineTaxable), k: "totals.taxable" });
  if (!t.afterDiscount && doc.flags.showTax) rows.push({ label: "Tax", ar: "totalVat", value: f.money(t.lineTax), k: "totals.tax" });
  rows.push({ label: "Items total", value: f.money(t.subtotal), strong: true, k: "totals.itemsTotal" });
  if (gt(t.discount)) rows.push({ label: t.discountLabel, ar: "discount", value: `−${f.money(t.discount)}`, k: "totals.discount" });
  if (t.afterDiscount) rows.push({ label: "Taxable value", ar: "subtotal", value: f.money(t.taxableCharged), k: "totals.taxable" });
  if (t.afterDiscount) rows.push({ label: "Tax", ar: "totalVat", value: f.money(t.taxCharged), k: "totals.tax" });
  if (gt(t.marginTotal)) rows.push({ label: "Second-hand goods (margin scheme)", value: f.money(t.marginTotal) });
  if (gt(t.shipping)) rows.push({ label: "Shipping", value: f.money(t.shipping), k: "totals.shipping" });
  for (const c of t.otherCharges) rows.push({ label: c.label, value: f.money(c.amount) });
  if (Math.abs(Number(t.roundOff)) >= 0.005) rows.push({ label: "Round off", value: f.money(t.roundOff), k: "totals.roundOff" });
  rows.push({ label: label(s, "grand", "Grand total"), ar: "grand", value: f.money(t.grand), grand: true });
  if (s.totals.showPaidAndDue && gt(t.paid)) rows.push({ label: "Paid", ar: "paid", value: f.money(t.paid), k: "totals.paid" });
  if (s.totals.showPaidAndDue && Number(t.due) > 0.005 && doc.status !== "cancelled") rows.push({ label: "Balance due", ar: "due_amount", value: f.money(t.due), due: true, k: "totals.due" });
  if (Number(t.saved) > 0.004 && doc.status !== "cancelled") rows.push({ label: "You saved", value: f.money(t.saved!), strong: true });
  return rows
    .filter((r) => !r.k || fieldShown(s, r.k, need.includes(r.k)))
    .map((r) => (r.k && need.includes(r.k) ? { ...r, k: undefined } : r));
}

/** A totals row's label with its − on the editor's preview. */
export const RowLabel = ({ r }: { r: { label: string; k?: string } }) => <FieldSlot k={r.k} inline>{r.label}</FieldSlot>;

/** Taxable value, tax, discount, charges, grand total, paid, balance due. */
export function TotalsBlock({ doc, f, s }: BlockProps) {
  if (doc.flags.noPrices) return <ReceivedBy />;
  return (
    <table className="text-[1.04em]"><tbody>
      {totalRows(doc, f, s).map((r, i) => r.grand
        ? <tr key={i}><td className="border-y-2 border-[var(--accent)] py-2 text-[1.2em] font-bold"><RowLabel r={r} /></td><td className="r border-y-2 border-[var(--accent)] py-2 text-[1.3em] font-bold">{r.value}</td></tr>
        : r.due
          ? <tr key={i}><td className="py-1 font-bold text-[#b91c1c]"><RowLabel r={r} /></td><td className="r py-1 font-bold text-[#b91c1c]">{r.value}</td></tr>
          : <tr key={i}><td className={`py-1 ${r.strong ? "font-semibold" : "muted"}`}><RowLabel r={r} /></td><td className={`r py-1 ${r.strong ? "font-semibold" : ""}`}>{r.value}</td></tr>)}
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
