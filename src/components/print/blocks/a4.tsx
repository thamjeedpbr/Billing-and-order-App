/**
 * A4 blocks the A4 templates arrange (docs/33 §2, §5): header · details · parties · items · words / totals · QR ·
 * terms and signature. They read a PrintDoc (lib/print/doc.ts) and the template's settings (lib/print/settings.ts),
 * format with lib/print/format.ts and do no maths; country rules come from blocks/common.ts. Server components.
 */
import type { PrintDoc } from "@/lib/print/doc";
import type { PrintFormat } from "@/lib/print/format";
import type { TemplateSettings } from "@/lib/print/settings";
import { DENSITY, QR_MM, heading, label, numberLabelOf, qrOf, sellerNames, wordsOf, type ArKey } from "./common";

export type BlockProps = { doc: PrintDoc; f: PrintFormat; s: TemplateSettings };

/** Base CSS of an A4 page: paper size, the items grid, numbers right-aligned; `--accent` from the template's style. */
export function a4Css(s: TemplateSettings) {
  const d = DENSITY[s.style.density];
  return `
  .a4 { --accent: ${s.style.accent}; width: 210mm; min-height: 297mm; padding: 12mm 12mm 14mm; box-sizing: border-box; font-size: ${d.font}px; }
  @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } .a4 { margin: 0; box-shadow: none !important; } }
  .a4 table { width: 100%; border-collapse: collapse; }
  .a4 .items th { background: #f3f4f6; font-weight: 600; font-size: ${d.font - 1}px; text-transform: uppercase; letter-spacing: .03em; color: #374151; padding: ${d.pad}px 6px; border-bottom: 1px solid #d1d5db; text-align: left; }
  .a4 .items td { padding: ${d.pad}px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  .a4 .items tr { break-inside: avoid; }
  .a4 .items thead { display: table-header-group; }
  .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
  .a4 .c { text-align: center !important; }
  .a4 .muted { color: #6b7280; }
  .a4 .ar { font-family: "Noto Naskh Arabic", "Geeza Pro", "Arial", sans-serif; direction: rtl; }
  .a4 .keep { break-inside: avoid; }
`;
}

export const Label = ({ children }: { children: React.ReactNode }) => <div className="muted text-[0.87em] font-semibold uppercase tracking-[.1em]">{children}</div>;

export function CancelledStamp({ doc }: { doc: PrintDoc }) {
  if (doc.status !== "cancelled" && doc.status !== "draft") return null;
  return <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[24deg] rounded-lg border-[6px] border-red-600/25 px-8 py-2 text-[72px] font-black tracking-widest text-red-600/20">{doc.status === "draft" ? "DRAFT" : "CANCELLED"}</span></div>;
}

