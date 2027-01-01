import Decimal from "decimal.js";
/** Client-side preview maths — mirrors lib/services/documents.ts (server is authoritative). */
export type EditLine = { key: string; variationId: number; name: string; sku: string; unit: string; quantity: string; unitPrice: string; priceMode: "inclusive" | "exclusive"; discountType: "" | "fixed" | "percentage"; discountValue: string; taxCategoryId: string; taxRate: number; sellPriceInc: string; note: string; trackBatches: boolean; trackExpiry: boolean; isCustom?: boolean; description?: string; /** sale lines: price group id → price (inc tax), to re-price when the bill's price group changes */ groupPrices?: Record<string, string>; /** sale lines of a serial-tracked item: the IMEIs / serials picked ("Which unit?") */ serialised?: boolean; serials?: string[]; /** purchase lines: the product doesn't track stock, so receiving it adds nothing */ noStock?: boolean; /** sale lines: the batch (stock layer) picked to sell from; "" = oldest first */ layerId?: string; /** sale lines: split across batches (2 or more picks) */ batches?: Array<{ layerId: number; qty: string }>; /** made just now from a scanned barcode (Scan to add): the line offers "Add details" */ scanned?: { productId: number; code: string } };
const D = (v: string | number | null | undefined) => { try { return new Decimal(v === "" || v == null ? 0 : v); } catch { return new Decimal(0); } };
export function lineMath(l: EditLine) {
  const qty = D(l.quantity), before = D(l.unitPrice);
  const disc = l.discountType === "percentage" ? before.mul(D(l.discountValue)).div(100) : D(l.discountValue);
  const after = Decimal.max(before.minus(disc), 0);
  const rate = D(l.taxRate).div(100);
  const exc = l.priceMode === "inclusive" ? after.div(rate.plus(1)) : after;
  const inc = exc.mul(rate.plus(1));
  return { exc, inc, tax: inc.minus(exc).mul(qty), total: inc.mul(qty), excTotal: exc.mul(qty) };
}
export function totalsMath(lines: EditLine[], h: { discountType: string; discountValue: string; shippingCharges: string; other: Array<{ label: string; amount: string }> }) {
  const subtotal = lines.reduce((a, l) => a.plus(lineMath(l).total), new Decimal(0));
  const tax = lines.reduce((a, l) => a.plus(lineMath(l).tax), new Decimal(0));
  const discount = h.discountType === "percentage" ? subtotal.mul(D(h.discountValue)).div(100) : D(h.discountValue);
  const other = h.other.reduce((a, c) => a.plus(D(c.amount)), new Decimal(0));
  const grand = subtotal.minus(discount).plus(D(h.shippingCharges)).plus(other).toDecimalPlaces(2);
  return { subtotal, tax, discount, other, grand };
}
import { money } from "@/lib/format";
import { plainSigns } from "@/lib/currency-signs";
/** An amount with the business's currency symbol (lib/format.ts money): pass `sym` only to show another one. */
export const fmt = (v: Decimal | string | number, sym?: string) => money(D(v as string).toNumber(), sym);
/**
 * The same for text the system draws, not the page — dropdown lists (<option>), hover tooltips (title): our font
 * can't reach those, so the new riyal / dirham signs go as SAR / AED there (lib/currency-signs.ts).
 */
export const fmtPlain = (v: Decimal | string | number, sym?: string) => plainSigns(fmt(v, sym));
/** Local "now" for datetime-local inputs. */
export const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
