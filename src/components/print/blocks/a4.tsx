/**
 * A4 blocks every A4 template arranges (docs/33 §5): DocHeader, PartyBlock, ItemsTable, TotalsBlock, WordsBlock,
 * SignOff. They read only a PrintDoc (lib/print/doc.ts) and format with lib/print/format.ts: no maths, no country
 * literals (labels come from doc.tax — taxWords). Server components.
 */
import type { SalePrintDoc } from "@/lib/print/doc";
import type { PrintFormat } from "@/lib/print/format";

type P = { doc: SalePrintDoc; f: PrintFormat };

/** Base CSS of an A4 page: paper size, the items grid, numbers right-aligned. */
export const A4_CSS = `
  .a4 { width: 210mm; min-height: 297mm; padding: 12mm 12mm 14mm; box-sizing: border-box; }
  @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } .a4 { margin: 0; } }
  .a4 table { width: 100%; border-collapse: collapse; }
  .a4 .items th { background: #f3f4f6; font-weight: 600; font-size: 10.5px; text-transform: uppercase; letter-spacing: .03em; color: #374151; padding: 6px 6px; border-bottom: 1px solid #d1d5db; text-align: left; }
  .a4 .items td { padding: 6px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  .a4 .items tr { break-inside: avoid; }
  .a4 .items thead { display: table-header-group; }
  .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
  .a4 .muted { color: #6b7280; }
`;

const Label = ({ children }: { children: React.ReactNode }) => <div className="muted text-[10px] font-semibold uppercase tracking-[.1em]">{children}</div>;

export function CancelledStamp({ doc }: { doc: SalePrintDoc }) {
  if (doc.status !== "cancelled") return null;
  return <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[24deg] rounded-lg border-[6px] border-red-600/25 px-8 py-2 text-[72px] font-black tracking-widest text-red-600/20">CANCELLED</span></div>;
}