/** Seller block: logo + name + address lines, or the company's letterhead image across the top. */
export function SellerBlock({ doc, s }: Omit<BlockProps, "f">) {
  const sl = doc.seller;
  const n = sellerNames(doc, s);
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
  return (
    <>
      <header className="flex items-start justify-between gap-6 border-b-2 border-[var(--accent)] pb-4">
        <SellerBlock doc={doc} s={s} />
        <div className="shrink-0 text-right">
          <div className="text-[1.55em] font-bold uppercase tracking-[.08em] text-[var(--accent)]">{h.en}</div>
          {h.ar && <div className="ar text-[1.3em] font-bold">{h.ar}</div>}
          <table className="mt-2 ml-auto !w-auto"><tbody>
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

/** # · Item · HSN · Qty · Rate · Disc · Taxable · Tax % · Tax · Amount, with a totals row. `gst`: CGST/SGST/IGST columns (India). */
export function ItemsTable({ doc, f, s, gst = false }: BlockProps & { gst?: boolean }) {
  if (doc.flags.noPrices) return <QtyTable doc={doc} f={f} s={s} />;
  const col = columnsOf(doc, s);
  const t = doc.totals;
  const foot = "!border-b-0 pt-2";
  const split = gst && col.tax;
  const igst = split && doc.interState;
  const sum = (k: "cgst" | "sgst" | "igst") => t.gst?.[k] ?? "0";
  return (
    <table className="items">
      <thead><tr>
        <th className="w-7">#</th>
        <th>{label(s, "item", "Item")}</th>
        {col.sku && <th className="w-20">SKU</th>}
        {col.hsn && <th className="w-20">{doc.tax.india ? "HSN/SAC" : "HS code"}</th>}
        <th className="r w-16">{label(s, "qty", "Qty")}</th>
        <th className="r w-20">{col.incl ? "Rate (incl.)" : label(s, "rate", "Rate")}</th>
        {col.disc && <th className="r w-16">Disc.</th>}
        <th className="r w-20">Taxable</th>
        {col.tax && !split && <><th className="r w-12">{doc.tax.tax}</th><th className="r w-16">Tax</th></>}
        {split && !igst && <><th className="r w-16">CGST</th><th className="r w-16">SGST</th></>}
        {igst && <th className="r w-16">IGST</th>}
        <th className="r w-20">Amount</th>
      </tr></thead>
      <tbody>
        {doc.lines.map((r, i) => (
          <tr key={r.id}>
            <td className="muted">{i + 1}</td>
            <td>
              <div className="font-medium">{r.name}</div>
              {r.note && <div className="muted whitespace-pre-wrap text-[0.9em]">{r.note}</div>}
              {r.usedNote && <div className="muted text-[0.9em]">{r.usedNote}</div>}
              {col.serial && r.serials && <div className="muted break-all font-mono text-[0.9em]">{r.serials}</div>}
            </td>
            {col.sku && <td className="font-mono text-[0.9em]">{r.sku ?? "—"}</td>}
            {col.hsn && <td className="font-mono text-[0.9em]">{r.hsn ?? "—"}</td>}
            <td className="r whitespace-nowrap">{f.q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</td>
            <td className="r">{f.n2(col.incl ? r.rateInc : r.rateExc)}</td>
            {col.disc && <td className="r">{Number(r.discExc) > 0.004 ? <>{f.n2(r.discExc)}{r.discLabel && <div className="muted text-[0.85em]">{r.discLabel}</div>}</> : "—"}</td>}
            <td className="r">{r.margin ? "—" : f.n2(r.taxable)}</td>
            {col.tax && !split && <><td className="r">{r.margin ? "Margin" : r.taxRate ? `${r.taxRate}%` : "—"}</td><td className="r">{r.margin ? "—" : f.n2(r.tax)}</td></>}
            {split && !igst && <><td className="r">{r.margin ? "—" : <>{f.n2(r.cgst)}<div className="muted text-[0.85em]">{r.taxRate / 2}%</div></>}</td><td className="r">{r.margin ? "—" : <>{f.n2(r.sgst)}<div className="muted text-[0.85em]">{r.taxRate / 2}%</div></>}</td></>}
            {igst && <td className="r">{r.margin ? "—" : <>{f.n2(r.igst)}<div className="muted text-[0.85em]">{r.taxRate}%</div></>}</td>}
            <td className="r font-semibold">{f.n2(r.amount)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr className="font-semibold">
        <td colSpan={2 + (col.sku ? 1 : 0) + (col.hsn ? 1 : 0)} className={foot}>Total ({t.itemCount} item{t.itemCount === 1 ? "" : "s"})</td>
        <td className={`r ${foot}`}>{f.q(t.qty)}</td>
        <td className="!border-b-0" />
        {col.disc && <td className={`r ${foot}`}>{f.n2(t.lineDisc)}</td>}
        <td className={`r ${foot}`}>{f.n2(t.lineTaxable)}</td>
        {col.tax && !split && <><td className="!border-b-0" /><td className={`r ${foot}`}>{f.n2(t.lineTax)}</td></>}
        {split && !igst && <><td className={`r ${foot}`}>{f.n2(sum("cgst"))}</td><td className={`r ${foot}`}>{f.n2(sum("sgst"))}</td></>}
        {igst && <td className={`r ${foot}`}>{f.n2(sum("igst"))}</td>}
        <td className={`r ${foot}`}>{f.n2(t.lineAmount)}</td>
      </tr></tfoot>
    </table>
  );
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

/** Terms, bank details, footer text, and the signature box. */
export function SignOff({ doc, s }: Omit<BlockProps, "f">) {
  const ft = s.footer;
  return (
    <footer className="keep mt-8 space-y-4">
      {(ft.terms || ft.bank) && (
        <div className="grid grid-cols-2 gap-6 text-[0.92em]">
          {ft.terms ? <div><Label>Terms & conditions</Label><div className="whitespace-pre-wrap">{ft.terms}</div></div> : <div />}
          {ft.bank && <div><Label>Bank details</Label><div className="whitespace-pre-wrap">{ft.bank}</div></div>}
        </div>
      )}
      <div className="flex items-end justify-between gap-6">
        <div className="muted max-w-[110mm] whitespace-pre-wrap text-[0.9em]">{ft.text || "Thank you for your business. This is a computer-generated invoice."}</div>
        {ft.signature && (
          <div className="text-center">
            <div className="mb-1 text-[0.95em] font-semibold">For {sellerNames(doc, s).en}</div>
            <div className={ft.stamp ? "h-20" : "h-12"} />
            <div className="muted border-t border-[#9ca3af] px-8 pt-1 text-[0.9em]">Authorised signatory{ft.stamp ? " & stamp" : ""}</div>
          </div>
        )}
      </div>
    </footer>
  );
}

/** Delivery note: what was handed over, no prices. */
function QtyTable({ doc, f, s }: BlockProps) {
  const col = columnsOf(doc, s);
  return (
    <table className="items">
      <thead><tr>
        <th className="w-7">#</th>
        <th>{label(s, "item", "Item")}</th>
        {col.sku && <th className="w-24">SKU</th>}
        {col.hsn && <th className="w-20">{doc.tax.india ? "HSN/SAC" : "HS code"}</th>}
        <th className="r w-24">{label(s, "qty", "Qty")}</th>
      </tr></thead>
      <tbody>
        {doc.lines.map((r, i) => (
          <tr key={r.id}>
            <td className="muted">{i + 1}</td>
            <td>
              <div className="font-medium">{r.name}</div>
              {r.note && <div className="muted whitespace-pre-wrap text-[0.9em]">{r.note}</div>}
              {col.serial && r.serials && <div className="muted break-all font-mono text-[0.9em]">{r.serials}</div>}
            </td>
            {col.sku && <td className="font-mono text-[0.9em]">{r.sku ?? "—"}</td>}
            {col.hsn && <td className="font-mono text-[0.9em]">{r.hsn ?? "—"}</td>}
            <td className="r whitespace-nowrap">{f.q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr className="font-semibold">
        <td colSpan={2 + (col.sku ? 1 : 0) + (col.hsn ? 1 : 0)} className="!border-b-0 pt-2">Total ({doc.totals.itemCount} item{doc.totals.itemCount === 1 ? "" : "s"})</td>
        <td className="r !border-b-0 pt-2">{f.q(doc.totals.qty)}</td>
      </tr></tfoot>
    </table>
  );
}

/** Delivery note: the receiver signs for the goods. */
function ReceivedBy() {
  return (
    <div className="self-start rounded border border-[#d1d5db] p-3">
      <div className="muted text-[0.87em] font-semibold uppercase tracking-[.1em]">Received in good condition</div>
      <div className="mt-8 grid grid-cols-2 gap-4 text-[0.9em]"><div className="border-t border-[#9ca3af] pt-1">Name and signature</div><div className="border-t border-[#9ca3af] pt-1">Date</div></div>
    </div>
  );
}
