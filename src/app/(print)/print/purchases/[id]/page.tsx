import { notFound } from "next/navigation";
import Decimal from "decimal.js";
import { requirePermission } from "@/lib/auth/session";
import { getPurchase } from "@/lib/services/purchases";
import { publicShop } from "@/lib/services/public-docs";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { serialNote } from "@/lib/serials";

/**
 * Printable purchase (A4): a purchase order while it is still ordered, the goods-received note once received. Every
 * serial-tracked line prints the IMEIs / serials received on it — the shop's proof for warranty claims with the supplier.
 */
export default async function PurchasePrint({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("purchase.view_all");
  const b = session.business!;
  const p = await getPurchase(session, Number(id));
  if (!p) notFound();
  const shop = await publicShop(b.id, { locationId: p.locationId });
  const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
  const n2 = (v: Decimal.Value) => D(v).toFixed(2);
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: b.timeZone ?? "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const ordered = p.status === "ordered";
  const title = ordered ? "Purchase order" : "Purchase / goods received";
  const due = D(p.grandTotal).minus(D(p.paidTotal));
  return (
    <div className="a4 mx-auto bg-white text-[11.5px] leading-snug text-[#111827]">
      <style>{`
        .a4 { width: 210mm; min-height: 297mm; padding: 12mm; box-sizing: border-box; }
        @media print { @page { size: A4 portrait; margin: 0; } body { background: #fff !important; } .no-print { display: none !important; } }
        .a4 table { width: 100%; border-collapse: collapse; }
        .a4 .items th { background: #f3f4f6; font-weight: 600; font-size: 10.5px; text-transform: uppercase; color: #374151; padding: 6px; border-bottom: 1px solid #d1d5db; text-align: left; }
        .a4 .items td { padding: 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
        .a4 .items tr { break-inside: avoid; }
        .a4 .r { text-align: right !important; font-variant-numeric: tabular-nums; }
        .a4 .muted { color: #6b7280; }
      `}</style>
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#111827] pb-4">
        <div className="min-w-0">
          <div className="text-[20px] font-bold leading-tight">{b.name}</div>
          {shop?.name && shop.name !== b.name && <div className="font-medium">{shop.name}</div>}
          {shop?.address && <div className="muted max-w-[95mm]">{shop.address}</div>}
          {shop?.mobile && <div className="muted">Ph: {showPhone(shop.mobile, businessCountry(b))}</div>}
          {b.taxNumber1 && <div className="mt-0.5 font-semibold">{b.taxLabel1 ?? "GSTIN"}: {b.taxNumber1}</div>}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[18px] font-bold uppercase tracking-[.08em]">{title}</div>
          <table className="ml-auto mt-2 !w-auto"><tbody>
            <tr><td className="muted pr-3">No.</td><td className="r font-mono font-semibold">{p.docNo ?? `#${p.id}`}</td></tr>
            <tr><td className="muted pr-3">Date</td><td className="r">{day.format(new Date(p.docDate))}</td></tr>
            {p.referenceNo && <tr><td className="muted pr-3">Supplier bill</td><td className="r">{p.referenceNo}</td></tr>}
          </tbody></table>
        </div>
      </header>
      <section className="py-4">
        <div className="muted mb-0.5 text-[10px] font-semibold uppercase tracking-[.1em]">Supplier</div>
        <div className="text-[13px] font-semibold">{p.supplier?.displayName ?? "—"}</div>
        {p.supplier?.mobile && <div className="muted">Ph: {showPhone(p.supplier.mobile, businessCountry(b))}</div>}
        {p.supplier?.taxNumber && <div className="font-medium">GSTIN: {p.supplier.taxNumber}</div>}
      </section>
      <table className="items">
        <thead><tr><th className="w-7">#</th><th>Item</th><th className="r w-20">Qty</th>{!ordered && <th className="r w-20">Received</th>}<th className="r w-24">Rate</th><th className="r w-24">Amount</th></tr></thead>
        <tbody>
          {p.lines.map((r, i) => (
            <tr key={r.l.id}>
              <td className="muted">{i + 1}</td>
              <td>
                <div className="font-medium">{r.productName}{r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}</div>
                {r.l.lotNumber && <div className="muted text-[10.5px]">Batch {r.l.lotNumber}</div>}
                {serialNote(r.l.serialNumbers) && <div className="muted break-all font-mono text-[10.5px]">{serialNote(r.l.serialNumbers)}</div>}
              </td>
              <td className="r">{Number(r.l.quantity)}{r.unit ? ` ${r.unit}` : ""}</td>
              {!ordered && <td className="r">{Number(r.l.quantityReceived ?? 0)}</td>}
              <td className="r">{n2(r.l.unitPriceInc)}</td>
              <td className="r font-semibold">{n2(r.l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="ml-auto mt-3 !w-[80mm]"><tbody>
        <tr><td className="muted">Subtotal</td><td className="r">{n2(p.subtotal)}</td></tr>
        {D(p.discountAmount).gt(0) && <tr><td className="muted">Discount</td><td className="r">-{n2(p.discountAmount)}</td></tr>}
        {D(p.taxAmount).gt(0) && <tr><td className="muted">Tax</td><td className="r">{n2(p.taxAmount)}</td></tr>}
        <tr><td className="pt-1 text-[13px] font-bold">Total</td><td className="r pt-1 text-[13px] font-bold">{b.currencySymbol}{n2(p.grandTotal)}</td></tr>
        {!ordered && D(p.paidTotal).gt(0) && <tr><td className="muted">Paid</td><td className="r">{n2(p.paidTotal)}</td></tr>}
        {!ordered && due.gt(0.005) && <tr><td className="font-semibold">Balance due</td><td className="r font-semibold">{n2(due)}</td></tr>}
      </tbody></table>
      {p.notes && <div className="mt-4 whitespace-pre-wrap"><span className="muted">Notes: </span>{p.notes}</div>}
      <ReceiptAutoPrint kind="document" />
    </div>
  );
}
