/**
 * The 80 mm slips of an open sales order (counter / kitchen orders not billed yet): the customer's order bill and, when
 * the shop prints it at the counter, the kitchen's slip (Settings › POS settings, docs/43 §3.2). Each is its own
 * `.receipt`, so the printer cuts between them. Not a tax bill: no bill number, no tax lines.
 */
import type { getSalesOrder } from "@/lib/services/sales-orders";
import { fmtDateTime, money } from "@/lib/format";
import { ReceiptAutoPrint } from "@/components/print/auto-print";
import { lineDiscountText } from "@/components/print/blocks/common";
import { lineDiscountInc } from "@/lib/services/documents";
import { thermalCss } from "@/components/print/blocks/thermal";
import { BASE_SETTINGS, type Darkness } from "@/lib/print/settings";

type Order = NonNullable<Awaited<ReturnType<typeof getSalesOrder>>>;
type Props = { order: Order; businessName: string; timeZone: string; darkness?: Darkness; autoClose?: boolean;
  /** "Order bill", "Estimate"…; null = the shop doesn't use order bills: the token slip as it was */ heading?: string | null;
  /** UPI code for the amount due, as a picture */ qr?: string | null;
  slips?: { bill: boolean; kot: boolean }; kotItems?: "kitchen" | "all"; /** variation → how to prepare it, on the kitchen's slip (services/recipe-instructions.ts) */ prepare?: ReadonlyMap<number, string>;
  /** the order was changed after it was taken: this slip replaces the earlier one */ changed?: boolean };

const nameOf = (l: Order["lines"][number]) => `${l.productName}${l.variationName !== "DEFAULT" ? ` - ${l.variationName}` : ""}`;
const qtyOf = (l: Order["lines"][number]) => `${Number(l.quantity)}${l.unit ? ` ${l.unit}` : ""}`;

