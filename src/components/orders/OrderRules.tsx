"use client";
import { createContext, useContext } from "react";
import { DEFAULT_ACCEPT } from "@/lib/order-alerts";

/** What this person may do with an order, and how the shop accepts one — for the board, the order page and the alert. */
export type OrderRules = {
  sym: string; reasons: string[]; askTime: boolean; minutes: number;
  can: { accept: boolean; reject: boolean; refund: boolean; /** kitchen items */ kitchen: boolean; bill: boolean; give: boolean; /** hand over unpaid (sale.credit_sale) */ payLater: boolean; /** receive money on a bill */ receive: boolean };
  /** the shop lets a walk-in order go unpaid */
  walkInUnpaid: boolean;
};
const NONE: OrderRules = { sym: "₹", reasons: DEFAULT_ACCEPT.reasons, askTime: true, minutes: 20, can: { accept: false, reject: false, refund: false, kitchen: false, bill: false, give: false, payLater: false, receive: false }, walkInUnpaid: false };
const Ctx = createContext<OrderRules>(NONE);
export function OrderRulesProvider({ value, children }: { value: OrderRules; children: React.ReactNode }) { return <Ctx.Provider value={value}>{children}</Ctx.Provider>; }
export const useOrderRules = () => useContext(Ctx);
