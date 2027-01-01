import Decimal from "decimal.js";
import type { posCatalog, parkedSales, searchCustomersAction } from "@/lib/services/sales";
import type { pendingOrders, listKitchenStations } from "@/lib/services/sales-orders";
import type { PaymentLineItem } from "@/components/payments/CollectPaymentModal";
import { isKitchenDone } from "@/lib/orders";
import { displayTimeZone } from "@/lib/format";

export type Catalog = Awaited<ReturnType<typeof posCatalog>>;
export type Item = Catalog["items"][number];
export type Parked = Awaited<ReturnType<typeof parkedSales>>;
export type Pending = Awaited<ReturnType<typeof pendingOrders>>;
export type Stations = Awaited<ReturnType<typeof listKitchenStations>>;
export type Customer = Awaited<ReturnType<typeof searchCustomersAction>>[number];
export type Line = {
  key: string;
  variationId: number;
  name: string;
  sku: string;
  unit: string;
  quantity: number;
  qtyText?: string; // raw text while the cashier is typing ("1." / "1.5") so decimals can be entered
  unitPrice: number;
  discountType: "" | "fixed" | "percentage";
  discountValue: number;
  taxCategoryId: number | null;
  taxRate: number;
  soldByWeight: boolean;
  requiresProcessing: boolean;
  note: string;
  /** a phone sold by IMEI scan: this exact unit (qty stays 1; docs/25 M0) */
  serial?: string;
  warrantyUntil?: string | null;
  /** "Select batch" (sale.choose_batch): sell from this stock layer; empty = oldest first */
  layerId?: number | null;
  /** the order line this is, while an order is being changed (useCart `editing`) */
  lineId?: number;
};
export type Pay = PaymentLineItem;
export const newCartKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Tolerant: half-typed input ("." / "5," / "-") is 0, never a render crash. */
export const D = (v: number | string) => { try { const d = new Decimal(v || 0); return d.isFinite() ? d : new Decimal(0); } catch { return new Decimal(0); } };
export function lineMath(l: Line) {
  const before = D(l.unitPrice);
  const disc = l.discountType === "percentage" ? before.mul(l.discountValue).div(100) : D(l.discountValue);
  const inc = Decimal.max(before.minus(disc), 0);
  const exc = inc.div(D(l.taxRate).div(100).plus(1));
  return { inc, exc, total: inc.mul(l.quantity), tax: inc.minus(exc).mul(l.quantity) };
}

/** The bill discount on a cart and what is left to pay (the server works it out again: documents.ts computeTotals). */
export function billMath(sub: Decimal, type: "" | "fixed" | "percentage", value: string, roundToWhole: boolean) {
  const disc = type === "percentage" ? sub.mul(D(value)).div(100) : D(value);
  const raw = Decimal.max(sub.minus(disc), 0);
  return { disc, total: roundToWhole ? raw.toDecimalPlaces(0) : raw.toDecimalPlaces(2) };
}
/** A discount as the Simple screen shows and changes it: the cart's bill discount, or one item's (`subtotal` = its price). */
export type BillDiscount = {
  type: "" | "fixed" | "percentage"; value: string;
  /** the items before the discount */ subtotal: string;
  roundToWhole: boolean;
  /** pos.discount; without it a discount already on the bill is only shown */ canEdit: boolean;
  onChange: (type: "fixed" | "percentage", value: string) => void;
};

export type Done = {
  id: number; docNo: string | null; change: string; total: string; tokenNo?: string | null; isOrder?: boolean;
  /** Order now, pay later (Settings › POS settings): nothing more to do on this screen; the order is on ORDERS. */
  quick?: boolean;
  /** Left to pay on the bill (on account / part paid); absent or 0 = paid in full. */
  due?: string;
  /** Billed order that can be handed over from the receipt popup. */
  /** Practice mode: nothing was posted, no bill number, no print. */
  practice?: boolean;
  /** Paid with DONE, NO PRINT: the button says Print, not Print again. */
  noPrint?: boolean;
  deliverOrderId?: number | null;
  /** Kitchen finished (or nothing to cook) when it was billed. */
  kitchenDone?: boolean;
  delivered?: boolean;
};

/** Paid POS sale with a token (kitchen / order type): it can be handed over from the receipt popup too. */
export function saleHandOver(r: { id: number; tokenNo?: string | null }, kitchenDone: boolean): Pick<Done, "deliverOrderId" | "kitchenDone"> {
  return r.tokenNo ? { deliverOrderId: r.id, kitchenDone } : {};
}

/** Delivery info for the receipt popup after billing an order from the Orders list. */
export function handOver(o: Pending[number]): Pick<Done, "deliverOrderId" | "kitchenDone"> {
  return { deliverOrderId: o.id, kitchenDone: isKitchenDone(o.kitchenStatus) };
}


export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
/** Local calendar date as YYYY-MM-DD (what <input type="date"> uses). */
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "today 4:30 pm" / "tomorrow 10:00 am" / "Sat 28 Sep, 10:00 am". */
export function whenLabel(d: Date) {
  const days = Math.round((new Date(d.toDateString()).getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });
  return days === 0 ? `today ${time}` : days === 1 ? `tomorrow ${time}` : `${d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: displayTimeZone() })}, ${time}`;
}