export function T80Token({ order, businessName, timeZone, darkness = "dark", autoClose = false, heading = null, qr = null, slips = { bill: true, kot: false }, kotItems = "kitchen", prepare, changed = false }: Props) {
  const due = Number(order.grandTotal) - Number(order.paidTotal);
  const lines = order.lines.filter((l) => Number(l.quantity) > 0);
  // a discount on the whole order: what the items came to, what came off, and anything else between that and the total
  const off = Number(order.discountAmount), round = Number(order.roundOff), extra = Number(order.grandTotal) - Number(order.subtotal) + off - round;
  const kot = slips.kot ? lines.filter((l) => kotItems === "all" || l.isKitchenItem) : [];
  const token = order.tokenNo ?? order.id;
  const kind = order.orderType?.replace("_", " ") ?? "ORDER";
  const sheet = "receipt mx-auto bg-white p-3 font-mono text-[12px] leading-tight text-black";
  const mark = changed && <div className="c b" style={{ border: "2px solid #000", padding: "3px 0", margin: "4px 0", fontSize: 15 }}>CHANGED ORDER<div style={{ fontSize: 11 }}>Replaces the earlier slip</div></div>;
  const bill = slips.bill || !kot.length; // never an empty page
  return (
    <>
      <style>{thermalCss({ ...BASE_SETTINGS, style: { ...BASE_SETTINGS.style, font: "mono", darkness } })}</style>
      {bill && (
        <div className={sheet} style={{ width: "72mm" }}>
          <div className="c b" style={{ fontSize: 15 }}>{businessName}</div>
          {order.location && <div className="c">{order.location.name}</div>}
          {heading && <div className="c b" style={{ fontSize: 15, paddingTop: 4 }}>{heading}</div>}
          {mark}
          <hr />
          <div className="c b" style={{ fontSize: 24, padding: "4px 0" }}>TOKEN #{token}</div>
          <div className="c text-[11px] uppercase tracking-wider">{kind}{order.table ? ` · ${order.table}` : ""}</div>
          <hr />
          <table><tbody>
            <tr><td>Order #</td><td className="r b">{order.docNo}</td></tr>
            <tr><td>Date</td><td className="r">{fmtDateTime(order.docDate, timeZone)}</td></tr>
            {order.customer && !order.customer.isDefault && <tr><td>Customer</td><td className="r">{order.customer.displayName}</td></tr>}
          </tbody></table>
          <hr />
          <table><thead><tr><td className="b">Item</td><td className="r b">Qty</td><td className="r b">Amt</td></tr></thead><tbody>
            {lines.map((l) => { const d = lineDiscountInc(l); return (
              <tr key={l.id}>
                <td style={{ width: "60%" }}>{nameOf(l)}{l.kitchenNote ? ` (${l.kitchenNote})` : ""}{l.category && <div style={{ fontSize: "0.85em" }}>{l.category}</div>}{d && <div style={{ fontSize: "0.85em" }}>{lineDiscountText(d)}</div>}</td>
                <td className="r">{qtyOf(l)}</td>
                <td className="r">{money(l.lineTotal)}</td>
              </tr>
            ); })}
          </tbody></table>
          <hr />
          <table><tbody>
            {off > 0.004 && (<>
              <tr><td>Items total</td><td className="r">{money(order.subtotal)}</td></tr>
              <tr><td>Discount{order.discountType === "percentage" ? ` (${Number(order.discountValue)}%)` : ""}</td><td className="r">-{money(off)}</td></tr>
              {extra > 0.004 && <tr><td>Charges</td><td className="r">{money(extra)}</td></tr>}
              {Math.abs(round) > 0.004 && <tr><td>Round off</td><td className="r">{money(round)}</td></tr>}
            </>)}
            <tr><td className="b" style={{ fontSize: 15 }}>TOTAL</td><td className="r b" style={{ fontSize: 15 }}>{money(order.grandTotal)}</td></tr>
            {Number(order.paidTotal) > 0 && <tr><td>{due > 0.005 ? "Advance paid" : "Paid"}</td><td className="r">{money(order.paidTotal)}</td></tr>}
            {due > 0.005 && <tr><td className="b">{heading ? "To pay" : "Balance due"}</td><td className="r b">{money(due)}</td></tr>}
          </tbody></table>
          <hr />
          {qr && due > 0.005 && (
            <div className="c" style={{ padding: "4px 0" }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a data: picture on a print page */}
              <img src={qr} alt="" style={{ width: "34mm", height: "34mm", margin: "0 auto", display: "block" }} />
              <div className="b" style={{ paddingTop: 4 }}>Scan to pay {money(due)}</div>
            </div>
          )}
          <div className="c">Please present this token at the counter</div>
          {!kot.length && <ReceiptAutoPrint autoClose={autoClose} />}
        </div>
      )}
      {kot.length > 0 && (
        <div className={sheet} style={{ width: "72mm", ...(bill ? { breakBefore: "page", marginTop: 16 } : {}) }}>
          <div className="c b" style={{ fontSize: 15 }}>KITCHEN</div>
          {mark}
          <div className="c b" style={{ fontSize: 24, padding: "4px 0" }}>TOKEN #{token}</div>
          <div className="c b uppercase">{kind}{order.table ? ` · ${order.table}` : ""}</div>
          <div className="c">{fmtDateTime(order.docDate, timeZone)}</div>
          <hr />
          <table><tbody>
            {kot.map((l) => (
              <tr key={l.id} style={{ fontSize: 16 }}>
                <td className="b" style={{ whiteSpace: "nowrap", paddingRight: 8, verticalAlign: "top" }}>{qtyOf(l)}</td>
                <td style={{ width: "80%" }}>{nameOf(l)}{l.kitchenNote && <div className="b" style={{ fontSize: 13 }}>{l.kitchenNote}</div>}{prepare?.get(l.variationId) && <div style={{ fontSize: 12, whiteSpace: "pre-line", paddingBottom: 4 }}><span className="b">How to prepare:</span> {prepare.get(l.variationId)}</div>}</td>
              </tr>
            ))}
          </tbody></table>
          {order.notes && <><hr /><div>{order.notes}</div></>}
          <hr />
          <ReceiptAutoPrint autoClose={autoClose} />
        </div>
      )}
    </>
  );
}
