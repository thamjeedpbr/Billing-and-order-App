import Decimal from "decimal.js";
import type { getSale } from "@/lib/services/sales";
import type { PublicShop } from "@/lib/services/public-docs";
import { storedPriceMode } from "@/lib/services/documents";
import { amountInWords } from "@/lib/words";
import { ReceiptAutoPrint } from "./print";
import { MARGIN_SCHEME_NOTE, type UsedInvoiceInfo } from "@/lib/services/used-devices";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { serialNote } from "@/lib/serials";
import { taxWords } from "@/lib/tax-system";

type Sale = NonNullable<Awaited<ReturnType<typeof getSale>>>;
type Business = { name: string; currencySymbol: string; currencyCode?: string | null; taxLabel1?: string | null; taxNumber1?: string | null; logoUrl?: string | null; timeZone?: string | null; countryId?: number | null; settings?: unknown };

const D = (v: string | number | null | undefined) => new Decimal(v || 0);
const n2 = (v: Decimal.Value) => new Decimal(v).toNumber().toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const q = (v: Decimal.Value) => new Decimal(v).toNumber().toLocaleString("en-IN", { maximumFractionDigits: 3 });

/**
 * A4 tax invoice for sales made in the table view (the POS keeps its 80 mm receipt). Rates are shown before tax and
 * before discount, so Rate × Qty − Disc = Taxable value, + Tax = Amount — the way a GST invoice reads.
 */
