import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { fmt } from "@/components/documents/money";
import { ReceiptAutoPrint } from "./print";

/** 80 mm thermal receipt (modules/sales.md §POS specifics). Opens in a small window from POS / invoice view and auto-prints. */
export default async function Receipt({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.print");
  const sale = await getSale(session, Number(id));
  if (!sale || sale.status !== "final") notFound();
  const b = session.business!; const sym = b.currencySymbol;
  const settings = (b.settings as Record<string, Record<string, string>> | null)?.receipt ?? {};
  return (
    <div className="receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black" style={{ width: "72mm" }}>
      <style>{`@media print { @page { size: 80mm auto; margin: 3mm; } body { background: #fff; } .no-print { display: none } } .receipt table { width: 100%; border-collapse: collapse } .receipt td { padding: 1px 0; vertical-align: top } .r { text-align: right } .c { text-align: center } .b { font-weight: 700 } hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }`}</style>
      <div className="c b" style={{ fontSize: 15 }}>{b.name}</div>
      {sale.location && <div className="c">{[sale.location.name, sale.location.city, sale.location.mobile].filter(Boolean).join(" · ")}</div>}
      {b.taxNumber1 && <div className="c">{b.taxLabel1 ?? "GSTIN"}: {b.taxNumber1}</div>}
      <hr />
      <table><tbody>
        <tr><td>Bill</td><td className="r b">{sale.docNo}</td></tr>
        <tr><td>Date</td><td className="r">{new Date(sale.docDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</td></tr>
        {sale.customer && !sale.customer.isDefault && <tr><td>Customer</td><td className="r">{sale.customer.displayName}{sale.customer.mobile ? ` ${sale.customer.mobile}` : ""}</td></tr>}
        <tr><td>Cashier</td><td className="r">{sale.createdByName}</td></tr>
      </tbody></table>
      <hr />
      <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Rate</td><td className="r b">Amt</td></tr></thead><tbody>
        {sale.lines.map((r) => <tr key={r.l.id}><td style={{ width: "44%" }}>{r.productName}{r.variationName !== "DEFAULT" ? ` ${r.variationName}` : ""}</td><td className="r">{Number(r.l.quantity)}{r.unit ? ` ${r.unit}` : ""}</td><td className="r">{Number(r.l.unitPriceInc).toFixed(2)}</td><td className="r">{Number(r.l.lineTotal).toFixed(2)}</td></tr>)}
      </tbody></table>
      <hr />
      <table><tbody>
        <tr><td>Subtotal</td><td className="r">{fmt(sale.subtotal, sym)}</td></tr>
        {Number(sale.discountAmount) > 0 && <tr><td>Discount</td><td className="r">-{fmt(sale.discountAmount, sym)}</td></tr>}
        {Math.abs(Number(sale.roundOff)) >= 0.005 && <tr><td>Round off</td><td className="r">{fmt(sale.roundOff, sym)}</td></tr>}
        <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{fmt(sale.grandTotal, sym)}</td></tr>
        {sale.taxBreakup.map((c) => <tr key={c.component + c.rate}><td>  {c.component} {c.rate}% (incl.)</td><td className="r">{fmt(c.amount, sym)}</td></tr>)}
      </tbody></table>
      <hr />
      <table><tbody>
        {sale.payments.map((p) => <tr key={p.p.id}><td>{p.method}</td><td className="r">{fmt(p.amount, sym)}</td></tr>)}
        {Number(sale.grandTotal) - Number(sale.paidTotal) > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{fmt(Number(sale.grandTotal) - Number(sale.paidTotal), sym)}</td></tr>}
      </tbody></table>
      <hr />
      <div className="c">{settings.footer ?? "Thank you! Visit again."}</div>
      <ReceiptAutoPrint />
    </div>
  );
}
