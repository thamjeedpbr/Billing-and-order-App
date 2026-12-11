/**
 * The 80 mm token slip of an open sales order (counter / kitchen orders not billed yet). P0 moves it here as it was;
 * the sales-order builder and `sales_order` kind come in P3.
 */
import type { getSalesOrder } from "@/lib/services/sales-orders";
import { fmtDateTime, money } from "@/lib/format";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { thermalCss } from "@/components/print/blocks/thermal";
import { BASE_SETTINGS, type Darkness } from "@/lib/print/settings";

type Order = NonNullable<Awaited<ReturnType<typeof getSalesOrder>>>;

export function T80Token({ order, businessName, timeZone, darkness = "dark", autoClose = false }: { order: Order; businessName: string; timeZone: string; darkness?: Darkness; autoClose?: boolean }) {
  const due = Number(order.grandTotal) - Number(order.paidTotal);
  return (
    <div className="receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black" style={{ width: "72mm" }}>
      <style>{thermalCss({ ...BASE_SETTINGS, style: { ...BASE_SETTINGS.style, font: "mono", darkness } })}</style>
      <div className="c b" style={{ fontSize: 15 }}>{businessName}</div>
      {order.location && <div className="c">{order.location.name}</div>}
      <hr />
      <div className="c b" style={{ fontSize: 24, padding: "4px 0" }}>TOKEN #{order.tokenNo ?? order.id}</div>
      <div className="c text-[11px] uppercase tracking-wider">{order.orderType?.replace("_", " ") ?? "ORDER"}</div>
      <hr />
      <table><tbody>
        <tr><td>Order #</td><td className="r b">{order.docNo}</td></tr>
        <tr><td>Date</td><td className="r">{fmtDateTime(order.docDate, timeZone)}</td></tr>
        {order.customer && !order.customer.isDefault && <tr><td>Customer</td><td className="r">{order.customer.displayName}</td></tr>}
      </tbody></table>
      <hr />
      <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Amt</td></tr></thead><tbody>
        {order.lines.map((l) => (
          <tr key={l.id}>
            <td style={{ width: "60%" }}>{l.productName}{l.variationName !== "DEFAULT" ? ` - ${l.variationName}` : ""}{l.kitchenNote ? ` (${l.kitchenNote})` : ""}</td>
            <td className="r">{Number(l.quantity)}{l.unit ? ` ${l.unit}` : ""}</td>
            <td className="r">{money(l.lineTotal)}</td>
          </tr>
        ))}
      </tbody></table>
      <hr />
      <table><tbody>
        <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{money(order.grandTotal)}</td></tr>
        {Number(order.paidTotal) > 0 && <tr><td>Advance paid</td><td className="r">{money(order.paidTotal)}</td></tr>}
        {due > 0.005 && <tr><td className="b">Balance due</td><td className="r b">{money(due)}</td></tr>}
      </tbody></table>
      <hr />
      <div className="c">Please present this token at the counter</div>
      <ReceiptAutoPrint autoClose={autoClose} />
    </div>
  );
}