export function A4Invoice({ sale, business: b, shop, billingAddress, used = null, repairNote = null, zatcaQr = null, irn = null }: { zatcaQr?: string | null; /** India: the IRP's registration of this e-invoice */ irn?: { irn: string; ackNo: string | null; ackDate: string | null; ewbNo: string | null; ewbValidTill: string | null } | null; sale: Sale; business: Business; shop: PublicShop | null; billingAddress: string | null; used?: UsedInvoiceInfo | null; /** a repair bill: "Repair job R-12 · Repair warranty till …" */ repairNote?: string | null }) {
  const sym = b.currencySymbol;
  const tw = taxWords(b);
  const tz = b.timeZone ?? "Asia/Kolkata";
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" });

  const rows = sale.lines.map((r) => {
    const l = r.l;
    const qty = D(l.quantity);
    // a used phone under the GST margin scheme: shown at its price, its tax (on the margin) is not shown to the buyer
    const margin = !!used?.lines[l.id]?.margin;
    const f = !margin && storedPriceMode(l) === "inclusive" ? D(l.taxRate).div(100).plus(1) : new Decimal(1);
    const before = D(l.unitPriceBeforeDiscount);
    const discUnit = l.lineDiscountType === "percentage" ? before.mul(D(l.lineDiscountValue)).div(100) : l.lineDiscountType ? D(l.lineDiscountValue) : new Decimal(0);
    const rateExc = before.div(f);
    const discExc = discUnit.div(f).mul(qty);
    return {
      id: l.id, name: `${r.productName}${r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}`, note: l.note, sku: r.sku, hsn: r.hsn,
      qty, unit: r.unit, rateExc, discExc, discLabel: l.lineDiscountType === "percentage" && D(l.lineDiscountValue).gt(0) ? `${Number(l.lineDiscountValue)}%` : null,
      taxable: margin ? new Decimal(0) : qty.mul(D(l.unitPriceExc)), taxRate: Number(l.taxRate), tax: margin ? new Decimal(0) : qty.mul(D(l.unitTax)), amount: D(l.lineTotal),
      realTax: qty.mul(D(l.unitTax)), margin, usedInfo: used?.lines[l.id] ?? null,
      // IMEI / serial of every serial-tracked unit (warranty); a used phone already shows its IMEI on its own line
      serials: used?.lines[l.id]?.imei ? null : serialNote(l.serialNumbers),
    };
  });
  const marginTotal = rows.filter((r) => r.margin).reduce((a, r) => a.plus(r.amount), new Decimal(0));
  const showHsn = rows.some((r) => r.hsn);
  const showDisc = rows.some((r) => r.discExc.gt(0.004));
  const showTax = rows.some((r) => r.tax.gt(0.004));
  const sum = (k: "taxable" | "tax" | "amount" | "discExc") => rows.reduce((a, r) => a.plus(r[k]), new Decimal(0));
  // A bill discount since 2026-10-14 also lowers the tax (documents.ts computeTotals): the taxable value and tax charged
  // are the line sums × the share kept. 1 for bills without one, and for older bills.
  const lineTax = rows.reduce((a, r) => a.plus(r.realTax), new Decimal(0));
  const keep = lineTax.gt(0.0001) ? Decimal.min(D(sale.taxAmount).div(lineTax), 1) : new Decimal(1);
  const taxSummary = used?.hasMargin ? used.otherTax : sale.taxBreakup;
  const taxCharged = used?.hasMargin ? used.otherTax.reduce((a, c) => a.plus(D(c.amount)), new Decimal(0)) : D(sale.taxAmount);
  const afterDiscount = keep.lt(0.99995);
  const others = (sale.otherCharges ?? []).filter((c) => Number(c.amount));
  const due = D(sale.grandTotal).minus(D(sale.paidTotal));
  const cancelled = sale.status === "cancelled";

  return (
    <div className="a4 relative mx-auto bg-white text-[11.5px] leading-snug text-[#111827] shadow-[0_4px_24px_rgba(0,0,0,.12)] print:shadow-none">
      <style>{`
        .a4 { width: 210mm; min-height: 297mm; padding: 12mm 12mm 14mm; box-sizing: border-box; }
        @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } .a4 { margin: 0; } }
        .a4 table { width: 100%; border-collapse: collapse; }
        .a4 .items th { background: #f3f4f6; font-weight: 600; font-size: 10.5px; text-transform: uppercase; letter-spacing: .03em; color: #374151; padding: 6px 6px; border-bottom: 1px solid #d1d5db; text-align: left; }
        .a4 .items td { padding: 6px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
        .a4 .items tr { break-inside: avoid; }
        .a4 .items thead { display: table-header-group; }
        .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
        .a4 .muted { color: #6b7280; }
      `}</style>

      {cancelled && <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[24deg] rounded-lg border-[6px] border-red-600/25 px-8 py-2 text-[72px] font-black tracking-widest text-red-600/20">CANCELLED</span></div>}

      {/* header: seller + document */}
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#111827] pb-4">
        <div className="flex min-w-0 items-start gap-3">
          {b.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- print page: the logo is on any host, printed as is
            <img src={b.logoUrl} alt="" className="h-14 w-14 shrink-0 object-contain" />
          )}
          <div className="min-w-0">
            <div className="text-[20px] font-bold leading-tight">{b.name}</div>
            {shop?.name && shop.name !== b.name && <div className="font-medium">{shop.name}</div>}
            {shop?.address && <div className="muted max-w-[95mm]">{shop.address}</div>}
            <div className="muted">{[shop?.mobile && `Ph: ${showPhone(shop.mobile, businessCountry(b))}`, shop?.email].filter(Boolean).join("  ·  ")}</div>
            {b.taxNumber1 && <div className="mt-0.5 font-semibold">{b.taxLabel1 ?? tw.number}: {b.taxNumber1}</div>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[18px] font-bold uppercase tracking-[.08em]">{showTax || b.taxNumber1 ? tw.invoiceTitle : "Invoice"}</div>
          {zatcaQr && <div className="mt-1 ml-auto h-[26mm] w-[26mm] [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: zatcaQr }} />}
          <table className="mt-2 ml-auto !w-auto text-[11.5px]"><tbody>
            <tr><td className="muted pr-3">Invoice no.</td><td className="r font-mono font-semibold">{sale.docNo ?? `#${sale.id}`}</td></tr>
            <tr><td className="muted pr-3">Date</td><td className="r">{day.format(new Date(sale.docDate))}</td></tr>
            {sale.dueDate && <tr><td className="muted pr-3">Due date</td><td className="r">{day.format(new Date(`${sale.dueDate}T12:00:00Z`))}</td></tr>}
            {sale.referenceNo && <tr><td className="muted pr-3">Reference</td><td className="r">{sale.referenceNo}</td></tr>}
            {irn?.ackNo && <tr><td className="muted pr-3">Ack no.</td><td className="r font-mono">{irn.ackNo}</td></tr>}
            {irn?.ackDate && <tr><td className="muted pr-3">Ack date</td><td className="r">{irn.ackDate}</td></tr>}
            {irn?.ewbNo && <tr><td className="muted pr-3">E-way bill</td><td className="r font-mono">{irn.ewbNo}{irn.ewbValidTill ? ` · till ${irn.ewbValidTill}` : ""}</td></tr>}
          </tbody></table>
        </div>
      </header>

      {irn && <div className="border-b border-black/20 pb-1 text-[10.5px]"><span className="muted">IRN: </span><span className="break-all font-mono">{irn.irn}</span></div>}
      {/* parties */}
      <section className="grid grid-cols-2 gap-6 py-4">
        <div>
          <div className="muted mb-0.5 text-[10px] font-semibold uppercase tracking-[.1em]">Bill to</div>
          {sale.customer && !sale.customer.isDefault ? (<>
            <div className="text-[13px] font-semibold">{sale.customer.displayName}</div>
            {sale.customer.businessName && sale.customer.businessName !== sale.customer.displayName && <div>{sale.customer.businessName}</div>}
            {billingAddress && <div className="muted">{billingAddress}</div>}
            {sale.customer.mobile && <div className="muted">Ph: {showPhone(sale.customer.mobile, businessCountry(b))}</div>}
            {sale.customer.taxNumber && <div className="font-medium">GSTIN: {sale.customer.taxNumber}</div>}
          </>) : <div className="text-[13px] font-semibold">Walk-in customer</div>}
        </div>
        <div className="text-right">
          <div className="muted mb-0.5 text-[10px] font-semibold uppercase tracking-[.1em]">Details</div>
          {sale.location && <div>Branch: {sale.location.name}</div>}
          <div>Prepared by: {sale.createdByName}</div>
          <div>Status: <span className="font-semibold">{cancelled ? "Cancelled" : due.gt(0.005) ? (D(sale.paidTotal).gt(0.005) ? "Partly paid" : "Unpaid") : "Paid"}</span></div>
        </div>
      </section>

      {/* items */}
      <table className="items">
        <thead><tr>
          <th className="w-7">#</th>
          <th>Item</th>
          {showHsn && <th className="w-20">{tw.india ? "HSN/SAC" : "HS code"}</th>}
          <th className="r w-20">Qty</th>
          <th className="r w-24">Rate</th>
          {showDisc && <th className="r w-20">Disc.</th>}
          <th className="r w-24">Taxable</th>
          {showTax && <><th className="r w-14">GST</th><th className="r w-20">Tax</th></>}
          <th className="r w-24">Amount</th>
        </tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id}>
              <td className="muted">{i + 1}</td>
              <td>
                <div className="font-medium">{r.name}</div>
                {r.note && <div className="muted whitespace-pre-wrap text-[10.5px]">{r.note}</div>}
                {r.usedInfo && <div className="muted text-[10.5px]">Used device{r.usedInfo.imei ? ` · IMEI ${r.usedInfo.imei}` : ""}{r.usedInfo.grade ? ` · Grade ${r.usedInfo.grade}` : ""}{r.margin ? " · margin scheme" : ""}</div>}
                {r.serials && <div className="muted break-all font-mono text-[10.5px]">{r.serials}</div>}
              </td>
              {showHsn && <td className="font-mono text-[10.5px]">{r.hsn ?? "—"}</td>}
              <td className="r whitespace-nowrap">{q(r.qty)}{r.unit ? ` ${r.unit}` : ""}</td>
              <td className="r">{n2(r.rateExc)}</td>
              {showDisc && <td className="r">{r.discExc.gt(0.004) ? <>{n2(r.discExc)}{r.discLabel && <div className="muted text-[10px]">{r.discLabel}</div>}</> : "—"}</td>}
              <td className="r">{r.margin ? "—" : n2(r.taxable)}</td>
              {showTax && <><td className="r">{r.margin ? "Margin" : r.taxRate ? `${r.taxRate}%` : "—"}</td><td className="r">{r.margin ? "—" : n2(r.tax)}</td></>}
              <td className="r font-semibold">{n2(r.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr className="font-semibold">
          <td colSpan={2 + (showHsn ? 1 : 0)} className="!border-b-0 pt-2">Total ({rows.length} item{rows.length === 1 ? "" : "s"})</td>
          <td className="r !border-b-0 pt-2">{q(rows.reduce((a, r) => a.plus(r.qty), new Decimal(0)))}</td>
          <td className="!border-b-0" />
          {showDisc && <td className="r !border-b-0 pt-2">{n2(sum("discExc"))}</td>}
          <td className="r !border-b-0 pt-2">{n2(sum("taxable"))}</td>
          {showTax && <><td className="!border-b-0" /><td className="r !border-b-0 pt-2">{n2(sum("tax"))}</td></>}
          <td className="r !border-b-0 pt-2">{n2(sum("amount"))}</td>
        </tr></tfoot>
      </table>

      {/* words + totals */}
      <section className="mt-4 grid grid-cols-[1fr_78mm] gap-6 border-t border-[#d1d5db] pt-4" style={{ breakInside: "avoid" }}>
        <div className="space-y-3">
          <div>
            <div className="muted text-[10px] font-semibold uppercase tracking-[.1em]">Amount in words</div>
            <div className="font-medium">{amountInWords(sale.grandTotal)}</div>
          </div>
          {taxSummary.length > 0 && (
            <div>
              <div className="muted text-[10px] font-semibold uppercase tracking-[.1em]">Tax summary</div>
              <table className="mt-1 !w-auto text-[11px]"><tbody>
                {taxSummary.map((t) => <tr key={t.component + t.rate}><td className="pr-4">{t.component} @ {t.rate}%</td><td className="r">{sym}{n2(t.amount)}</td></tr>)}
              </tbody></table>
            </div>
          )}
          {used?.hasMargin && <div className="text-[10.5px]">{MARGIN_SCHEME_NOTE}</div>}
          {sale.payments.length > 0 && (
            <div>
              <div className="muted text-[10px] font-semibold uppercase tracking-[.1em]">Payments received</div>
              <table className="mt-1 !w-auto text-[11px]"><tbody>
                {sale.payments.map((p) => <tr key={p.p.id}><td className="pr-4">{day.format(new Date(p.p.paidAt))}</td><td className="pr-4">{p.method ?? "Payment"}{p.p.referenceNo ? ` · ${p.p.referenceNo}` : ""}</td><td className="r">{sym}{n2(p.amount)}</td></tr>)}
              </tbody></table>
            </div>
          )}
          {(sale.notes || repairNote) && (
            <div>
              <div className="muted text-[10px] font-semibold uppercase tracking-[.1em]">Notes</div>
              {repairNote && <div className="font-semibold">{repairNote}</div>}
              {sale.notes && !(repairNote && repairNote.startsWith(sale.notes)) && <div className="whitespace-pre-wrap">{sale.notes}</div>}
            </div>
          )}
        </div>
        <table className="self-start text-[12px]"><tbody>
          {!afterDiscount && <TotalRow label="Taxable value" value={`${sym}${n2(sum("taxable"))}`} />}
          {!afterDiscount && showTax && <TotalRow label="Tax" value={`${sym}${n2(sum("tax"))}`} />}
          <TotalRow label="Items total" value={`${sym}${n2(sale.subtotal)}`} strong />
          {D(sale.discountAmount).gt(0.004) && <TotalRow label={`Discount${sale.discountType === "percentage" ? ` (${Number(sale.discountValue)}%)` : ""}`} value={`−${sym}${n2(sale.discountAmount)}`} />}
          {afterDiscount && <TotalRow label="Taxable value" value={`${sym}${n2(sum("taxable").mul(keep))}`} />}
          {afterDiscount && <TotalRow label="Tax" value={`${sym}${n2(taxCharged)}`} />}
          {marginTotal.gt(0.004) && <TotalRow label="Second-hand goods (margin scheme)" value={`${sym}${n2(marginTotal)}`} />}
          {D(sale.shippingCharges).gt(0.004) && <TotalRow label="Shipping" value={`${sym}${n2(sale.shippingCharges)}`} />}
          {others.map((c, i) => <TotalRow key={i} label={c.label || "Other charges"} value={`${sym}${n2(c.amount)}`} />)}
          {D(sale.roundOff).abs().gte(0.005) && <TotalRow label="Round off" value={`${sym}${n2(sale.roundOff)}`} />}
          <tr><td className="border-y-2 border-[#111827] py-2 text-[14px] font-bold">Grand total</td><td className="r border-y-2 border-[#111827] py-2 text-[15px] font-bold">{sym}{n2(sale.grandTotal)}</td></tr>
          {D(sale.paidTotal).gt(0.004) && <TotalRow label="Paid" value={`${sym}${n2(sale.paidTotal)}`} />}
          {due.gt(0.005) && !cancelled && <tr><td className="py-1 font-bold text-[#b91c1c]">Balance due</td><td className="r py-1 font-bold text-[#b91c1c]">{sym}{n2(due)}</td></tr>}
        </tbody></table>
      </section>

      {/* sign-off */}
      <footer className="mt-10 flex items-end justify-between gap-6" style={{ breakInside: "avoid" }}>
        <div className="muted max-w-[110mm] text-[10.5px]">Thank you for your business. This is a computer-generated invoice.</div>
        <div className="text-center">
          <div className="mb-1 text-[11px] font-semibold">For {b.name}</div>
          <div className="h-12" />
          <div className="border-t border-[#9ca3af] px-8 pt-1 text-[10.5px] muted">Authorised signatory</div>
        </div>
      </footer>

      <div className="no-print absolute -bottom-12 left-0 right-0"><ReceiptAutoPrint kind="document" /></div>
    </div>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <tr><td className={`py-1 ${strong ? "font-semibold" : "muted"}`}>{label}</td><td className={`r py-1 ${strong ? "font-semibold" : ""}`}>{value}</td></tr>;
}
