"use client";
import type Decimal from "decimal.js";
import { Button, Input, Select } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import type { Customer } from "./types";

/** Totals, bill discount and the action buttons of the Classic POS cart (Park / Send / Credit / Pay). */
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
}: {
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
  /** Park the cart (or open the parked list when the cart is empty). */
  onPark: () => void;
  /** Send the kitchen cart as an order without taking money. */
  onSend: () => void;
  /** Bill on credit to the selected customer. */
  onCredit: () => void;
  /** Open the pay sheet. */
  onPay: () => void;
}) {
  return (
      <div className="border-t border-line bg-zebra p-3">
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Subtotal · {lineCount} {lineCount === 1 ? "item" : "items"}</span>
          <span className="tabular-nums">{fmt(sub, sym)}</span>
        </div>
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Tax included</span>
          <span className="tabular-nums">{fmt(tax, sym)}</span>
        </div>
        {can.discount && (
          <div className="mb-1 flex items-center justify-between gap-2 text-[12.5px] text-ink-soft">
            <span>Discount</span>
            <span className="flex items-center gap-1">
              <Select value={discountType} onChange={(e) => setDiscountType(e.target.value as "" | "fixed" | "percentage")} className="!h-7 !w-14 !px-1 !text-[12px]">
                <option value="">—</option>
                <option value="percentage">%</option>
                <option value="fixed">{sym}</option>
              </Select>
              <Input value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="!h-7 !w-16 text-right !text-[12px]" inputMode="decimal" disabled={!discountType} />
              <span className="w-16 text-right tabular-nums text-green-700">−{fmt(disc, sym)}</span>
            </span>
          </div>
        )}
        <div className="mt-1 flex items-end justify-between">
          <span className="text-[13px] font-semibold text-ink-soft">{isFuture ? `ORDER FOR ${laterLabel.toUpperCase()}` : isKitchenCart ? "EST. TOTAL" : "TOTAL"}</span>
          <span className="text-[30px] font-bold leading-none tabular-nums text-ink">{fmt(total, sym)}</span>
        </div>

        {/* Buttons: Park / Credit / Pay or Send */}
        {isKitchenCart ? (
          <div className="mt-3 flex flex-col gap-1.5">
            {/* Row 1: Send to kitchen, pay after cutting */}
            <div className="grid grid-cols-5 gap-1.5">
              {can.park ? (
                <Button
                  variant="secondary"
                  className="col-span-1 !h-10 !gap-1 !px-1 !text-[13px] font-bold"
                  disabled={busy}
                  onClick={onPark}
                  title="Park cart or view parked bills (F6)"
                  aria-keyshortcuts="F6"
                >
                  Park
                  {parkedCount > 0 && (
                    <span className="rounded-full bg-amber-200 px-1.5 text-[11px] font-extrabold leading-4 text-amber-900">{parkedCount}</span>
                  )}
                </Button>
              ) : (
                <span className="col-span-1" />
              )}
              <Button
                variant="primary"
                className="col-span-4 !h-10 !text-[13px] font-medium"
                disabled={!lineCount || busy}
                onClick={onSend}
                title={isFuture ? `Book the order for ${laterLabel}; cutting items go to the kitchen now with the delivery date` : "Send cutting items to the kitchen now; collect payment on the actual weight when it is ready"}
              >
                {isFuture ? "Book order — pay on delivery" : "Send (KOT) — pay after cutting"}
              </Button>
            </div>

            {/* Row 2: Direct Final Sale Actions (Complete Sale Immediately) */}
            <div className="grid grid-cols-5 gap-1.5">
              {can.credit && !isFuture ? (
                <>
                  <Button
                    variant="secondary"
                    className="col-span-2 !h-11 !text-[13px] font-bold border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 transition"
                    disabled={!lineCount || busy}
                    onClick={onCredit}
                    title={customer && !customer.isDefault ? `Bill directly on credit to ${customer.name}` : "Bill on credit (select customer)"}
                  >
                    Credit
                  </Button>
                  <Button
                    variant="money"
                    className="col-span-3 !h-11 !text-[14px] font-bold"
                    disabled={!lineCount || busy}
                    onClick={onPay}
                    hotkey="F9"
                    title="Take the payment now as an advance and send to the kitchen; the bill is raised at the actual weight"
                  >
                    Pay {fmt(total, sym)}
                  </Button>
                </>
              ) : (
                <Button
                  variant="money"
                  className="col-span-5 !h-11 !text-[15px] font-bold"
                  disabled={!lineCount || busy}
                  onClick={onPay}
                  hotkey="F9"
                  title="Take the payment now as an advance and send to the kitchen; the bill is raised at the actual weight"
                >
                  {isFuture ? "Take advance / pay" : `Pay ${fmt(total, sym)}`}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-5 gap-2">
            {can.park ? (
              <Button
                variant="secondary"
                className="col-span-1 !h-11 !gap-1 !px-1 !text-[13px] font-bold"
                disabled={busy}
                onClick={onPark}
                title="Park cart or view parked bills (F6)"
                aria-keyshortcuts="F6"
              >
                Park
                {parkedCount > 0 && (
                  <span className="rounded-full bg-amber-200 px-1.5 text-[11px] font-extrabold leading-4 text-amber-900">{parkedCount}</span>
                )}
              </Button>
            ) : (
              <span className="col-span-1" />
            )}

            {can.credit ? (
              <>
                <Button
                  variant="secondary"
                  className="col-span-2 !h-11 !text-[12.5px] font-bold border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 transition"
                  disabled={!lineCount || busy}
                  onClick={onCredit}
                  title={customer && !customer.isDefault ? `Bill directly on credit to ${customer.name}` : "Bill on credit (select customer)"}
                >
                  Credit
                </Button>
                <Button
                  variant="money"
                  className="col-span-2 !h-11 !text-[14px]"
                  disabled={!lineCount || busy}
                  onClick={onPay}
                  hotkey="F9"
                >
                  Pay {fmt(total, sym)}
                </Button>
              </>
            ) : (
              <Button
                variant="money"
                className="col-span-4 !h-11 !text-[15px]"
                disabled={!lineCount || busy}
                onClick={onPay}
                hotkey="F9"
              >
                Pay {fmt(total, sym)}
              </Button>
            )}
          </div>
        )}
      </div>
  );
}
