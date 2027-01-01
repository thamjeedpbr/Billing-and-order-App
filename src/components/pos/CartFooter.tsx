"use client";
import type Decimal from "decimal.js";
import { Button, Input, Select } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import type { Customer } from "./types";

/** Totals, bill discount and the buttons of the Classic POS cart: Pay (or Send) · Keep for later · Credit · Start again. */
export function CartFooter({
  lineCount,
  sub,
  tax,
  disc,
  total,
  sym,
  can,
  discountType,
  setDiscountType,
  discountValue,
  setDiscountValue,
  isFuture,
  laterLabel,
  isKitchenCart,
  busy,
  parkedCount,
  customer,
  onPark,
  onSend,
  onCredit,
  onPay,
  registerClosed = false,
  onOpenRegister,
  onStartAgain,
  order = null,
  editing = null,
  onSave,
}: {
  /** An open order is being changed: its token. Save takes the place of Order / Pay, and nothing is kept or put on credit. */
  editing?: string | null;
  onSave?: () => void;
  /** Settings › POS settings: "beside" = Order next to Pay, "only" = Order in place of it; null = bills as before */
  order?: "beside" | "only" | null;
  lineCount: number;
  sub: Decimal;
  tax: Decimal;
  disc: Decimal;
  total: Decimal;
  sym: string;
  can: { discount: boolean; credit: boolean; park: boolean };
  discountType: "" | "fixed" | "percentage";
  setDiscountType: (t: "" | "fixed" | "percentage") => void;
  discountValue: string;
  setDiscountValue: (v: string) => void;
  isFuture: boolean;
  laterLabel: string;
  isKitchenCart: boolean;
  busy: boolean;
  parkedCount: number;
  customer: Customer | null;
  /** Keep the cart for later (or open the kept bills when the cart is empty). */
  onPark: () => void;
  /** Order now, pay later: sends the kitchen items to the station as an order without taking money. */
  onSend: () => void;
  /** Bill on credit to the selected customer. */
  onCredit: () => void;
  /** Open the pay sheet. */
  onPay: () => void;
  /** Bills need an open cash register and this cashier has none: the pay button becomes the way to open it. */
  registerClosed?: boolean;
  onOpenRegister?: () => void;
  /** Empty the cart (asks first). */
  onStartAgain: () => void;
}) {
  const row = "flex items-center justify-between gap-2 text-[13px] text-ink-soft";
  /** In place of Pay while the register is closed. */
  const openRegister = (cls: string) => (
    <button type="button" onClick={onOpenRegister} className={`inline-flex items-center justify-center gap-2 rounded-xl border border-stop bg-white px-3 text-center font-semibold leading-tight text-stop hover:bg-stop-soft active:translate-y-px ${cls}`}>
      <Icon name="cash" className="h-6 w-6 shrink-0" />
      <span>Open the cash register<span className="block text-[12px] font-normal">needed before you can sell</span></span>
    </button>
  );
  const payTitle = isKitchenCart && !order ? "Take the payment now as an advance and send to the station; the bill is raised at the actual weight" : undefined;
  return (
      <div className="border-t border-line bg-white px-3.5 pb-3.5 pt-2.5">
        <div className="grid gap-1">
          <div className={row}>
            <span>{lineCount} {lineCount === 1 ? "item" : "items"}{tax.gt(0) ? <span className="text-ink-soft"> · GST {fmt(tax, sym)} included</span> : null}</span>
            <b className="font-medium tabular-nums text-ink">{fmt(sub, sym)}</b>
          </div>
          {can.discount && (
            <div className={row}>
              <span>Discount</span>
              <span className="flex items-center gap-1">
                <Select value={discountType} onChange={(e) => setDiscountType(e.target.value as "" | "fixed" | "percentage")} className="!h-7 !w-14 !px-1 !text-[12.5px]" aria-label="Discount type">
                  <option value="">—</option>
                  <option value="percentage">%</option>
                  <option value="fixed">{sym}</option>
                </Select>
                <Input value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="!h-7 !w-16 text-right !text-[12.5px]" inputMode="decimal" disabled={!discountType} aria-label="Discount" />
                <b className="w-16 text-right font-medium tabular-nums text-ink">−{fmt(disc, sym)}</b>
              </span>
            </div>
          )}
        </div>
        <div className="mt-1.5 flex items-baseline justify-between">
          <span className="text-[14px] font-semibold">{isFuture ? `Order for ${laterLabel}` : isKitchenCart ? "Total, estimated" : "Total"}</span>
          <span className="text-[30px] font-semibold leading-none tracking-tight tabular-nums text-ink">{fmt(total, sym)}</span>
        </div>

        {/* One big blue button to take money. A kitchen cart, or Settings › POS settings, adds Send / Order (pay later) beside it. */}
        {registerClosed ? openRegister("mt-2.5 h-[60px] w-full text-[17px]") : editing ? (
          <Button variant="primary" className="mt-2.5 !h-[60px] w-full !rounded-xl !text-[18px]" disabled={!lineCount || busy} onClick={onSave} hotkey="F9"><Icon name="check" className="h-6 w-6 shrink-0" />Save order #{editing}</Button>
        ) : isKitchenCart || order ? (
          <div className={`mt-2.5 grid gap-2 ${order === "only" ? "" : "grid-cols-2"}`}>
            <Button
              variant="primary"
              className="!h-[60px] !rounded-xl !px-3 !text-[17px] leading-tight"
              disabled={!lineCount || busy}
              onClick={onSend}
              title={isFuture ? `Book the order for ${laterLabel}; kitchen items go to the kitchen now with the delivery date` : order ? "Take the order now and the money later, from Orders" : "Send the kitchen items to the kitchen now; collect the money when it is ready"}
            >
              <Icon name="receipt" className="h-6 w-6 shrink-0" />
              <span className="text-left">{isFuture ? "Book order" : order ? "Order" : "Send"}<span className="block text-[12px] font-normal opacity-80">{isFuture ? "pay on delivery" : "pay later"}</span></span>
            </Button>
            {order === "only" ? null : (
            <Button variant="money" className="!h-[60px] !rounded-xl !px-3 !text-[17px]" disabled={!lineCount || busy} onClick={onPay} hotkey="F9" title={payTitle}>
              <Icon name="cash" className="h-6 w-6 shrink-0" />
              {isFuture ? "Take advance" : `Pay ${fmt(total, sym)}`}
            </Button>
            )}
          </div>
        ) : (
          <Button variant="money" className="mt-2.5 !h-[60px] w-full !rounded-xl !text-[20px]" disabled={!lineCount || busy} onClick={onPay} hotkey="F9">
            <Icon name="cash" className="h-[26px] w-[26px] shrink-0" />
            Pay {fmt(total, sym)}
          </Button>
        )}

        {editing ? (
          <Button variant="secondary" className="mt-2 w-full !text-[14px] !text-stop" disabled={busy} onClick={onStartAgain} title="Nothing on the order changes (Esc)"><Icon name="x" className="h-[18px] w-[18px] shrink-0" />Leave it as it was</Button>
        ) : (
        <div className={`mt-2 grid gap-2 ${can.credit && !isFuture && order !== "only" ? "grid-cols-3" : "grid-cols-2"}`}>
          {can.park ? (
            <Button variant="secondary" className="!px-2 !text-[14px]" disabled={busy} onClick={onPark} title="Keep this cart for later, or open the kept bills (F6)" aria-keyshortcuts="F6">
              <Icon name="pause" className="h-[18px] w-[18px] shrink-0" />
              Keep for later
              {parkedCount > 0 && <span className="rounded-full bg-brand-soft px-1.5 text-[12px] font-bold leading-[18px] text-accent-2 tabular-nums">{parkedCount}</span>}
            </Button>
          ) : (
            <span />
          )}
          {can.credit && !isFuture && order !== "only" && (
            <Button
              variant="secondary"
              className="!px-2 !text-[14px]"
              disabled={!lineCount || busy || registerClosed}
              onClick={onCredit}
              title={customer && !customer.isDefault ? `Bill on credit to ${customer.name}` : "Bill on credit (pick a customer first)"}
            >
              <Icon name="receipt" className="h-[18px] w-[18px] shrink-0" />
              Credit
            </Button>
          )}
          <Button variant="secondary" className="!px-2 !text-[14px] !text-stop" disabled={!lineCount || busy} onClick={onStartAgain} title="Empty the cart (Esc)">
            <Icon name="x" className="h-[18px] w-[18px] shrink-0" />
            Start again
          </Button>
        </div>
        )}
      </div>
  );
}