/** Seller on the left; heading, QR and the document's numbers on the right. */
export function DocHeader({ doc, qr = "top" }: P & { qr?: "top" | "none" }) {
  const s = doc.seller;
  return (
    <>
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#111827] pb-4">
        <div className="flex min-w-0 items-start gap-3">
          {s.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host, printed as is
            <img src={s.logoUrl} alt="" className="h-14 w-14 shrink-0 object-contain" />
          )}
          <div className="min-w-0">
            <div className="text-[20px] font-bold leading-tight">{s.name}</div>
            {s.branch && <div className="font-medium">{s.branch}</div>}
            {s.address && <div className="muted max-w-[95mm]">{s.address}</div>}
            <div className="muted">{[s.phone && `Ph: ${s.phone}`, s.email].filter(Boolean).join("  ·  ")}</div>
            {s.taxNumber && <div className="mt-0.5 font-semibold">{s.taxLabel}: {s.taxNumber}</div>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[18px] font-bold uppercase tracking-[.08em]">{doc.title}</div>
          {qr === "top" && doc.qr && <div className="mt-1 ml-auto h-[26mm] w-[26mm] [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: doc.qr.svg }} />}
          <table className="mt-2 ml-auto !w-auto text-[11.5px]"><tbody>
            <Meta label="Invoice no." value={doc.number} mono strong />
            <Meta label="Date" value={doc.date} />
            {doc.dueDate && <Meta label="Due date" value={doc.dueDate} />}
            {doc.reference && <Meta label="Reference" value={doc.reference} />}
            {doc.irn?.ackNo && <Meta label="Ack no." value={doc.irn.ackNo} mono />}
            {doc.irn?.ackDate && <Meta label="Ack date" value={doc.irn.ackDate} />}
            {doc.irn?.ewbNo && <Meta label="E-way bill" value={`${doc.irn.ewbNo}${doc.irn.ewbValidTill ? ` · till ${doc.irn.ewbValidTill}` : ""}`} mono />}
          </tbody></table>
        </div>
      </header>
      {doc.irn && <div className="border-b border-black/20 pb-1 text-[10.5px]"><span className="muted">IRN: </span><span className="break-all font-mono">{doc.irn.irn}</span></div>}
    </>
  );
}

function Meta({ label, value, mono, strong }: { label: string; value: string; mono?: boolean; strong?: boolean }) {
  return <tr><td className="muted pr-3">{label}</td><td className={`r ${mono ? "font-mono" : ""} ${strong ? "font-semibold" : ""}`}>{value}</td></tr>;
}

/** Bill to (left) and the bill's details (right). */
export function PartyBlock({ doc }: P) {
  const c = doc.customer;
  return (
    <section className="grid grid-cols-2 gap-6 py-4">
      <div>
        <div className="mb-0.5"><Label>Bill to</Label></div>
        {c ? (<>
          <div className="text-[13px] font-semibold">{c.name}</div>
          {c.company && <div>{c.company}</div>}
          {c.address && <div className="muted">{c.address}</div>}
          {c.phone && <div className="muted">Ph: {c.phone}</div>}
          {c.taxNumber && <div className="font-medium">{c.taxLabel}: {c.taxNumber}</div>}
        </>) : <div className="text-[13px] font-semibold">Walk-in customer</div>}
      </div>
      <div className="text-right">
        <div className="mb-0.5"><Label>Details</Label></div>
        {doc.branch && <div>Branch: {doc.branch}</div>}
        <div>Prepared by: {doc.preparedBy}</div>
        <div>Status: <span className="font-semibold">{doc.paymentStatus}</span></div>
      </div>
    </section>
  );
}

/** # · Item · HSN · Qty · Rate · Disc · Taxable · Tax % · Tax · Amount, with a totals row. */
export function ItemsTable({ doc, f }: P) {
  const { showHsn, showDisc, showTax } = doc.flags;
  const t = doc.totals;
  const foot = "!border-b-0 pt-2";
  return (
    <table className="items">
      <thead><tr>
        <th className="w-7">#</th>
        <th>Item</th>
        {showHsn && <th className="w-20">{doc.tax.india ? "HSN/SAC" : "HS code"}</th>}
        <th className="r w-20">Qty</th>
        <th className="r w-24">Rate</th>
        {showDisc && <th className="r w-20">Disc.</th>}
        <th className="r w-24">Taxable</th>
        {showTax && <><th className="r w-14">{doc.tax.tax}</th><th className="r w-20">Tax</th></>}
        <th className="r w-24">Amount</th>
      </tr></thead>
      <tbody>
        {doc.lines.map((r, i) => (
          <tr key={r.id}>
            <td className="muted">{i + 1}</td>
            <td>
              <div className="font-medium">{r.name}</div>
              {r.note && <div className="muted whitespace-pre-wrap text-[10.5px]">{r.note}</div>}
              {r.usedNote && <div className="muted text-[10.5px]">{r.usedNote}</div>}
              {r.serials && <div className="muted break-all font-mono text-[10.5px]">{r.serials}</div>}
            </td>
            {showHsn && <td className="font-mono text-[10.5px]">{r.hsn ?? "—"}</td>}
            <td className="r whitespace-nowrap">{f.q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</td>
            <td className="r">{f.n2(r.rateExc)}</td>
            {showDisc && <td className="r">{Number(r.discExc) > 0.004 ? <>{f.n2(r.discExc)}{r.discLabel && <div className="muted text-[10px]">{r.discLabel}</div>}</> : "—"}</td>}
            <td className="r">{r.margin ? "—" : f.n2(r.taxable)}</td>
            {showTax && <><td className="r">{r.margin ? "Margin" : r.taxRate ? `${r.taxRate}%` : "—"}</td><td className="r">{r.margin ? "—" : f.n2(r.tax)}</td></>}
            <td className="r font-semibold">{f.n2(r.amount)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr className="font-semibold">
        <td colSpan={2 + (showHsn ? 1 : 0)} className={foot}>Total ({t.itemCount} item{t.itemCount === 1 ? "" : "s"})</td>
        <td className={`r ${foot}`}>{f.q(t.qty)}</td>
        <td className="!border-b-0" />
        {showDisc && <td className={`r ${foot}`}>{f.n2(t.lineDisc)}</td>}
        <td className={`r ${foot}`}>{f.n2(t.lineTaxable)}</td>
        {showTax && <><td className="!border-b-0" /><td className={`r ${foot}`}>{f.n2(t.lineTax)}</td></>}
        <td className={`r ${foot}`}>{f.n2(t.lineAmount)}</td>
      </tr></tfoot>
    </table>
  );
}

/** Amount in words (and in Arabic where the country reads it), tax summary, payments, notes. */
export function WordsBlock({ doc, f }: P) {
  return (
    <div className="space-y-3">
      <div>
        <Label>Amount in words</Label>
        <div className="font-medium">{doc.words}</div>
        {doc.wordsAr && <div dir="rtl" lang="ar" className="font-medium">{doc.wordsAr}</div>}
      </div>
      {doc.taxSummary.length > 0 && (
        <div>
          <Label>Tax summary</Label>
          <table className="mt-1 !w-auto text-[11px]"><tbody>
            {doc.taxSummary.map((t) => <tr key={t.component + t.rate}><td className="pr-4">{t.component} @ {t.rate}%</td><td className="r">{f.money(t.amount)}</td></tr>)}
          </tbody></table>
        </div>
      )}
      {doc.marginNote && <div className="text-[10.5px]">{doc.marginNote}</div>}
      {doc.payments.length > 0 && (
        <div>
          <Label>Payments received</Label>
          <table className="mt-1 !w-auto text-[11px]"><tbody>
            {doc.payments.map((p, i) => <tr key={i}><td className="pr-4">{p.date}</td><td className="pr-4">{p.method}{p.reference ? ` · ${p.reference}` : ""}</td><td className="r">{f.money(p.amount)}</td></tr>)}
          </tbody></table>
        </div>
      )}
      {(doc.notes || doc.repairNote) && (
        <div>
          <Label>Notes</Label>
          {doc.repairNote && <div className="font-semibold">{doc.repairNote}</div>}
          {doc.notes && !(doc.repairNote && doc.repairNote.startsWith(doc.notes)) && <div className="whitespace-pre-wrap">{doc.notes}</div>}
        </div>
      )}
    </div>
  );
}

/** Taxable value, tax, discount, charges, grand total, paid, balance due. */
export function TotalsBlock({ doc, f }: P) {
  const t = doc.totals;
  const gt = (v: string) => Math.abs(Number(v)) > 0.004;
  return (
    <table className="self-start text-[12px]"><tbody>
      {!t.afterDiscount && <TotalRow label="Taxable value" value={f.money(t.lineTaxable)} />}
      {!t.afterDiscount && doc.flags.showTax && <TotalRow label="Tax" value={f.money(t.lineTax)} />}
      <TotalRow label="Items total" value={f.money(t.subtotal)} strong />
      {gt(t.discount) && <TotalRow label={t.discountLabel} value={`−${f.money(t.discount)}`} />}
      {t.afterDiscount && <TotalRow label="Taxable value" value={f.money(t.taxableCharged)} />}
      {t.afterDiscount && <TotalRow label="Tax" value={f.money(t.taxCharged)} />}
      {gt(t.marginTotal) && <TotalRow label="Second-hand goods (margin scheme)" value={f.money(t.marginTotal)} />}
      {gt(t.shipping) && <TotalRow label="Shipping" value={f.money(t.shipping)} />}
      {t.otherCharges.map((c, i) => <TotalRow key={i} label={c.label} value={f.money(c.amount)} />)}
      {Math.abs(Number(t.roundOff)) >= 0.005 && <TotalRow label="Round off" value={f.money(t.roundOff)} />}
      <tr><td className="border-y-2 border-[#111827] py-2 text-[14px] font-bold">Grand total</td><td className="r border-y-2 border-[#111827] py-2 text-[15px] font-bold">{f.money(t.grand)}</td></tr>
      {gt(t.paid) && <TotalRow label="Paid" value={f.money(t.paid)} />}
      {Number(t.due) > 0.005 && doc.status !== "cancelled" && <tr><td className="py-1 font-bold text-[#b91c1c]">Balance due</td><td className="r py-1 font-bold text-[#b91c1c]">{f.money(t.due)}</td></tr>}
    </tbody></table>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <tr><td className={`py-1 ${strong ? "font-semibold" : "muted"}`}>{label}</td><td className={`r py-1 ${strong ? "font-semibold" : ""}`}>{value}</td></tr>;
}

export function SignOff({ doc }: { doc: SalePrintDoc }) {
  return (
    <footer className="mt-10 flex items-end justify-between gap-6" style={{ breakInside: "avoid" }}>
      <div className="muted max-w-[110mm] text-[10.5px]">Thank you for your business. This is a computer-generated invoice.</div>
      <div className="text-center">
        <div className="mb-1 text-[11px] font-semibold">For {doc.seller.name}</div>
        <div className="h-12" />
        <div className="muted border-t border-[#9ca3af] px-8 pt-1 text-[10.5px]">Authorised signatory</div>
      </div>
    </footer>
  );
}
