import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { fmt } from "@/components/documents/money";
import { ReceiptAutoPrint } from "./print";
import { fmtDateTime } from "@/lib/format";
import { desc, eq } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { publicShop } from "@/lib/services/public-docs";
import { A4Invoice } from "./A4Invoice";
import { repairBillNote } from "@/lib/services/repair";
import { MARGIN_SCHEME_NOTE, usedInvoiceInfo } from "@/lib/services/used-devices";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { serialNote } from "@/lib/serials";
import QRCode from "qrcode";
import { taxWords } from "@/lib/tax-system";
import { zatcaTlv } from "@/lib/zatca";
import { sellerAddressFor, zatcaSettings } from "@/lib/services/zatca";
import { einvoiceMetaOf } from "@/lib/services/einvoice";

/**
 * Printable sale. POS bills (and kitchen / token orders billed at the counter) print as the 80 mm thermal receipt;
 * invoices made in the table view print as an A4 tax invoice (A4Invoice.tsx). `?format=a4|receipt` forces either.
 * Auto-prints on open.
 */
export default async function Receipt({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string; auto?: string }> }) {
  const { id } = await params;
  const { format, auto } = await searchParams;
  const session = await requirePermission("sale.print");
  const b = session.business!;
  const sym = b.currencySymbol;
  const settings = (b.settings as Record<string, Record<string, string>> | null)?.receipt ?? {};

  const sale = await getSale(session, Number(id));
  if (!sale || sale.status !== "final") {
    const order = await getSalesOrder(session, Number(id));
    if (order) {
      return (
        <div className="receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black" style={{ width: "72mm" }}>
          <style>{`@media print { @page { size: 80mm auto; margin: 3mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }`}</style>
          <div className="c b" style={{ fontSize: 15 }}>{b.name}</div>
          {order.location && <div className="c">{order.location.name}</div>}
          <hr />
          <div className="c b" style={{ fontSize: 24, padding: "4px 0" }}>TOKEN #{order.tokenNo ?? order.id}</div>
          <div className="c text-[11px] uppercase tracking-wider">{order.orderType?.replace("_", " ") ?? "ORDER"}</div>
          <hr />
          <table><tbody>
            <tr><td>Order #</td><td className="r b">{order.docNo}</td></tr>
            <tr><td>Date</td><td className="r">{fmtDateTime(order.docDate)}</td></tr>
            {order.customer && !order.customer.isDefault && <tr><td>Customer</td><td className="r">{order.customer.displayName}</td></tr>}
          </tbody></table>
          <hr />
          <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Amt</td></tr></thead><tbody>
            {order.lines.map((l) => (
              <tr key={l.id}>
                <td style={{ width: "60%" }}>{l.productName}{l.variationName !== "DEFAULT" ? ` - ${l.variationName}` : ""}{l.kitchenNote ? ` (${l.kitchenNote})` : ""}</td>
                <td className="r">{Number(l.quantity)}{l.unit ? ` ${l.unit}` : ""}</td>
                <td className="r">{fmt(l.lineTotal, sym)}</td>
              </tr>
            ))}
          </tbody></table>
          <hr />
          <table><tbody>
            <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{fmt(order.grandTotal, sym)}</td></tr>
            {Number(order.paidTotal) > 0 && <tr><td>Advance paid</td><td className="r">{fmt(order.paidTotal, sym)}</td></tr>}
            {Number(order.grandTotal) - Number(order.paidTotal) > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{fmt(Number(order.grandTotal) - Number(order.paidTotal), sym)}</td></tr>}
          </tbody></table>
          <hr />
          <div className="c">Please present this token at the counter</div>
          <ReceiptAutoPrint autoClose={auto === "1"} />
        </div>
      );
    }
    notFound();
  }
  const isPosBill = sale.subType === "pos" || !!sale.tokenNo || !!sale.orderType;
  // used phones on the bill: IMEI / grade under the line; margin-scheme tax is not shown to the buyer (modules/used-devices.md §Tax)
  const used = await usedInvoiceInfo(await getDb(), b.id, sale.id);
  const repairNote = sale.subType === "repair" ? await repairBillNote(await getDb(), b.id, sale.id) : null;
  const tw = taxWords(b);
  // Saudi Arabia: the ZATCA QR on every invoice — Phase 2 (hash, signature, key) once the bill is signed
  // (services/zatca.ts), else Phase 1 (lib/zatca/qr.ts). The SVG comes from our own qrcode library.
  const signedQr = tw.zatca ? (await (await getDb()).select({ qr: s.zatcaDocuments.qr }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, sale.id)))[0]?.qr : null;
  const qrText = signedQr ?? (tw.zatca && b.taxNumber1 ? zatcaTlv({ seller: b.name, vatNumber: b.taxNumber1, time: new Date(sale.docDate), total: sale.grandTotal, vat: sale.taxAmount }) : null);
  // India: a bill registered on the IRP prints its IRN, acknowledgement and the IRP's signed QR (an IRN that was
  // cancelled no longer does)
  const einv = tw.india ? einvoiceMetaOf(sale.meta) : null;
  const irn = einv?.status === "generated" && einv.irn ? { irn: einv.irn, ackNo: einv.ackNo ?? null, ackDate: einv.ackDate ?? null, ewbNo: einv.ewbNo ?? null, ewbValidTill: einv.ewbValidTill ?? null } : null;
  const taxQrText = qrText ?? (irn ? einv!.signedQr ?? null : null);
  const zatcaQr = taxQrText ? await QRCode.toString(taxQrText, { type: "svg", margin: 1, errorCorrectionLevel: taxQrText.length > 600 ? "L" : "M" }) : null;
  if (format === "a4" || (format !== "receipt" && !isPosBill)) {
    const db = await getDb();
    const [found, addr, own] = await Promise.all([
      publicShop(b.id, { locationId: sale.locationId }),
      sale.contactId ? db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, sale.contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1) : Promise.resolve([]),
      tw.zatca && sale.locationId ? db.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, sale.locationId)) : Promise.resolve([]),
    ]);
    // Saudi Arabia: the seller address printed is the one the signed invoice carries — the bill's shop's national
    // address, else the business's (services/zatca.ts sellerAddressFor)
    const na = tw.zatca ? sellerAddressFor(zatcaSettings(b.settings), own[0]?.zatcaAddress) : null;
    const national = na ? [na.building && na.street ? `${na.building} ${na.street}` : na.street, na.district, na.city, na.postalZone, na.additional && `Additional no. ${na.additional}`].filter(Boolean).join(", ") : "";
    const shop = found && national ? { ...found, address: national } : found;
    const a = addr[0];
    const billingAddress = a ? [a.line1, a.line2, a.landmark, [a.city, a.state].filter(Boolean).join(", "), a.zipCode].filter(Boolean).join(", ") || null : null;
    return <A4Invoice sale={sale} business={b} shop={shop} billingAddress={billingAddress} used={used} repairNote={repairNote} zatcaQr={zatcaQr} irn={irn} />;
  }
  return (
    <div className="receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black" style={{ width: "72mm" }}>
      <style>{`@media print { @page { size: 80mm auto; margin: 3mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }`}</style>
      <div className="c b" style={{ fontSize: 15 }}>{b.name}</div>
      {sale.location && <div className="c">{[sale.location.name, sale.location.city, showPhone(sale.location.mobile, businessCountry(session.business))].filter(Boolean).join(" · ")}</div>}
      {b.taxNumber1 && <div className="c">{b.taxLabel1 ?? tw.number}: {b.taxNumber1}</div>}
      {tw.zatca && <div className="c b">Simplified Tax Invoice · فاتورة ضريبية مبسطة</div>}
      {sale.tokenNo && (
        <>
          <hr />
          <div className="c b" style={{ fontSize: 22, padding: "2px 0" }}>TOKEN #{sale.tokenNo}</div>
          {sale.orderType && <div className="c text-[11px] uppercase tracking-wider">{sale.orderType.replace("_", " ")}</div>}
        </>
      )}
      <hr />
      <table><tbody>
        <tr><td>Bill</td><td className="r b">{sale.docNo}</td></tr>
        <tr><td>Date</td><td className="r">{fmtDateTime(sale.docDate)}</td></tr>
        {sale.customer && !sale.customer.isDefault && <tr><td>Customer</td><td className="r">{sale.customer.displayName}{sale.customer.mobile ? ` ${showPhone(sale.customer.mobile, businessCountry(session.business))}` : ""}</td></tr>}
        <tr><td>Cashier</td><td className="r">{sale.createdByName}</td></tr>
      </tbody></table>
      <hr />
      <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Rate</td><td className="r b">Amt</td></tr></thead><tbody>
        {sale.lines.map((r) => <tr key={r.l.id}><td style={{ width: "44%" }}>{r.productName}{r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}{r.l.note && <div style={{ fontSize: "0.85em", whiteSpace: "pre-wrap" }}>{r.l.note}</div>}{used?.lines[r.l.id] && <div style={{ fontSize: "0.85em" }}>Used device{used.lines[r.l.id]!.imei ? ` · IMEI ${used.lines[r.l.id]!.imei}` : ""}{used.lines[r.l.id]!.grade ? ` · Grade ${used.lines[r.l.id]!.grade}` : ""}{used.lines[r.l.id]!.margin ? " · margin scheme" : ""}</div>}{!used?.lines[r.l.id]?.imei && serialNote(r.l.serialNumbers) && <div style={{ fontSize: "0.85em", wordBreak: "break-all" }}>{serialNote(r.l.serialNumbers)}</div>}</td><td className="r">{Number(r.l.quantity)}{r.unit ? ` ${r.unit}` : ""}</td><td className="r">{Number(r.l.unitPriceInc).toFixed(2)}</td><td className="r">{Number(r.l.lineTotal).toFixed(2)}</td></tr>)}
      </tbody></table>
      <hr />
      <table><tbody>
        <tr><td>Subtotal</td><td className="r">{fmt(sale.subtotal, sym)}</td></tr>
        {Number(sale.discountAmount) > 0 && <tr><td>Discount</td><td className="r">-{fmt(sale.discountAmount, sym)}</td></tr>}
        {Math.abs(Number(sale.roundOff)) >= 0.005 && <tr><td>Round off</td><td className="r">{fmt(sale.roundOff, sym)}</td></tr>}
        <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{fmt(sale.grandTotal, sym)}</td></tr>
        {(used?.hasMargin ? used.otherTax : sale.taxBreakup).map((c) => <tr key={c.component + c.rate}><td>  {c.component} {c.rate}% (incl.)</td><td className="r">{fmt(c.amount, sym)}</td></tr>)}
      </tbody></table>
      {used?.hasMargin && <div style={{ fontSize: "0.85em", marginTop: 3 }}>{MARGIN_SCHEME_NOTE}</div>}
      <hr />
      <table><tbody>
        {sale.payments.map((p) => <tr key={p.p.id}><td>{p.method}</td><td className="r">{fmt(p.amount, sym)}</td></tr>)}
        {Number(sale.grandTotal) - Number(sale.paidTotal) > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{fmt(Number(sale.grandTotal) - Number(sale.paidTotal), sym)}</td></tr>}
      </tbody></table>
      <hr />
      {repairNote && <><div className="c b">{repairNote}</div><hr /></>}
      {zatcaQr && <div className="c" style={{ margin: "4px auto", width: "32mm" }} dangerouslySetInnerHTML={{ __html: zatcaQr }} />}
      <div className="c">{settings.footer ?? "Thank you! Visit again."}</div>
      <ReceiptAutoPrint autoClose={auto === "1"} />
    </div>
  );
}
